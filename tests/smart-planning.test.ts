import assert from 'node:assert/strict'
import { test } from 'node:test'
import { learningCoffeebarExperiment } from '../lib/coffeebar-v310'
import { planConfirmation } from '../lib/confirmation-plan'
import { smartPlan } from '../lib/smart-planning'

const draft = () => learningCoffeebarExperiment().experiment!

test('V3.6 optimizes both 1772 conversion comparisons without touching the draft', () => {
  const e = draft()
  const before = structuredClone(e)
  const r = smartPlan(e)!
  assert.equal(r.evaluated, 4851)
  assert.deepEqual(r.split, { ai: 40, manual: 30, holdout: 30 })
  assert.equal(r.currentTotal, 718750)
  assert.equal(r.current.manual.total, 254503)
  assert.equal(r.total, 336094)
  assert.equal(r.saved, 382656)
  assert.equal((100 * r.savingsRate).toFixed(2), '53.24')
  assert.deepEqual(r.plan, planConfirmation({ ...e, ...r.split }))
  assert.equal(r.plan.manual.total, r.plan.holdout.total)
  assert.equal(r.plan.commercial, null)
  assert.equal(r.plan.projectedCostCents, undefined)
  assert.deepEqual(e, before)
  const again = smartPlan({ ...e, ...r.split })!
  assert.equal(again.saved, 0)
  assert.deepEqual(again.split, r.split)
})

test('V3.6 respects unequal baselines, share floors and maximum silent traffic', () => {
  const e = draft()
  e.confirmation!.holdoutBaselinePercent = 0.55
  const r = smartPlan(e)!
  assert.ok(r.split.holdout > r.split.manual)
  assert.equal(r.total, Math.max(r.plan.manual.total, r.plan.holdout.total))
  const bounded = smartPlan(e, { minShare: 15, maxHoldout: 20 })!
  assert.ok(Object.values(bounded.split).every((s) => s >= 15))
  assert.ok(bounded.split.holdout <= 20)
  assert.ok(bounded.total >= r.total)
  assert.deepEqual(planConfirmation({ ...e, ...bounded.split }), bounded.plan)
  const fixed = smartPlan(e, { minShare: 33, maxHoldout: 33 })!
  assert.equal(fixed.evaluated, 2)
  assert.equal(fixed.split.holdout, 33)
})

test('V3.6 estimates days and keeps the fixed cutoff intact when traffic is insufficient', () => {
  const e = draft()
  e.confirmation!.mode = 'conversion'
  e.confirmation!.dailyUsers = 10000
  const r = smartPlan(e, { validHours: 34 * 24 - 1 })!
  assert.equal(r.current.days, 72)
  assert.equal(r.plan.days, 34)
  assert.equal(r.feasible, false)
  assert.match(r.reasons.join(), /期限/)
  assert.ok(smartPlan(e, { validHours: 34 * 24 })!.feasible)
  e.confirmation!.dailyUsers = 1000000
  assert.equal(smartPlan(e)!.plan.days, 7)
  assert.ok(!smartPlan(e, { validHours: 167 })!.feasible)
})

test('V3.6 only permits priced recommendations under a specified budget, including explicit free sends', () => {
  const e = draft()
  assert.equal(smartPlan(e, { budgetCents: 0 })!.feasible, false)
  e.economics = { sendCostCents: 0, aiCostCents: 0 }
  assert.ok(smartPlan(e, { budgetCents: 0 })!.feasible)
  e.economics = { sendCostCents: 5, aiCostCents: 3 }
  const unconstrained = smartPlan(e)!
  assert.equal(unconstrained.plan.projectedCostCents, 1579644)
  const limited = smartPlan(e, { budgetCents: 1530000 })!
  assert.ok(limited.feasible)
  assert.ok(limited.total > unconstrained.total)
  assert.ok(limited.plan.projectedCostCents! <= 1530000)
  assert.equal(
    limited.plan.projectedCostCents,
    planConfirmation({ ...e, ...limited.split })!.projectedCostCents,
  )
  const blocked = smartPlan(e, { budgetCents: 1 })!
  assert.ok(!blocked.feasible)
  assert.match(blocked.reasons.join(), /预算/)
})

test('V3.6 verifies commercial candidates by joint simulation with independent minimums', () => {
  const e = draft()
  const c = e.confirmation!
  c.mode = 'commercial'
  assert.equal(smartPlan(e), null)
  c.commercial = {
    sdCents: 100,
    manualMarginCents: 2,
    holdoutMarginCents: 0,
    manualGapCents: 10,
    holdoutGapCents: 10,
  }
  assert.equal(smartPlan(e)!.feasible, false)
  e.economics = { sendCostCents: 5, aiCostCents: 3 }
  const r = smartPlan(e)!
  assert.equal(r.currentTotal, 13000)
  assert.ok(r.feasible && r.total < r.currentTotal && r.evaluated <= 7)
  assert.ok(r.plan.commercial!.jointPower >= 0.8)
  assert.deepEqual(r.plan, planConfirmation({ ...e, ...r.split }))
  assert.deepEqual(r, smartPlan(e))
  c.commercial.minimum = { ai: 3000, manual: 5000, holdout: 2000 }
  const guarded = smartPlan(e, { maxHoldout: 20, budgetCents: 2500000 })!
  assert.ok(guarded.split.holdout <= 20)
  assert.ok(guarded.total >= 10000 && guarded.plan.minimum.manual >= 5000)
  assert.deepEqual(guarded.plan, planConfirmation({ ...e, ...guarded.split }))
  c.commercial.sdCents = 0
  assert.equal(smartPlan(e), null)
})

test('V3.6 invalid splits, inputs and contradictory constraints never produce a plan', () => {
  const e = draft()
  for (const limits of [
    { minShare: 0 },
    { minShare: 34 },
    { minShare: 1.5 },
    { maxHoldout: 0 },
    { maxHoldout: 99 },
    { minShare: 20, maxHoldout: 19 },
    { budgetCents: NaN },
    { budgetCents: -1 },
    { validHours: NaN },
  ])
    assert.equal(smartPlan(e, limits), null)
  assert.equal(smartPlan({ ...e, manual: 20 }), null)
  assert.equal(smartPlan({ ...e, confirmation: undefined }), null)
  assert.equal(smartPlan({ ...e, verification: undefined }), null)
  assert.equal(smartPlan({ ...e, economics: { aiCostCents: -1 } }), null)
  e.confirmation!.holdoutBaselinePercent = e.verification!.targetPercent
  assert.equal(smartPlan(e), null)
})
