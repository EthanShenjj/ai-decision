import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, template, v251Defaults, v262Defaults } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'

const ids = ['sms', 'email', 'no_action']
function policy(integrated = true, hierarchy = true) {
  return schema.parse({
    ...template,
    hours: 24,
    event: 'payment',
    features: [{ name: 'member', type: 'bool', max: 1, required: true, values: [] }],
    actions: ids.map((id) => ({ id, name: id, condition: '' })),
    revenue: {
      capCents: 1000,
      costs: [{ action: 'sms', smsCents: 10 }],
      payGuard: { maxDropBps: 100, referenceBps: 1700 },
      uplift: {
        v250: { ...(integrated ? v262Defaults : v251Defaults), hierarchy },
        minSamples: 60,
        exploreBps: 200,
      },
    },
  })
}

function cohort(
  date: number,
  sms: number,
  treated: number,
  controls = treated,
  organic = 0.1,
  leader?: string,
): Observation[] {
  return ids.flatMap((action, i) => {
    const count = action === 'no_action' ? controls : treated
    const paid = Math.round([sms, 0.2, organic][i] * count)
    return [count - paid, paid].map((weight, value) => ({
      at: date * day,
      action,
      value,
      weight,
      fold: false,
      features: { member: true },
      uplift: {
        action,
        candidates: ids,
        exploring: leader !== action,
        probability: leader ? (leader === action ? 0.98 : 0.01) : 1 / 3,
        actualExploreRate: leader ? 0.03 : 1,
      },
    }))
  })
}

function decide(rows: Observation[], p = policy(), member = true, seed = 17) {
  const model = JSON.parse(JSON.stringify(fitModel(p, rows)))
  return choose(p, { member }, { id: 'trial', ...model }, seed)
}
const outage = [...cohort(0, 0.4, 1000), ...cohort(1, 0.02, 800)]
const start = cohort(2, 0.45, 35, 15)
const rebound = [...outage, ...start, ...cohort(3, 0.45, 35, 15)]

test('V2.6.2 restores one healthy segment with no treatment prior or dependent peer', () => {
  const other = [...outage, ...cohort(2, 0.02, 35, 15), ...cohort(3, 0.02, 35, 15)].map((r) => ({
    ...r,
    features: { member: false },
  }))
  const rows = [...rebound, ...other]
  assert.equal(decide(rows, policy(false)).uplift!.v250!.best, 'email')
  for (const hierarchy of [true, false]) {
    const p = policy(true, hierarchy)
    const e = decide(rows, p)
    const sms = e.scores.find((s) => s.id === 'sms')!.uplift!
    assert.equal(e.uplift!.v250!.best, 'sms')
    assert.deepEqual(e.uplift!.v250!.fastRecovery!.pooled, [])
    assert.equal(sms.treatedN, 70)
    assert.equal(sms.controlN, 90)
    assert.equal(sms.v250!.donorWeight, 0)
    assert.equal(decide(rows, p, false).uplift!.v250!.best, 'email')
  }
})

test('V2.6.2 one-day improvement only redistributes probes with the original marginals', () => {
  const rows = [...outage, ...start]
  const before = decide(rows, policy(false)).uplift!
  const e = decide(rows)
  const u = e.uplift!
  const shares = u.explorationShares!
  assert.deepEqual(u.v250!.drift, ['sms'])
  assert.equal(u.v250!.best, 'email')
  assert.equal(u.actualExploreRate, before.actualExploreRate)
  assert.equal(u.actualExploreRate, 0.02)
  assert.ok(shares.sms > before.explorationShares!.sms)
  assert.ok(ids.every((id) => shares[id] > 0))
  const regular = e.payPlan!.mix.find((r) => r.id === e.action)?.share ?? 0
  assert.ok(Math.abs(u.probability - 0.02 * shares[e.action] - 0.98 * regular) < 1e-9)
})

test('V2.6.2 keeps balanced controls for simultaneous rebounds', () => {
  const rows = [...outage, ...start].flatMap((r) => [r, { ...r, features: { member: false } }])
  const next = decide(rows).uplift!
  const old = decide(rows, policy(false)).uplift!
  assert.deepEqual(next.explorationShares, old.explorationShares)
  assert.equal(next.probability, old.probability)
})

test('V2.6.2 day-stratified IPW retains precision after the serving probability jumps', () => {
  const rows = [
    ...outage,
    ...cohort(2, 0.45, 24, 15, 0.1, 'email'),
    ...cohort(3, 0.45, 600, 15, 0.1, 'sms'),
  ]
  const e = decide(rows)
  const sms = e.scores.find((s) => s.id === 'sms')!
  assert.equal(e.uplift!.v250!.best, 'sms')
  assert.ok(Math.abs(sms.uplift!.treatedN - 624) < 1e-6)
  assert.ok(Math.abs(sms.payRate! - 281 / 624) < 1e-6)
})

test('V2.6.2 rejects stale, retracted, small, confounded or missing local evidence', () => {
  for (const rows of [
    [...outage, ...cohort(2, 0.45, 25, 15), ...cohort(3, 0.45, 25, 15)],
    [...outage, ...cohort(2, 0.45, 35, 15, 0.38), ...cohort(3, 0.45, 35, 15, 0.38)],
    rebound.filter((r) => r.action !== 'no_action' || r.at! < 2 * day),
    rebound.filter((r) => r.at !== 3 * day),
    [...rebound, ...cohort(4, 0.01, 800)],
    [...rebound, ...cohort(20, 0.01, 800).filter((r) => r.action === 'email')],
    rebound.map((r) => (r.at! >= 2 * day ? { ...r, donor: true } : r)),
  ]) {
    assert.equal(decide(rows).uplift!.v250!.best, 'email')
  }
})
