import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  commercialPlan,
  commercialStatistics,
  type CommercialUser,
  type CommercialPlan,
} from '../lib/commercial-statistics'

const split = { ai: 45, manual: 45, holdout: 10 }
const plan: CommercialPlan = {
  minimum: { ai: 30, manual: 30, holdout: 30 },
  manualMarginCents: 2,
  holdoutMarginCents: 0,
}
function group(arm: CommercialUser['arm'], mean: number, size = 100, stratum = 'all'): CommercialUser[] {
  return Array.from({ length: size }, (_, i) => ({
    arm,
    stratum,
    revenueCents: mean + 10 * (i % 2 ? 1 : -1),
    costCents: 0,
  }))
}
function trial(a: number, m: number, h: number) {
  return [...group('ai', a), ...group('manual', m), ...group('holdout', h)]
}

test('commercial planning targets joint power with the same AI users in both contrasts', () => {
  const estimate = commercialPlan(split, 100, 10, 10)!
  assert.deepEqual(estimate, commercialPlan(split, 100, 10, 10))
  assert.ok(estimate.jointPower >= 0.8 && estimate.jointPower < 0.85)
  // A-H alone needs about 12,797 users by the normal approximation.
  assert.ok(estimate.total > 12795 && estimate.total < 14500)
  assert.ok(estimate.minimum.holdout >= 0.1 * (estimate.total - 10))
  assert.equal(estimate.minimum.ai, estimate.minimum.manual)
  assert.ok(commercialPlan(split, 200, 10, 10)!.total > 3.98 * estimate.total)
  assert.ok(commercialPlan(split, 100, 1, 10)!.total > estimate.total)
  assert.ok(commercialPlan(split, 100, 10, 1)!.total > estimate.total)
  assert.equal(commercialPlan({ ...split, ai: 40 }, 100, 10, 10), null)
  for (const bad of [0, NaN, Infinity, -1]) {
    assert.equal(commercialPlan(split, bad, 10, 10), null)
    assert.equal(commercialPlan(split, 100, bad, 10), null)
    assert.equal(commercialPlan(split, 100, 10, bad), null)
  }
  assert.equal(commercialPlan(split, 100, 10, 1e-30), null)
})

test('bootstrap is deterministic, joint, user-level and conservative at a tied margin', () => {
  const users = trial(100, 65, 85)
  const stats = commercialStatistics(users, plan)
  assert.deepEqual(stats, commercialStatistics([...users].reverse(), plan))
  assert.equal(stats.replicates, 10_000)
  assert.equal(stats.confidence, 1 - 0.05 / 3)
  assert.equal(stats.status, 'positive')
  assert.deepEqual(
    stats.comparisons.map((x) => x.netCents),
    [35, 15, -20],
  )
  const first = stats.comparisons[0]
  // 100 per arm, population SD=10, adjusted critical value 2.394.
  assert.ok(Math.abs(first.interval!.low - (35 - 2.394 * Math.sqrt(2))) < 0.4)
  assert.ok(Math.abs(first.interval!.high - (35 + 2.394 * Math.sqrt(2))) < 0.4)
  assert.equal(
    commercialStatistics(users, { ...plan, manualMarginCents: first.interval!.low }).status,
    'inconclusive',
  )
  assert.equal(commercialStatistics(users, { ...plan, holdoutMarginCents: 15 }).status, 'inconclusive')
  assert.equal(commercialStatistics(trial(50, 30, 50), plan).status, 'inconclusive')
  assert.equal(commercialStatistics(trial(50, 30, 70), plan).status, 'negative')
})

test('inadequate support blocks profit claims, without masking a valid negative contrast', () => {
  const weakHoldout = { ...plan, minimum: { ...plan.minimum, holdout: 200 } }
  assert.equal(commercialStatistics(trial(100, 70, 40), weakHoldout).status, 'insufficient')
  const bad = commercialStatistics(trial(60, 70, 40), weakHoldout)
  assert.equal(bad.status, 'negative')
  assert.equal(bad.comparisons[1].interval, null)
  assert.ok(bad.comparisons[0].interval!.high < 0)
  assert.match(bad.reasons.join(' '), /不触达组.*200/)
  const s = commercialStatistics([...group('ai', 110), ...group('manual', 75)], plan)
  assert.equal(s.status, 'insufficient')
  assert.equal(s.comparisons[1].netCents, null)
  assert.equal(s.comparisons[2].netCents, null)
})

