import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Sample } from '../lib/continual'
import { day, schema, type Policy } from '../lib/domain'
import { fitModel, transform, type Observation } from '../lib/engine'
import { journeyPolicy } from '../lib/paths'
import { contestBudget, resilientHealth } from '../lib/resilience'
import { compareVersions } from '../lib/strategy-memory'
import { refreshRapid, selectUplift, type UpliftModel } from '../lib/uplift'

const ids = ['webhook', 'email', 'no_action']
const base = journeyPolicy('contextual')
const policy = schema.parse({
  ...base,
  actions: base.actions.filter((a) => ids.includes(a.id)),
  features: [
    ...base.features.filter((f) => f.name !== 'in_app_allowed'),
    { name: 'interest', type: 'number', max: 100, required: true, values: [] },
  ],
  revenue: {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 500 }],
    uplift: {
      minSamples: 100,
      exploreBps: 1000,
      adaptive: true,
      individual: true,
      autoSegment: true,
      recover: true,
      continual: true,
      rapid: true,
      memory: true,
      actionGuard: true,
      resilience: true,
    },
  },
})
type Uplift = NonNullable<NonNullable<Policy['revenue']>['uplift']>
const config = (overrides: Partial<Uplift>) => ({
  ...policy,
  revenue: { ...policy.revenue!, uplift: { ...policy.revenue!.uplift!, ...overrides } },
})
const features = (segment = 'A', interest = 0) => ({
  segment,
  interest,
  email_allowed: true,
  webhook_allowed: true,
})
function history(personal?: string) {
  const rows: Observation[] = []
  for (const segment of ['A', 'B'])
    for (const fold of [false, true])
      for (const interest of [0, 100])
        for (const action of ids) {
          const probability = action === 'no_action' ? 0.5 : 0.25
          rows.push({
            at: 0,
            features: features(segment, interest),
            action,
            fold,
            weight: 8000 * probability,
            value: personal
              ? action === 'no_action'
                ? 0.5
                : action === personal
                  ? interest
                    ? 0.12
                    : 0.78
                  : 0.05
              : action === 'no_action'
                ? 0.08
                : action === 'email'
                  ? 0.45
                  : 0.25,
            uplift: { action, candidates: ids, probability, exploring: true },
          })
        }
  return rows
}
function fit(rows: Observation[], version = 'Q1', previous?: UpliftModel) {
  return fitModel(policy, rows, [], { version, previous }).uplift!
}
function pick(model: UpliftModel, roll = 0.5, segment = 'A', p = policy, legal = ids) {
  let first = true
  return selectUplift(p, features(segment), legal, model, () => {
    if (!first) return 0.5
    first = false
    return roll
  }).uplift!
}
type Receipt = ReturnType<typeof pick>
const warm = history()
const anchor = fit(warm)
const offer = pick(anchor)
const snapshot = (m: UpliftModel) => pick(m).segmentGate!.monitor!.actions!.email
function paid(at: number, value: number, log = offer, weight = 200): Observation {
  return {
    at: at * day,
    features: features(),
    value,
    weight,
    fold: false,
    action: log.action,
    uplift: log,
  }
}
const refresh = (model: UpliftModel, rows: Observation[]) =>
  refreshRapid(policy, model, rows, (r) => transform(policy, r).features)
const stable = [15, 30, 45, 60, 75].map((at) => paid(at, 0.45))
const shock = [...stable, paid(90, 0.05)]
const held = refresh(anchor, shock)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b)

function checkDraw(log: Receipt, limit = 0.1) {
  const rate = log.actualExploreRate!
  const g = log.guard!
  const p = (id: string) => (g.recommended === id ? 1 - rate : 0) + rate * log.explorationShares![id]
  assert.ok(rate <= limit + 1e-9)
  assert.ok(log.candidates.every((id) => p(id) > 0))
  close(
    log.candidates.reduce((n, id) => n + p(id), 0),
    1,
  )
  close(p(log.action), log.probability)
  assert.ok((g.reviewRate ?? 0) + g.targetRate <= rate + 1e-9)
  assert.ok(!(g.reviewed && g.targeted))
  if (g.reviewed) {
    assert.equal(log.action, g.reviewAction)
    assert.ok(log.exploring)
  }
  if (log.contest) {
    close(p(log.contest.current), log.contest.currentP)
    close(p(log.contest.history), log.contest.historyP)
  }
  if (log.audit) {
    close(p(log.audit.personal), log.audit.personalP)
    close(p(log.audit.baseline), log.audit.baselineP)
  }
}
function review(m: UpliftModel) {
  for (let i = 0; i < 100; i++) {
    const draw = pick(m, (i + 0.5) / 1000)
    if (draw.guard?.reviewed) {
      checkDraw(draw)
      return draw
    }
  }
  throw Error('no review allocation')
}

