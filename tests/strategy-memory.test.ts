import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, type Binding, type Decision } from '../lib/domain'
import { fitModel, transform, type Observation } from '../lib/engine'
import { journeyPolicy } from '../lib/paths'
import { refreshRapid, selectUplift, type UpliftModel } from '../lib/uplift'
import { compareVersions } from '../lib/strategy-memory'
import type { Sample } from '../lib/continual'
import { Store } from '../lib/store'
import { rebuildModels } from '../lib/learning'

const base = journeyPolicy('contextual')
const ids = ['webhook', 'email', 'no_action']
const facts = (interest = 0) => ({ interest, segment: 'A', email_allowed: true, webhook_allowed: true })
const config = schema.parse({
  ...base,
  actions: base.actions.filter((a) => ids.includes(a.id)),
  features: [
    ...base.features.filter((f) => f.name !== 'in_app_allowed'),
    { name: 'interest', type: 'number', max: 100, values: [], required: true },
  ],
  revenue: {
    capCents: 10000,
    costs: [],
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
    },
  },
})

function history(personal: string) {
  const rows: Observation[] = []
  for (const fold of [false, true])
    for (const interest of [0, 100])
      for (const action of ids) {
        const probability = action === 'no_action' ? 0.5 : 0.25
        rows.push({
          at: 0,
          features: facts(interest),
          action,
          fold,
          weight: 8000 * probability,
          value: action === 'no_action' ? 0.5 : action === personal ? (interest ? 0.12 : 0.78) : 0.05,
          uplift: { candidates: ids, probability, exploring: true, action },
        })
      }
  return rows
}
function fit(rows: Observation[], version: string, previous?: UpliftModel) {
  return fitModel(config, rows, [], { version, previous }).uplift!
}
const gate = (model: UpliftModel) => Object.values(model)[0].no_action
const original = fit(history('email'), 'v1')
const warm = history('webhook')
const paired = fit(warm, 'v2', original)
const draw = (model: UpliftModel, roll: number, legal = ids, p = config) =>
  selectUplift(p, facts(), legal, model, () => roll).uplift!
const refresh = (model: UpliftModel, rows: Observation[]) =>
  refreshRapid(config, model, rows, (r) => transform(config, r).features)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b)

// Same features and three different draws. The two personalized winners
// disagree with one another and each disagrees with the pooled no-contact arm.
const old = draw(paired, 0.5)
const fresh = draw(paired, 0.075)
const control = draw(paired, 0.025)
function response(log: typeof old, value: number, weight: number, at = 15 * day): Observation {
  return { at, action: log.action, features: facts(), value, weight, fold: false, uplift: log }
}
const positive = [response(old, 0.52, 360), response(fresh, 0.92, 20), response(control, 0.41, 20)]
const samples: Sample[] = positive.map((r) => ({
  at: r.at!,
  log: r.uplift!,
  net: r.value * 10000,
  count: r.weight!,
}))

test('only validated incumbents survive and reset fits start without inherited recommendations', () => {
  assert.equal(draw(original, 0.5).action, 'email')
  assert.equal(draw(fit(warm, 'reset'), 0.5).action, 'webhook')
  assert.equal(gate(paired).archive!.saved!.id, 'v1')
  assert.equal(old.segmentGate!.monitor!.memory!.selected, 'history')
  const archive = gate(paired).archive!.saved!.arms.no_action
  assert.equal(archive.archive, undefined)
  assert.equal(archive.gate!.monitor, undefined)
  const flat = fit(history('neither'), 'flat')
  assert.equal(gate(flat).gate!.enabled, false)
  assert.equal(gate(fit(warm, 'v2', flat)).archive!.saved, undefined)
  assert.equal(gate(original).archive!.saved, undefined)
  assert.deepEqual(draw(JSON.parse(JSON.stringify(paired)), 0.5).contest, old.contest)
  const uplift = { ...config.revenue!.uplift, rapid: false }
  assert.equal(schema.safeParse({ ...config, revenue: { ...config.revenue, uplift } }).success, false)
})

