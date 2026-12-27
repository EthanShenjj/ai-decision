import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, type Decision, type Evaluation } from '../lib/domain'
import { fitDecisions } from '../lib/learning'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { journeyPolicy } from '../lib/paths'
import { selectUplift } from '../lib/uplift'

const base = journeyPolicy('contextual')
const ids = ['webhook', 'email', 'no_action']
const at = Date.UTC(2026, 0, 1)
const facts = (interest: number, segment = 'A') => ({
  segment,
  interest,
  email_allowed: true,
  webhook_allowed: true,
})

function policy(exploreBps = 1000, continual = true) {
  return schema.parse({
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
        exploreBps,
        adaptive: true,
        individual: true,
        autoSegment: true,
        recover: true,
        ...(continual && { continual }),
      },
    },
  })
}

// Twelve compressed, pre-monitoring records. Email is worth 4500 cents on
// average versus 5000 without contact, but 7800 cents at low interest.
function history(segment = 'A') {
  const rows: Observation[] = []
  for (const fold of [false, true])
    for (const interest of [0, 100])
      for (const action of ids) {
        const probability = action === 'no_action' ? 0.5 : 0.25
        const email = interest === 0 ? 0.78 : 0.12
        rows.push({
          at,
          fold,
          action,
          features: facts(interest, segment),
          value: action === 'webhook' ? 0.05 : action === 'email' ? email : 0.5,
          weight: 8000 * probability,
          uplift: { action, candidates: ids, exploring: true, probability },
        })
      }
  return rows
}

const live = policy()
const prior = policy(1000, false)
const fit = (rows: Observation[], config = live) => ({ id: 'M001', ...fitModel(config, rows) })
const warm = history()
const initial = fit(warm)
const member = facts(0)
const close = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, x + ' != ' + y)

// Select the random branch by its input draw, never by its outcome.
function seedBetween(low: number, high: number) {
  for (let seed = 1; seed <= 10000; seed++) {
    const roll = random(seed)()
    if (roll > low && roll < high) return seed
  }
  throw Error('No seed for the requested random branch')
}
const regular = seedBetween(0.4, 0.8)
const probe = seedBetween(0.02, 0.04)

test('workspace rebuild uses the decision clock, even for late payment revisions', () => {
  const treated = choose(live, member, initial, regular)
  const control = choose(live, member, initial, probe)
  const records: Decision[] = []
  for (const age of [60, 0])
    for (const [e, n] of [
      [treated, 180],
      [control, 20],
    ] as const) {
      for (let i = 0; i < n; i++) {
        const id = String(records.length)
        const time = at - age * day
        records.push({
          id,
          player: 'm' + id,
          binding: 'trial',
          at: time,
          end: time + day,
          visible: time,
          write: 'accepted',
          attempts: 1,
          route: e.action,
          gaps: [],
          eval: e,
          rewards: [{ at: at + 2 * day, value: e === control ? 0.5 : age ? 0.95 : 0, model: 'M01' }],
        })
      }
    }
  const fit = fitDecisions(live, records.reverse())
  const gate = choose(live, member, { id: 'rebuilt', ...fit }, regular).uplift?.segmentGate
  assert.equal(gate?.monitor?.n, 200)
  assert.equal(gate?.monitor?.trigger, 'net')
  assert.equal(gate?.enabled, false)
})