test('resilience requires the action guard and leaves the old protection mode available', () => {
  assert.equal(schema.safeParse(config({ actionGuard: false })).success, false)
  assert.equal(schema.safeParse(config({ memory: false })).success, false)
  assert.ok(schema.safeParse(config({ resilience: false })).success)
  assert.equal(offer.action, 'email')
  assert.equal(offer.guard!.expensive, true)
  close(offer.guard!.forecastCents!, 4000)
})

test('a stable prediction bias is calibrated before testing a new loss, without using future evidence', () => {
  const obs = (at: number, net: number): Sample => ({ at: at * day, log: offer, net, count: 500 })
  const rows = [15, 30, 45, 60, 75, 90].map((at) => obs(at, 3850))
  const check = (samples: Sample[]) => resilientHealth(samples, 90 * day, 100, 10000).email
  const calm = check(rows)
  assert.equal(calm.status, 'watch')
  assert.equal(calm.penaltyCents, 0)
  assert.ok(calm.calibrationCents! < 0)
  assert.deepEqual(check([obs(91, 0), ...rows].reverse()), calm)
  const loss = check([...rows.slice(0, -1), obs(90, 0)])
  assert.equal(loss.status, 'stop')
  assert.equal(loss.phase, 'held')
})

test('the segment lock survives the 90-day sample expiry, serialization and refitting', () => {
  const frozen = structuredClone(held)
  assert.equal(snapshot(held).phase, 'held')
  const other = pick(held)
  assert.equal(other.action, 'webhook')
  assert.equal(pick(held, 0.5, 'B').action, 'email')
  const later = paid(195, 0.25, other)
  const restored: UpliftModel = JSON.parse(JSON.stringify(held))
  const next = refresh(restored, [later])
  const refit = fit([...warm, ...shock, later], 'Q3', next)
  for (const m of [next, refit]) {
    assert.equal(snapshot(m).phase, 'held')
    assert.equal(snapshot(m).status, 'stop')
    assert.notEqual(pick(m).action, 'email')
    assert.equal(pick(m, 0.5, 'B').action, 'email')
    assert.equal(review(m).action, 'email')
    checkDraw(pick(m))
  }
  assert.deepEqual(held, frozen)
  assert.equal(pick(anchor).action, 'email')
})

test('only fresh recovery evidence advances the lock through progressively larger review budgets', () => {
  let model = held
  const all = shock.slice()
  let previousBudget = 0
  for (const [i, phase] of ['trial', 'ramp', 'released'].entries()) {
    const probe = review(model)
    const budget = probe.guard!.reviewRate!
    assert.ok(budget > previousBudget)
    previousBudget = budget
    const batch = paid(105 + 15 * i, 0.45, probe)
    all.push(batch)
    model = refresh(model, all)
    assert.equal(snapshot(model).phase, phase)
    assert.equal(snapshot(refresh(model, all)).phase, phase)
    if (phase !== 'released') assert.notEqual(pick(model).action, 'email')
  }
  assert.equal(pick(model).action, 'email')
  assert.equal(pick(model).guard?.reviewRate ?? 0, 0)
  assert.equal(snapshot(held).phase, 'held')
})

test('a sustained downturn never receives a full release on the strength of elapsed time', () => {
  let model = held
  for (const at of [105, 120, 135, 240, 255]) {
    const probe = review(model)
    model = refresh(model, [paid(at, 0.05, probe)])
    assert.equal(snapshot(model).phase, 'held')
    assert.notEqual(pick(model).action, 'email')
  }
})

test('review respects legal candidates, a small exploration ceiling and explicit zero and uniform modes', () => {
  const restricted = pick(held, 0.5, 'A', policy, ['webhook', 'no_action'])
  assert.equal(restricted.guard?.reviewRate ?? 0, 0)
  assert.equal(restricted.explorationShares!.email, undefined)
  checkDraw(restricted)
  const limited = config({ exploreBps: 200 })
  for (const roll of [0.0001, 0.009, 0.01999, 0.5]) checkDraw(pick(held, roll, 'A', limited), 0.02)
  const none = pick(held, 0, 'A', config({ exploreBps: 0 }))
  assert.equal(none.exploring, false)
  close(none.probability, 1)
  assert.equal(none.guard?.reviewRate ?? 0, 0)
  const uniform = pick(held, 0.7, 'A', config({ exploreBps: 10000 }))
  assert.equal(uniform.exploring, true)
  assert.equal(uniform.guard, undefined)
  close(uniform.probability, 1 / 3)
})

