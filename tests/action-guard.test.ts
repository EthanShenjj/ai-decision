import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actionHealth } from '../lib/action-guard'
import type { Sample } from '../lib/continual'
import { day, schema, type Policy } from '../lib/domain'
import { choose, fitModel, transform, type Observation } from '../lib/engine'
import { journeyPolicy } from '../lib/paths'
import { refreshRapid, selectUplift, type UpliftModel } from '../lib/uplift'

const base = journeyPolicy('contextual')
const ids = ['webhook', 'email', 'no_action']
const input = (interest = 0, segment = 'A') => ({
  interest,
  segment,
  email_allowed: true,
  webhook_allowed: true,
})
const policy = (charged = true, exploreBps = 1000, actionGuard = true): Policy =>
  schema.parse({
    ...base,
    actions: base.actions.filter((a) => ids.includes(a.id)),
    features: [
      ...base.features.filter((f) => f.name !== 'in_app_allowed'),
      { name: 'interest', type: 'number', max: 100, values: [], required: true },
    ],
    revenue: {
      capCents: 10000,
      costs: charged ? [{ action: 'email', channelCents: 500 }] : [],
      uplift: {
        minSamples: 100,
        exploreBps,
        adaptive: true,
        individual: true,
        autoSegment: true,
        recover: true,
        continual: true,
        rapid: true,
        memory: true,
        actionGuard,
      },
    },
  })
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b)
const live = policy()
function fit(p: Policy, rows: Observation[], version = 'Q1', previous?: UpliftModel) {
  return fitModel(p, rows, [], { version, previous }).uplift!
}
function pick(p: Policy, m: UpliftModel, roll = 0.5, segment = 'A', draw = 0.5) {
  let first = true
  return selectUplift(p, input(0, segment), ids, m, () => {
    if (first) {
      first = false
      return roll
    }
    return draw
  }).uplift!
}
function pooled(email: number) {
  const rows: Observation[] = []
  for (const segment of ['A', 'B'])
    for (const fold of [false, true])
      for (const action of ids) {
        const paying = action === 'no_action' ? 60 : 300
        for (const paid of [true, false])
          rows.push({
            at: 0,
            action,
            features: input(0, segment),
            value: !paid ? 0 : action === 'no_action' ? 0.8 : action === 'email' ? email : 0.64,
            fold,
            weight: paid ? paying : 600 - paying,
            uplift: { action, candidates: ids, probability: 1 / 3, exploring: true },
          })
      }
  return rows
}
function normalized(log: ReturnType<typeof pick>) {
  const rate = log.actualExploreRate!
  const shares = log.explorationShares!
  near(
    ids.reduce((n, id) => n + shares[id], 0),
    1,
  )
  assert.ok(ids.every((id) => shares[id] > 0))
  near(
    log.probability,
    rate * shares[log.action] + (log.action === log.guard!.recommended ? 1 - rate : 0),
  )
}

test('pre-draw uncertainty protects against costly near-ties without discounting an unambiguous winner twice', () => {
  const weak = fit(live, pooled(0.75))
  const cheap = pick(live, weak)
  assert.equal(cheap.tracking!.state, 'off')
  assert.equal(cheap.guard!.original, 'email')
  assert.equal(cheap.guard!.reason, 'margin')
  assert.equal(cheap.action, 'webhook')
  assert.equal(cheap.guard!.expensive, false)
  near(cheap.guard!.forecastCents!, 3200)
  const legacy = pick(policy(true, 1000, false), weak)
  assert.equal(legacy.action, 'email')
  assert.equal(legacy.guard, undefined)
  const strong = pick(live, fit(live, pooled(0.9)))
  assert.equal(strong.action, 'email')
  assert.equal(strong.guard!.expensive, true)
  near(strong.guard!.forecastCents!, 4000)
  near(strong.guard!.edgeCents!, 800)
})