test('continual audits only disagreements and records marginal probabilities for all three arms', () => {
  const active = choose(live, member, initial, regular)
  const a = active.uplift!
  assert.equal(a.segmentGate?.monitor?.status, 'watch')
  assert.equal(a.tracking?.state, 'active')
  assert.equal(active.action, 'email')
  assert.ok(a.tracking?.signal && a.tracking.signal > 0)
  const audit = a.audit!
  assert.equal(audit.personal, 'email')
  assert.equal(audit.baseline, 'no_action')
  assert.equal(audit.probe, false)
  const shares = a.explorationShares!
  const rate = a.actualExploreRate!
  const broad = choose(prior, member, fit(warm, prior), regular).uplift!
  const general = broad.actualExploreRate!
  assert.ok(rate > general && rate <= 0.1)
  close(
    Object.values(shares).reduce((x, y) => x + y, 0),
    1,
  )
  for (const id of ids) {
    assert.ok(shares[id] > 0)
    const targeted = id === 'no_action' ? rate - general : 0
    close(rate * shares[id], general * broad.explorationShares![id] + targeted)
  }
  close(a.probability, audit.personalP)
  close(audit.personalP, 1 - rate + rate * shares.email)
  close(audit.baselineP, rate * shares.no_action)
  const challenger = choose(live, member, initial, probe).uplift!
  assert.equal(challenger.action, 'no_action')
  assert.ok(challenger.exploring && challenger.audit?.probe)
  close(challenger.probability, audit.baselineP)
  // Force the ordinary exploration branch and the first legal arm.
  const third = selectUplift(live, member, ids, initial.uplift, () => 0).uplift!
  assert.equal(third.action, 'webhook')
  assert.ok(third.exploring && !third.audit?.probe)
  close(third.probability, rate * shares.webhook)
  close(third.probability + audit.personalP + audit.baselineP, 1)
  const same = choose(live, facts(100), initial, probe).uplift!
  assert.equal(same.action, 'no_action')
  assert.equal(same.audit, undefined)
  close(same.actualExploreRate!, general)
})

test('authorization, zero exploration and full randomization override targeted validation', () => {
  const denied = { ...member, email_allowed: false }
  const partial = choose(live, denied, initial, probe)
  assert.ok(partial.excluded.email)
  assert.deepEqual(partial.uplift?.candidates, ['webhook', 'no_action'])
  assert.equal(partial.uplift?.audit, undefined)
  assert.equal(partial.uplift?.explorationShares?.email, undefined)
  const blocked = choose(live, { ...denied, webhook_allowed: false }, initial, probe)
  assert.equal(blocked.action, 'no_action')
  assert.ok(blocked.blocked && !blocked.uplift)
  for (const bps of [0, 10000]) {
    const p = policy(bps)
    const a = choose(p, member, fit(warm, p), probe).uplift!
    assert.equal(a.audit, undefined)
    assert.equal(a.actualExploreRate, bps / 10000)
    assert.equal(a.exploring, bps === 10000)
    if (bps === 0) {
      assert.equal(a.action, 'email')
      assert.equal(a.probability, 1)
    } else {
      close(a.probability, 1 / ids.length)
      for (const id of ids) close(a.explorationShares![id], 1 / ids.length)
    }
  }
})

// Log only the assigned arm and its factual value. Include the frozen choice
// probabilities from choose() and preserve observation counts in each fold.
function outcomes(e: Evaluation, when: number, value: number, perFold: number): Observation[] {
  return [false, true].map((fold) => ({
    at: when,
    action: e.action,
    uplift: e.uplift,
    features: member,
    value,
    fold,
    weight: perFold,
  }))
}

test('positive recent validation reduces exploration while preserving the random comparison', () => {
  const first = choose(live, member, initial, regular)
  const control = choose(live, member, initial, probe)
  const when = at + 90 * day
  const verified = fit([
    ...warm,
    ...outcomes(first, when, 0.78, 450),
    ...outcomes(control, when, 0.5, 50),
  ])
  const a = choose(live, member, verified, regular).uplift!
  assert.equal(a.segmentGate?.monitor?.status, 'stable')
  assert.equal(a.segmentGate?.monitor?.weight, 1)
  assert.ok(a.actualExploreRate! > 0 && a.actualExploreRate! < first.uplift!.actualExploreRate!)
  assert.ok(a.audit && a.audit.baselineP > 0 && a.audit.baselineP < control.uplift!.probability)
})

test('flat factual response can alert without claiming an observed validation gain', () => {
  // Use the uniformly randomized policy to obtain email assignments at both
  // ends of the behavior range. There is no targeted comparison in these logs.
  const uniform = policy(10000)
  const snapshot = fit(warm, uniform)
  const records: Observation[] = []
  for (const interest of [0, 100]) {
    const features = facts(interest)
    const e = selectUplift(uniform, features, ids, snapshot.uplift, () => 0.5)
    assert.equal(e.action, 'email')
    assert.equal(e.uplift?.audit, undefined)
    assert.ok(e.uplift?.tracking?.signal)
    for (const fold of [false, true])
      records.push({
        at: at + 120 * day,
        fold,
        action: e.action,
        uplift: e.uplift,
        features,
        weight: 100,
        value: 0.5,
      })
  }
  const result = choose(live, member, fit([...warm, ...records]), regular)
  const monitor = result.uplift!.segmentGate!.monitor!
  assert.equal(monitor.responseN, 400)
  assert.equal(monitor.trigger, 'response')
  assert.equal(monitor.meanCents, null)
  assert.equal(monitor.status, 'fallback')
  assert.equal(result.action, 'no_action')
})