test('premature, too-small and non-review traffic cannot advance a lock and relapse returns it to hold', () => {
  const probe = review(held)
  for (const row of [paid(91, 0.45, probe), paid(105, 0.45, probe, 13), paid(105, 0.45, offer)]) {
    assert.equal(snapshot(refresh(held, [row])).phase, 'held')
  }
  const trial = refresh(held, [paid(105, 0.45, probe, 14)])
  assert.equal(snapshot(trial).phase, 'trial')
  const relapse = refresh(trial, [paid(120, 0.05, review(trial))])
  assert.equal(snapshot(relapse).phase, 'held')
  assert.equal(snapshot(trial).phase, 'trial')
})

test('matched contenders share a single budget, with more support reserved for a sparse challenger', () => {
  const models = fit(history('webhook'), 'Q2', fit(history('email')))
  const historical = pick(models)
  const fresh = pick(models, 0.085)
  const baseline = pick(models, 0.005)
  assert.deepEqual([historical.action, fresh.action, baseline.action], ['email', 'webhook', 'no_action'])
  assert.equal(fresh.guard!.targeted, true)
  assert.equal(baseline.audit!.probe, true)
  for (const row of [historical, fresh, baseline]) {
    checkDraw(row)
    assert.deepEqual(row.contest, historical.contest)
  }
  const reduced = config({ exploreBps: 200 })
  for (const roll of [0.0001, 0.015, 0.03, 0.9]) checkDraw(pick(models, roll, 'A', reduced), 0.02)
  close(historical.probability + fresh.probability + baseline.probability, 1)
  const rows: Sample[] = [historical, fresh].map((log, i) => ({
    at: 15 * day,
    log,
    count: i ? 12 : 108,
    net: i ? 9500 : 4800,
  }))
  const scored = compareVersions(rows, 'Q2', 'Q1', 120 * day, 100, true)
  assert.equal(scored.compared, 120)
  close(scored.currentESS!, 12)
  close(scored.historyESS!, 108)
  assert.equal(compareVersions(rows, 'Q2', 'Q1', 120 * day, 100).compared, 0)
  assert.equal(compareVersions(rows, 'Q2', 'Q1', 195 * day, 100, true).compared, 0)
  assert.equal(compareVersions(rows, 'Q3', 'Q1', 120 * day, 100, true).compared, 0)
  const m = { ...historical.segmentGate!.monitor!.memory!, ...scored, meanCents: 100, lowerCents: -40 }
  const scarce = contestBudget({ ...m, currentESS: 4 }, true, 100)
  const ample = contestBudget({ ...m, currentESS: 30 }, true, 100)
  const clear = contestBudget({ ...m, lowerCents: 20 }, true, 100)
  assert.ok(scarce.share > ample.share && ample.share > clear.share)
  assert.ok(scarce.priority > ample.priority && ample.priority > clear.priority)
  assert.deepEqual(contestBudget({ ...m, historyESS: 4 }, false, 100), scarce)
})

test('two locked actions share one random review envelope, including an inexpensive action', () => {
  const both = refresh(held, [paid(105, 0, pick(held))])
  const chosen = pick(both)
  assert.equal(chosen.action, 'no_action')
  assert.equal(chosen.segmentGate!.monitor!.actions!.webhook.phase, 'held')
  checkDraw(chosen)
  const draws = [0.01, 0.99].map((coin) => {
    const coins = [0.03, coin]
    const log = selectUplift(policy, features(), ids, both, () => coins.shift()!).uplift!
    checkDraw(log)
    assert.equal(log.guard!.reviewed, true)
    assert.deepEqual(log.explorationShares, chosen.explorationShares)
    return log
  })
  assert.deepEqual(draws.map((log) => log.action).sort(), ['email', 'webhook'])
  close(chosen.probability + draws[0].probability + draws[1].probability, 1)
})

test('a sparse version pair is extended together for at most one more quarter', () => {
  const training = history('webhook')
  const paired = fit(training, 'Q2', fit(history('email')))
  const feedback = paid(90, 0.78, pick(paired), 25)
  const extended = fit([...training, feedback], 'Q3', paired)
  const memory = pick(extended).segmentGate!.monitor!.memory!
  assert.equal(memory.version, 'Q2')
  assert.equal(memory.saved, 'Q1')
  assert.equal(memory.compared, 25)
  assert.equal(memory.lowerCents, null)
  const expired = fit([...training, feedback, paid(180, 0.78, pick(extended), 25)], 'Q4', extended)
  const next = pick(expired).segmentGate!.monitor!.memory!
  assert.equal(next.version, 'Q4')
  assert.equal(next.compared, 0)
})