test('end-dated 45 and 90 day factual windows ignore future and expired evidence, unsupported and no-contact arms', () => {
  const log = pick(live, fit(live, pooled(0.9)))
  const evidence = (at: number, count: number, net: number): Sample => ({
    at: at * day,
    count,
    log,
    net,
  })
  const observe = (...rows: Sample[]) => actionHealth(rows, 100 * day, 100, 10000)
  const expired = evidence(10, 500, 0)
  const fresh = evidence(100, 100, 4000)
  const earlier = evidence(55, 500, 0)
  const tooSmall = evidence(100, 99, 0)
  assert.deepEqual(observe(expired, evidence(101, 400, 0)), {})
  assert.equal(observe(tooSmall).email.status, 'watch')
  assert.equal(observe(tooSmall, earlier).email.status, 'stop')
  assert.equal(observe(earlier, fresh).email.status, 'watch')
  assert.equal(observe(fresh, earlier).email.n, 100)
  assert.deepEqual(
    observe(
      { ...fresh, log: { ...log, guard: undefined } },
      { ...fresh, log: { ...log, action: 'no_action' } },
    ),
    {},
  )
  assert.throws(
    () => observe({ ...fresh, log: { ...log, guard: { ...log.guard!, forecastCents: NaN } } }),
    /TRAINING_INVALID/,
  )
})

test('a stop remains segment-local with personalization off, works on refresh and refit, and preserves random review', () => {
  const rows = pooled(0.9)
  const anchor = fit(live, rows)
  const offer = pick(live, anchor)
  const evidence: Observation = {
    action: 'email',
    features: input(),
    value: 0.15,
    at: 15 * day,
    weight: 160,
    fold: false,
    uplift: offer,
  }
  const refreshed = refreshRapid(live, anchor, [evidence], (r) => transform(live, r).features)
  const refit = fit(live, [...rows, evidence])
  for (const model of [refreshed, refit]) {
    const log = pick(live, model)
    assert.equal(log.segmentGate!.monitor!.actions!.email.status, 'stop')
    assert.equal(log.action, 'webhook')
    assert.equal(log.contest, undefined)
    assert.equal(log.guard!.targetRate, 0)
    assert.equal(log.guard!.targeted, false)
    assert.equal(pick(live, model, 0.5, 'B').action, 'email')
    normalized(log)
    const shares = log.explorationShares!
    assert.ok(shares.email < offer.explorationShares!.email)
    const review = pick(live, model, 0, 'A', shares.webhook + shares.email / 2)
    normalized(review)
    assert.equal(review.action, 'email')
    assert.equal(review.guard!.targeted, false)
  }
  const log = pick(live, refreshed)
  assert.equal(log.guard!.reason, 'stop')
  near(log.segmentGate!.monitor!.actions!.email.residualCents, -3000)
  assert.equal(pick(live, anchor).action, 'email')
  const drop: Observation = { ...evidence, action: 'webhook', uplift: log, value: 0, at: 30 * day }
  const switched = refreshRapid(live, anchor, [evidence, drop], (r) => transform(live, r).features)
  const fallback = pick(live, switched)
  assert.equal(fallback.segmentGate!.monitor!.actions!.webhook.status, 'decay')
  assert.equal(fallback.action, 'no_action')
  const expired = refreshRapid(
    live,
    anchor,
    [evidence, { ...drop, at: 105 * day, value: 0.32 }],
    (r) => transform(live, r).features,
  )
  assert.equal(pick(live, expired).action, 'email')
})

test('ordinary response decay switches to the next eligible action without a high-cost stop', () => {
  const anchor = fit(live, pooled(0.62))
  const initial = pick(live, anchor)
  assert.equal(initial.action, 'webhook')
  const feedback: Observation = {
    action: 'webhook',
    features: input(),
    value: 0.18,
    at: 15 * day,
    weight: 120,
    fold: true,
    uplift: initial,
  }
  const updated = refreshRapid(live, anchor, [feedback], (r) => transform(live, r).features)
  const switched = pick(live, updated)
  assert.equal(switched.guard!.original, 'webhook')
  assert.equal(switched.guard!.reason, 'decay')
  assert.equal(switched.action, 'email')
  near(switched.segmentGate!.monitor!.actions!.webhook.penaltyCents, 1400)
  assert.equal(pick(live, updated, 0.5, 'B').action, 'webhook')
})