test('one capped draw covers three competing policies with consistent pre-draw probabilities', () => {
  assert.deepEqual([old.action, fresh.action, control.action], ['email', 'webhook', 'no_action'])
  assert.equal(old.contest!.version, 'v2')
  assert.equal(old.contest!.saved, 'v1')
  for (const row of [old, fresh, control]) {
    assert.deepEqual(row.contest, old.contest)
    assert.ok(row.actualExploreRate! <= 0.1)
    close(
      row.probability,
      row.actualExploreRate! * row.explorationShares![row.action] +
        (row === old ? 1 - row.actualExploreRate! : 0),
    )
    close(row.audit!.personalP, old.probability)
    close(row.audit!.baselineP, control.probability)
    close(row.contest!.historyP, old.probability)
    close(row.contest!.currentP, fresh.probability)
  }
  close(old.probability + fresh.probability + control.probability, 1)
  assert.equal(control.audit!.probe, true)
  assert.equal(fresh.audit!.probe, false)
  for (const legal of [
    ['email', 'no_action'],
    ['webhook', 'no_action'],
  ]) {
    const x = draw(paired, 0.5, legal)
    for (const id of [
      x.action,
      x.contest!.current,
      x.contest!.history,
      ...Object.keys(x.explorationShares!),
    ])
      assert.ok(legal.includes(id))
    close(x.contest!.currentP + x.contest!.historyP, 1)
  }
  assert.equal(selectUplift(config, facts(), ['no_action'], paired, () => 0).blocked, true)
  for (const exploreBps of [0, 10000]) {
    const p = schema.parse({
      ...config,
      revenue: { ...config.revenue, uplift: { ...config.revenue!.uplift, exploreBps } },
    })
    const row = draw(paired, 0.5, ids, p)
    assert.equal(row.contest, undefined)
    close(row.probability, exploreBps ? 1 / 3 : 1)
  }
})

test('joint payment correction updates both continual and archive audit odds on every branch', () => {
  const p = schema.parse({
    ...config,
    revenue: {
      ...config.revenue,
      payGuard: { referenceBps: 9600, maxDropBps: 0, autoCorrect: true },
    },
  })
  const assignments = [0.5, 0.999, 0.025, 0.075].map((roll) =>
    selectUplift(p, facts(), ids, paired, () => roll, {
      mode: 'tighten',
      discounts: { email: 0.08 },
      extra: 0,
    }),
  )
  const plan = assignments[0].payPlan!
  close(plan.planRate, 0.96)
  assert.equal(plan.mix.length, 2)
  const seen = new Set<string>()
  for (const e of assignments) {
    const a = e.uplift!
    const chance = (id: string) =>
      plan.probeRate * a.explorationShares![id] +
      (1 - plan.probeRate) * (plan.mix.find((m) => m.id === id)?.share ?? 0)
    close(a.probability, chance(e.action))
    close(a.audit!.personalP, chance(a.audit!.personal))
    close(a.audit!.baselineP, chance(a.audit!.baseline))
    close(a.contest!.currentP, chance(a.contest!.current))
    close(a.contest!.historyP, chance(a.contest!.history))
    seen.add(e.action)
  }
  assert.equal(seen.size, 3)
})

test('comparison uses only the matching pair, current post-pause observations and both supported arms', () => {
  const compare = (rows: Sample[], end = 15 * day) => compareVersions(rows, 'v2', 'v1', end, 100)
  const result = compare(samples)
  assert.equal(result.compared, 400)
  assert.ok(result.lowerCents! > 0)
  const c = old.contest!
  close(
    result.meanCents!,
    c.currentNet -
      c.historyNet +
      ((20 * (9200 - c.currentNet)) / c.currentP - (360 * (5200 - c.historyNet)) / c.historyP) / 400,
  )
  assert.equal(compare([samples[0], samples[2]]).lowerCents, null)
  assert.equal(compare([samples[0], { ...samples[1], count: 5 }]).lowerCents, null)
  assert.equal(compareVersions(samples, 'v3', 'v1', 15 * day, 100).compared, 0)
  assert.equal(compareVersions(samples, 'v2', 'v0', 15 * day, 100).compared, 0)
  assert.equal(compare(samples, 105 * day).compared, 0)
  const pause: Sample = {
    ...samples[0],
    at: 16 * day,
    log: { ...old, tracking: { state: 'fallback' }, contest: undefined },
  }
  assert.deepEqual(compare([...samples, pause]), result)
  assert.equal(compare([...samples, pause], 16 * day).compared, 0)
  const malformed = structuredClone(samples)
  malformed[1].log.probability *= 0.5
  assert.throws(() => compare(malformed), /TRAINING_INVALID/)
})