test('recent loss pauses one segment, discounts old data and continues testing until new gains restore it', () => {
  const first = choose(live, member, initial, regular)
  const control = choose(live, member, initial, probe)
  assert.equal(first.action, 'email')
  assert.equal(control.action, 'no_action')
  const alarmAt = at + 120 * day
  const loss = [...outcomes(first, alarmAt, 0.1, 450), ...outcomes(control, alarmAt, 0.5, 50)]
  const rows = [...warm, ...history('B'), ...loss]
  const paused = fit(rows)
  const baseline = choose(live, member, paused, regular)
  const a = baseline.uplift!
  const monitor = a.segmentGate!.monitor!
  assert.equal(monitor.n, 1000)
  assert.equal(monitor.trigger, 'net')
  assert.equal(monitor.status, 'fallback')
  assert.ok(monitor.upperCents !== null && monitor.upperCents < 0)
  assert.ok(monitor.weight > 0 && monitor.weight < 1)
  assert.equal(a.segmentGate?.enabled, false)
  assert.equal(a.tracking?.state, 'fallback')
  assert.equal(baseline.action, 'no_action')
  assert.ok(!a.exploring)
  assert.equal(choose(live, facts(0, 'B'), paused, regular).action, 'email')
  // Without dates these same records cannot supply evidence of recent loss.
  const undated = fit([...warm, ...loss.map((r) => ({ ...r, at: undefined }))])
  const unmonitored = choose(live, member, undated, regular)
  assert.equal(unmonitored.uplift?.segmentGate?.monitor?.n, 0)
  const email = (e: Evaluation) => e.scores.find((s) => s.id === 'email')!.netCents!
  assert.ok(email(baseline) < email(unmonitored))

  const challenge = choose(live, member, paused, probe)
  assert.equal(challenge.action, 'email')
  assert.ok(challenge.uplift?.audit?.probe)
  assert.equal(a.audit?.personal, 'email')
  assert.equal(a.audit?.baseline, 'no_action')
  close(a.probability, a.audit!.baselineP)
  close(challenge.uplift!.probability, a.audit!.personalP)
  const next = alarmAt + 30 * day
  const sparse = fit([...rows, ...outcomes(challenge, next, 0.78, 1)])
  const hold = choose(live, member, sparse, regular).uplift!
  assert.equal(hold.segmentGate?.monitor?.trigger, 'hold')
  assert.equal(hold.segmentGate?.monitor?.n, 2)
  assert.equal(hold.action, 'no_action')
  const recovery = [...outcomes(challenge, next, 0.78, 35), ...outcomes(baseline, next, 0.5, 465)]
  const restored = choose(live, member, fit([...recovery, ...rows]), regular).uplift!
  assert.equal(restored.segmentGate?.monitor?.status, 'restored')
  assert.equal(restored.segmentGate?.monitor?.n, 1000)
  assert.equal(restored.segmentGate?.monitor?.trigger, 'positive')
  assert.equal(restored.segmentGate?.enabled, true)
  assert.equal(restored.action, 'email')
  assert.equal(restored.tracking?.state, 'active')
})

test('pre-monitoring policies stay compatible without creating fictitious audit observations', () => {
  assert.ok(compatible(prior, live))
  const previous = fit(warm, prior)
  const old = choose(prior, member, previous, probe).uplift!
  assert.equal(old.audit, undefined)
  assert.equal(old.tracking, undefined)
  assert.equal(old.segmentGate?.monitor, undefined)
  assert.equal(old.action, 'email')
  const reused = choose(live, member, previous, probe).uplift!
  assert.equal(reused.audit, undefined)
  assert.equal(reused.action, old.action)
  assert.equal(reused.probability, old.probability)
  const rebuilt = choose(live, member, initial, probe).uplift!
  assert.equal(rebuilt.segmentGate?.monitor?.n, 0)
  assert.equal(rebuilt.segmentGate?.monitor?.meanCents, null)
  assert.equal(rebuilt.audit?.probe, true)
})