function personal(winner: string) {
  const rows: Observation[] = []
  for (const fold of [false, true])
    for (const interest of [0, 100])
      for (const action of ids) {
        const probability = action === 'no_action' ? 0.5 : 0.25
        rows.push({
          at: 0,
          action,
          features: input(interest),
          weight: 8000 * probability,
          fold,
          value: action === 'no_action' ? 0.5 : action === winner ? (interest ? 0.12 : 0.78) : 0.05,
          uplift: { action, candidates: ids, probability, exploring: true },
        })
      }
  return rows
}
const free = policy(false)
const paired = fit(free, personal('webhook'), 'Q2', fit(free, personal('email')))

test('new-vs-saved disagreements reallocate one capped draw, recording both pairwise propensities', () => {
  const old = pick(free, paired),
    challenger = pick(free, paired, 0.04),
    control = pick(free, paired, 0.01)
  assert.deepEqual([old.action, challenger.action, control.action], ['email', 'webhook', 'no_action'])
  assert.equal(challenger.guard!.targeted, true)
  assert.equal(control.guard!.targeted, false)
  assert.equal(control.audit!.probe, true)
  assert.equal(pick(policy(false, 1000, false), paired, 0.04).action, 'no_action')
  near(old.probability + challenger.probability + control.probability, 1)
  for (const log of [old, challenger, control]) {
    normalized(log)
    near(log.actualExploreRate!, 0.1)
    near(log.contest!.currentP, challenger.probability)
    near(log.contest!.historyP, old.probability)
    near(log.audit!.baselineP, control.probability)
    near(log.audit!.personalP, old.probability)
    assert.ok(log.guard!.targetRate > 0.07 && log.guard!.targetRate < 0.1)
  }
  const tested = structuredClone(paired)
  Object.values(tested)[0].no_action.gate!.monitor!.memory!.lowerCents = -12
  assert.ok(pick(free, tested).guard!.targetRate < old.guard!.targetRate)
})

test('stopped alternatives never get directed mass, and 0% and 100% exploration retain their explicit semantics', () => {
  const stopped = structuredClone(paired)
  Object.values(stopped)[0].no_action.gate!.monitor!.actions = {
    webhook: { n: 250, status: 'stop', residualCents: -500, penaltyCents: 500 },
  }
  const log = pick(free, stopped, 0.04)
  normalized(log)
  assert.notEqual(log.action, 'webhook')
  assert.notEqual(log.guard!.recommended, 'webhook')
  assert.notEqual(log.contest?.current, 'webhook')
  const none = pick(policy(false, 0), stopped, 0)
  assert.equal(none.exploring, false)
  assert.equal(none.probability, 1)
  assert.equal(none.contest, undefined)
  const random = pick(policy(false, 10000), stopped, 0.4, 'A', 0.1)
  assert.equal(random.action, 'webhook')
  assert.equal(random.contest, undefined)
  near(random.probability, 1 / 3)
})

test('action guard respects permissions, exhausted channel budgets and no-action-only sets', () => {
  const p = schema.parse({
    ...free,
    rules: {
      audience: [],
      frequency: null,
      budgets: [{ action: 'email', dailyCents: 100, unitCents: 1 }],
    },
  })
  const m = { id: 'active', params: {}, uplift: paired }
  const usage = { contacts: 0, spent: { email: 100 } }
  const decision = choose(p, input(), m, 231, usage)
  assert.deepEqual(decision.uplift!.candidates, ['webhook', 'no_action'])
  assert.equal(decision.uplift!.explorationShares?.email, undefined)
  assert.notEqual(decision.uplift!.guard?.recommended, 'email')
  const blocked = choose(p, { ...input(), webhook_allowed: false }, m, 231, usage)
  assert.equal(blocked.action, 'no_action')
  assert.ok(blocked.blocked && !blocked.uplift)
})
