import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, type Evaluation } from '../lib/domain'
import { choose, fitModel, random, transform, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { journeyPolicy } from '../lib/paths'
import { refreshRapid, selectUplift } from '../lib/uplift'

const template = journeyPolicy('contextual')
const ids = ['webhook', 'email', 'no_action']
const facts = (interest: number, segment = 'A') => ({
  segment,
  interest,
  email_allowed: true,
  webhook_allowed: true,
})

function policy(rapid = true, exploreBps = 1000) {
  return schema.parse({
    ...template,
    actions: template.actions.filter((a) => ids.includes(a.id)),
    features: [
      ...template.features.filter((f) => f.name !== 'in_app_allowed'),
      { name: 'interest', type: 'number', max: 100, required: true, values: [] },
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
        continual: true,
        ...(rapid && { rapid }),
      },
    },
  })
}

// Both segments have the same pooled preference for no contact, and an
// individual email advantage for low interest. The old logs have no monitor.
const warm: Observation[] = []
for (const segment of ['A', 'B'])
  for (const fold of [false, true])
    for (const interest of [0, 100])
      for (const action of ids) {
        const probability = action === 'no_action' ? 0.5 : 0.25
        warm.push({
          action,
          at: 0,
          fold,
          features: facts(interest, segment),
          weight: 8000 * probability,
          value: action === 'no_action' ? 0.5 : action === 'webhook' ? 0.05 : interest ? 0.12 : 0.78,
          uplift: { action, candidates: ids, probability, exploring: true },
        })
      }
const live = policy()
const previous = policy(false)
const uniform = policy(true, 10000)
const frozen = { ...fitModel(live, warm), id: 'frozen' }
const member = facts(0)
const at = 90 * day
type Snapshot = typeof frozen
const refresh = (anchor: Snapshot, rows: Observation[]): Snapshot => ({
  ...anchor,
  id: 'refreshed',
  uplift: refreshRapid(live, anchor.uplift!, rows, (r) => transform(live, r).features),
})
function seedBetween(lo: number, hi: number) {
  for (let seed = 0; seed < 10000; seed++) {
    const draw = random(seed)()
    if (draw > lo && draw < hi) return seed
  }
  throw Error('Missing input draw')
}
const ordinary = seedBetween(0.4, 0.8)
const probe = seedBetween(0.02, 0.04)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' != ' + b)

// Two balanced sets of factual email receipts. Each segment individually
// falls short of the original 300-row guard, but together they have 520 rows.
function responses(anchor: Snapshot, segment: string, ratio: number, when = at): Observation[] {
  return [0, 100].map((interest) => {
    const features = facts(interest, segment)
    const e = selectUplift(uniform, features, ids, anchor.uplift, () => 0.5)
    assert.equal(e.action, 'email')
    assert.ok(e.uplift?.tracking?.signal)
    assert.equal(e.uplift.audit, undefined)
    return {
      at: when,
      features,
      action: e.action,
      uplift: e.uplift,
      weight: 130,
      fold: interest === 0,
      value: (4500 + ratio * e.uplift.tracking.signal) / 10000,
    }
  })
}
const flat = [...responses(frozen, 'A', 0), ...responses(frozen, 'B', 0)]

test('rapid refresh reuses compatible randomized history without changing earlier decisions', () => {
  assert.ok(compatible(previous, live))
  const old = { ...fitModel(previous, warm), id: 'old' }
  const before = choose(previous, member, old, ordinary)
  assert.equal(before.uplift?.segmentGate?.monitor?.fast, undefined)
  assert.deepEqual(choose(live, member, old, ordinary), before)
  const refreshed = refresh(old, flat)
  assert.equal(choose(live, member, refreshed, ordinary).action, 'no_action')
  assert.deepEqual(choose(previous, member, old, ordinary), before)
  assert.throws(() => refreshRapid(previous, old.uplift!, flat, (r) => r), /TRAINING_INVALID/)
  assert.deepEqual(refresh(frozen, warm).uplift, frozen.uplift)
})

test('full refit gives additional weight to settled recent receipts without multiplying repeat counts', () => {
  const fresh = responses(frozen, 'A', 0.65).map((r) => ({ ...r, value: r.value + 0.04 }))
  const rows = [...warm, ...fresh]
  const score = (p: typeof live) => {
    const fit = { ...fitModel(p, rows), id: 'updated' }
    return choose(p, member, fit, ordinary).scores.find((s) => s.id === 'email')!.netCents!
  }
  // 4 old email cells with 2000 observations at 1/4 and 2 fresh cells
  // with 130 observations at 1/3. Only the latter shift the mean by 400.
  const expected = (factor: number) => 4500 + (400 * 780 * factor) / (32000 + 780 * factor)
  close(score(previous), expected(1))
  close(score(live), expected(1.5))
})