test('common pooled stratum mix removes a spurious Simpson effect without dropping a missing cell', () => {
  const data = [
    ...group('ai', 500, 70, 'high'),
    ...group('ai', 100, 30, 'low'),
    ...group('manual', 500, 30, 'high'),
    ...group('manual', 100, 70, 'low'),
    ...group('holdout', 500, 50, 'high'),
    ...group('holdout', 100, 50, 'low'),
  ]
  const r = commercialStatistics(data, plan)
  assert.equal(r.status, 'inconclusive')
  assert.deepEqual(
    r.comparisons.map((x) => x.netCents),
    [0, 0, 0],
  )
  assert.ok(r.comparisons[0].interval!.high < 6)
  // ROI is reported from raw means. Costs of 10 per high-stratum member
  // imply a raw cost gap of 7 - 3 = 4 while adjusted net means stay equal.
  const priced = commercialStatistics(
    data.map((u) => ({ ...u, costCents: u.stratum === 'high' ? 10 : 0 })),
    plan,
  )
  assert.equal(priced.comparisons[0].netCents, 0)
  assert.deepEqual(priced.comparisons[0].costInterval, { low: 4, high: 4 })
  assert.equal(priced.comparisons[0].roiUnstable, false)
  const missing = commercialStatistics(data.slice(0, -50), plan)
  assert.equal(missing.status, 'insufficient')
  assert.match(missing.reasons.join(' '), /缺少可比/)
  assert.equal(missing.comparisons[1].netCents, null)
})

test('rare outcomes, dominant payments, constants and malformed ledger entries cannot qualify', () => {
  const data = trial(120, 75, 55)
  for (const u of data.slice(0, 96)) u.revenueCents = 0
  assert.match(commercialStatistics(data, plan).reasons.join(' '), /不足 5/)
  const dominated = trial(120, 75, 55)
  dominated[0].revenueCents = 1_000_000
  assert.match(commercialStatistics(dominated, plan).reasons.join(' '), /单个用户/)
  for (const u of dominated.slice(0, 100)) u.revenueCents = 120
  assert.match(commercialStatistics(dominated, plan).reasons.join(' '), /无组内变异/)
  for (const value of [NaN, 0.5, -1, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
    dominated[0].revenueCents = value
    assert.equal(commercialStatistics(dominated, plan).status, 'insufficient')
  }
  assert.equal(
    commercialStatistics(trial(200, 100, 100), { ...plan, manualMarginCents: -1 }).status,
    'insufficient',
  )
})

test('resampling keeps ledger items together and flags an unstable cost divisor', () => {
  const data = trial(100, 80, 60)
  for (const [i, d] of data.entries()) {
    const common = i % 100
    d.revenueCents += common
    d.costCents = common + Number(d.arm === 'ai')
  }
  const r = commercialStatistics(data, plan)
  const am = r.comparisons[0]
  assert.equal(am.netCents, 19)
  assert.ok(am.interval!.high - am.interval!.low < 8)
  assert.ok(am.costInterval!.low < 0 && am.costInterval!.high > 0)
  assert.equal(am.roiUnstable, true)
  assert.equal(r.comparisons[2].roiUnstable, false)
  assert.deepEqual(r, commercialStatistics(data.reverse(), plan))
})

test('compressed bootstrap retains variation under sparse paid orders in a large cohort', () => {
  const users = trial(100, 70, 60)
  for (const arm of ['ai', 'manual', 'holdout'] as const) {
    const zero = { arm, stratum: 'all', costCents: 0, revenueCents: 0 }
    for (let i = 0; i < 9_900; i++) users.push(zero)
  }
  const r = commercialStatistics(users, plan)
  // 100 nonzero out of 10,000. Approx SD of difference is 0.122.
  const am = r.comparisons[0]
  assert.ok(Math.abs(am.netCents! - 0.3) < 1e-9)
  assert.ok(Math.abs(am.interval!.high - 0.594) < 0.04)
  assert.ok(Math.abs(am.interval!.low - 0.006) < 0.04)
})