test('out-of-time wins switch serving, keep the comparison pair across early refits, then promote without nesting', () => {
  const before = structuredClone(paired)
  const picked = refresh(paired, positive)
  assert.equal(draw(picked, 0.5).action, 'webhook')
  assert.equal(draw(picked, 0.5).segmentGate!.monitor!.memory!.selected, 'current')
  const losing = positive.map((row) => (row.action === 'webhook' ? { ...row, value: 0.01 } : row))
  assert.equal(draw(refresh(paired, losing), 0.5).action, 'email')
  const training = warm.concat(positive)
  const interim = fit(training, 'interim', paired)
  assert.equal(gate(interim).archive!.version, 'v2')
  assert.equal(draw(interim, 0.5).action, 'webhook')
  const later = training.concat(response(old, 0.52, 1, 90 * day))
  const promoted = fit(later, 'v3', interim)
  assert.equal(gate(promoted).archive!.saved!.id, 'v2')
  assert.equal(gate(promoted).archive!.saved!.arms.no_action.archive, undefined)
  assert.equal(draw(promoted, 0.5).action, 'webhook')
  assert.deepEqual(paired, before)
})

test('an active alarm blocks the historical winner and spends only the reduced review budget', () => {
  const paused = refresh(paired, [response(old, 0.1, 360), response(control, 0.8, 40)])
  const held = draw(paused, 0.5)
  assert.equal(held.action, 'no_action')
  assert.equal(held.tracking!.state, 'fallback')
  assert.equal(held.segmentGate!.monitor!.memory!.review, 'quiet')
  assert.equal(held.contest, undefined)
  close(held.actualExploreRate!, 0.025)
  const probe = draw(paused, 0.02)
  assert.equal(probe.action, 'email')
  assert.equal(probe.audit!.probe, true)
  close(probe.probability, held.audit!.personalP)
})

test('a late reward correction invalidates stored history in the workspace rebuild', (t) => {
  const store = new Store('simulation', ':memory:')
  t.after(() => store.db.close())
  const b: Binding = {
    id: 'trial',
    version: 1,
    revision: 1,
    config,
    start: 0,
    end: 365 * day,
    paused: false,
    learningEpoch: 1,
  }
  const rows: Decision[] = []
  const scores = ids.map((id) => ({ id, draw: 0, mean: null }))
  // Uniform allocations, expanded so the workspace can split folds by member.
  for (const r of history('email').slice(0, 6))
    for (let i = 0; i < 240; i++) {
      const id = 'member' + rows.length
      rows.push({
        id,
        binding: b.id,
        player: id,
        at: day,
        end: 4 * day,
        write: 'accepted',
        route: r.action,
        attempts: 1,
        gaps: [],
        rewards: [{ at: 5 * day, value: r.value, model: 'warm' }],
        eval: {
          action: r.action,
          features: r.features,
          model: 'warm',
          scores,
          excluded: {},
          x: [],
          uplift: { ...r.uplift!, probability: 1 / 3 },
        },
      })
    }
  const update = () => {
    rebuildModels(store, [{ b, rows }])
    return gate(store.model(b.id).uplift!)
  }
  const last = rows.pop()!
  const initial = update()
  assert.equal(initial.gate!.enabled, true)
  rows.push(last)
  const inherited = update()
  assert.equal(inherited.archive!.saved!.id, initial.archive!.version)
  rows[0].rewards.push({ at: 10 * day, value: 0, model: 'correction' })
  assert.equal(update().archive!.saved, undefined)
})

test('recent response alone only increases review, a provisional re-entry needs new randomized support on both arms', () => {
  const paused = refresh(paired, [response(old, 0.1, 360), response(control, 0.8, 40)])
  const at = 30 * day
  const probe = draw(paused, 0.02)
  const base = draw(paused, 0.5)
  const rows: Observation[] = [0, 100].map((interest) => {
    const features = facts(interest)
    const log = selectUplift(config, features, ids, paused, () => 0.5).uplift!
    return {
      ...response(log, 0.5, 120, at),
      features,
      action: 'email',
      value: interest ? 0.12 : 0.78,
      uplift: {
        candidates: ids,
        exploring: true,
        action: 'email',
        probability: 1 / 3,
        tracking: { state: 'fallback', signal: interest ? -3300 : 3300 },
      },
    }
  })
  const evidence = [...rows, response(base, 0.5, 200, at)]
  const verify = draw(refresh(paused, evidence), 0.5)
  assert.equal(verify.segmentGate!.monitor!.memory!.review, 'verify')
  close(verify.actualExploreRate!, 0.065)
  assert.equal(verify.action, 'no_action')
  const tested = (weight: number) =>
    draw(refresh(paused, [...evidence, response(probe, 0.9, weight, at)]), 0.5)
  assert.equal(tested(4).tracking?.state, 'fallback')
  assert.equal(tested(5).segmentGate!.monitor!.fast!.recovery, 'memory')
  assert.equal(tested(5).action, 'email')
  assert.equal(tested(5).segmentGate!.monitor!.memory!.selected, 'history')
  assert.equal(draw(paused, 0.5).tracking!.state, 'fallback')
})