test('calibration scales only the individual contrast and changes a marginal recommendation', () => {
  const snapshot = structuredClone(frozen)
  const refreshed = refresh(frozen, responses(frozen, 'A', 0.65))
  const near = facts(39)
  const before = choose(live, near, frozen, ordinary)
  const after = choose(live, near, refreshed, ordinary)
  const fast = after.uplift!.segmentGate!.monitor!.fast!
  assert.ok(fast.gainScale >= 0.65 && fast.gainScale < 1)
  assert.equal(fast.recentN, 260)
  assert.equal(fast.pooledRatio, null)
  const email = (e: Evaluation) => e.scores.find((s) => s.id === 'email')!
  const a = email(before).uplift!.individual!
  const b = email(after).uplift!.individual!
  assert.equal(a.baseCents, b.baseCents)
  assert.equal(email(before).netCents, email(after).netCents)
  close(b.adjustmentCents, a.adjustmentCents * fast.gainScale)
  close(
    b.adjustmentCents,
    b.contributions.reduce((n, c) => n + c.cents, 0),
  )
  close(email(after).uplift!.effectCents!, b.baseCents + b.adjustmentCents)
  assert.equal(before.action, 'email')
  assert.equal(after.action, 'no_action')
  assert.equal(choose(live, facts(39, 'B'), refreshed, ordinary).action, 'email')
  assert.deepEqual(frozen, snapshot)
  assert.deepEqual(choose(live, near, frozen, ordinary), before)
})

test('shared response decay pauses eligible users but cannot override eligibility or assignment odds', () => {
  const single = refresh(frozen, responses(frozen, 'A', 0))
  assert.equal(choose(live, member, single, ordinary).uplift?.segmentGate?.enabled, true)
  const paused = refresh(frozen, flat)
  const base = choose(live, member, paused, ordinary).uplift!
  const challenge = choose(live, member, paused, probe).uplift!
  assert.equal(base.segmentGate?.monitor?.trigger, 'shared')
  assert.equal(base.tracking?.state, 'fallback')
  assert.equal(base.action, 'no_action')
  assert.equal(challenge.action, 'email')
  assert.ok(challenge.audit?.probe && challenge.exploring)
  close(base.probability, base.audit!.baselineP)
  close(challenge.probability, base.audit!.personalP)
  const third = selectUplift(live, member, ids, paused.uplift, () => 0).uplift!
  assert.equal(third.action, 'webhook')
  close(base.probability + challenge.probability + third.probability, 1)
  const denied = { ...member, email_allowed: false }
  const legal = choose(live, denied, paused, probe)
  assert.deepEqual(legal.uplift?.candidates, ['webhook', 'no_action'])
  assert.equal(legal.uplift?.audit, undefined)
  assert.equal(legal.uplift?.explorationShares?.email, undefined)
  const blocked = choose(live, { ...denied, webhook_allowed: false }, paused, probe)
  assert.ok(blocked.blocked && !blocked.uplift)
  assert.equal(choose(policy(true, 0), member, paused, probe).uplift?.probability, 1)
  const all = choose(uniform, member, paused, probe).uplift!
  close(all.probability, 1 / ids.length)
  assert.equal(all.audit, undefined)
  assert.throws(() => refresh(frozen, [{ ...flat[0], features: denied }]), /TRAINING_INVALID/)
})

test('a rebound needs fresh randomized support and only provisionally restores the responding segment', () => {
  const paused = refresh(frozen, flat)
  const when = at + 7 * day
  const back = responses(paused, 'A', 1, when)
  const unchanged = choose(live, member, refresh(paused, [...flat, ...back]), ordinary)
  assert.equal(unchanged.uplift?.segmentGate?.monitor?.trigger, 'hold')
  const control = choose(live, member, paused, ordinary)
  const trial = choose(live, member, paused, probe)
  const audit = trial.uplift!.audit!
  // A small positive estimate (+30 cents) with a negative lower bound.
  // The early re-entry therefore also needs the observed response rebound.
  const net = audit.personalNet + (audit.baselineNet - audit.personalNet + 30) * 10 * audit.personalP
  const visits = (e: Evaluation, cents: number, weight: number): Observation => ({
    at: when,
    features: member,
    action: e.action,
    uplift: e.uplift,
    fold: false,
    weight,
    value: cents / 10000,
  })
  const verified = [visits(control, audit.baselineNet, 900), visits(trial, net, 100)]
  const refreshed = refresh(paused, [...flat, ...back, ...verified])
  const restored = choose(live, member, refreshed, ordinary)
  const monitor = restored.uplift!.segmentGate!.monitor!
  assert.equal(monitor.n, 1000)
  close(monitor.meanCents!, 30)
  assert.equal(monitor.status, 'restored')
  assert.equal(monitor.trigger, 'rebound')
  assert.equal(monitor.fast?.recovery, 'calibration')
  assert.ok(monitor.fast!.gainScale > 0 && monitor.fast!.gainScale < 1)
  assert.equal(restored.action, 'email')
  assert.equal(choose(live, facts(0, 'B'), refreshed, ordinary).action, 'no_action')
  assert.equal(choose(live, member, paused, ordinary).action, 'no_action')
  assert.equal(choose(live, member, frozen, ordinary).action, 'email')
})
