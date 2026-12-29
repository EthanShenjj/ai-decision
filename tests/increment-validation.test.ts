import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { initialWindow, type Decision } from '../lib/domain'
import { buildExperimentReport } from '../lib/experiment-report'
import { conversionPlan, validateIncrement } from '../lib/increment-validation'
import { payment, policy, setup, start } from './payment-fixture'

const split = { ai: 45, manual: 45, holdout: 10 }
const plan = conversionPlan(split, 0.2, 0.422) // Exactly 90 users per compared arm.

test('80% power at two-sided family alpha 5% accounts for unused traffic and unequal arm sizes', () => {
  assert.deepEqual(conversionPlan(split, 0.005, 0.006), {
    baseline: 0.005,
    target: 0.006,
    control: 'manual',
    ai: 114526,
    comparison: 114526,
    total: 254503,
  })
  assert.deepEqual(conversionPlan(split, 0.005, 0.006, 'holdout'), {
    baseline: 0.005,
    target: 0.006,
    control: 'holdout',
    ai: 323434,
    comparison: 71875,
    total: 718750,
  })
  const uneven = conversionPlan({ ai: 30, manual: 60, holdout: 10 }, 0.005, 0.006)
  assert.equal(uneven?.ai, 84637)
  assert.equal(uneven?.comparison, 169274)
  assert.equal(uneven?.total, 282124)
})

test('invalid plans cannot look like zero required users, sparse plans budget for the report guards', () => {
  for (const [baseline, target] of [
    [0, 0.1],
    [0.1, 1],
    [0.2, 0.2],
    [0.3, 0.2],
    [NaN, 0.2],
    [0.1, 0.1 + Number.EPSILON],
  ])
    assert.equal(conversionPlan(split, baseline, target), null)
  assert.equal(conversionPlan({ ...split, holdout: 1 }, 0.1, 0.2), null)
  assert.equal(conversionPlan({ ai: 50, manual: 50, holdout: 0 }, 0.1, 0.2), null)
  const sparse = conversionPlan(split, 0.001, 0.9)
  assert.ok(sparse && sparse.comparison >= 5000 && sparse.ai >= 50)
})

function fixture(t: TestContext, ai = 50, manual = 18, shift = 0) {
  const { s, launch, time, feedback } = setup(t)
  const b = launch({
    ...policy(),
    revenue: undefined,
    validHours: 12,
    experiment: { ...split, priority: ['email'] },
  })
  const events = []
  for (const [arm, converted, assigned] of [
    ['ai', ai, 90 + shift],
    ['manual', manual, 90 - shift],
    ['holdout', 5, 20],
  ] as const) {
    const action = arm === 'holdout' ? 'no_action' : 'email'
    for (let i = 0; i < assigned; i++) {
      const player = arm + i
      const d: Decision = {
        id: 'D_' + player,
        binding: b.id,
        player,
        at: start,
        ...initialWindow(b.config, action, start),
        write: 'accepted',
        route: b.config.run + '|' + action,
        attempts: 1,
        rewards: [],
        eval: { arm, action, model: 'M000', features: {}, x: [], scores: [], excluded: {} },
        ...(arm === 'ai' && i === 0 && { delivery: 'failed' as const }),
      }
      s.put('decision', player, d, b.id)
      if (i < converted) events.push(payment(player, player))
    }
  }
  time(12)
  feedback(b, 'batch', events)
  return buildExperimentReport(s, b)
}

test('the fixed AI vs manual contrast uses all assigned members and simultaneous intervals', (t) => {
  const report = fixture(t)
  assert.equal(report.arms[0].failed, 1)
  assert.equal(report.arms[0].conversion, 50 / 90)
  report.comparisons.reverse()
  assert.equal(validateIncrement(report, plan, true).status, 'positive')
  assert.equal(validateIncrement(fixture(t, 18, 50), plan, true).status, 'negative')
  const weak = fixture(t, 32, 18)
  const interval = weak.comparisons[0].interval
  assert.ok(interval && interval.p < 0.05 && interval.adjustedP > 0.05)
  assert.equal(validateIncrement(weak, plan, true).status, 'inconclusive')
})

test('observed lift cannot override incomplete outcomes, receipts, allocation or integrity checks', (t) => {
  const report = fixture(t)
  assert.equal(validateIncrement(report, plan, false).status, 'blocked')
  for (const change of [
    { final: false },
    { ready: report.assigned - 1 },
    { allocationP: null },
    { primary: 'netCents' as const },
    { arms: report.arms.map((a) => (a.arm === 'holdout' ? { ...a, noAction: 19 } : a)) },
    { arms: report.arms.map((a) => (a.arm === 'manual' ? { ...a, uncertain: 1 } : a)) },
    { comparisons: report.comparisons.slice(1) },
  ]) {
    const result = validateIncrement({ ...report, ...change }, plan, true)
    assert.equal(result.status, 'blocked')
    assert.ok(result.reasons.length)
  }
  const skewed = fixture(t, 50, 18, 26)
  assert.ok(skewed.allocationWarning)
  const smaller = conversionPlan(split, 0.2, 0.5)
  assert.match(validateIncrement(skewed, smaller, true).reasons.join(' '), /分流比例异常/)
  const sparse = fixture(t, 4, 50)
  assert.equal(sparse.comparisons[0].interval, null)
  assert.equal(validateIncrement(sparse, plan, true).status, 'blocked')
})

test('a valid primary plan requires enough assignments in both arms even when total enrollment is high', (t) => {
  const report = fixture(t)
  assert.equal(validateIncrement(report, null, true).status, 'blocked')
  const secondary = conversionPlan(split, 0.2, 0.5, 'holdout')
  assert.equal(validateIncrement(report, secondary, true).status, 'blocked')
  assert.ok(plan && report.assigned === plan.total)
  for (const shift of [-1, 1]) {
    const imbalance = fixture(t, 50, 18, shift)
    assert.equal(imbalance.allocationWarning, false)
    const result = validateIncrement(imbalance, plan, true)
    assert.equal(result.status, 'blocked')
    assert.match(result.reasons.join(' '), /样本不足/)
  }
})
