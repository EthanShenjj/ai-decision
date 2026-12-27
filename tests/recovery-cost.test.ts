import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, type PayAdjustment, type Score } from '../lib/domain'
import { addOutcome, correctionFromDays, newCohort } from '../lib/pay-correction'
import { optimizeMix } from '../lib/pay-guard'

const guard = {
  autoCorrect: true,
  adaptiveCorrectionLimit: true,
  maxCorrectionLossBps: 2000,
  referenceBps: 1600,
  maxDropBps: 100,
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b)
function closed(index: number, payers: number, n = 5000) {
  const c = newCohort(index * day)
  for (let i = 0; i < n; i++) addOutcome(c, 0.15, Number(i < payers), 'sms', 0.2)
  return c
}
const past = [closed(0, 1000), closed(1, 1000), closed(2, 1000)]
const shock = closed(3, 650)
const clear1 = closed(4, 840),
  clear2 = closed(5, 820)
const current = [...past, shock, clear1, clear2]
const state = (days: typeof past, fast = true, trim = true) =>
  correctionFromDays(days, days.at(-1)!.ready, fast, trim)
const arm = (id: string, payRate: number, netCents: number, paySE = 0): Score => ({
  id,
  payRate,
  netCents,
  paySE,
  draw: netCents / 10000,
  mean: netCents / 10000,
})
const scores = [arm('email', 0.12, 600), arm('sms', 0.2, 400, 0.002)]
const previous: PayAdjustment = { mode: 'release', extra: 0.01, discounts: { sms: 0.016 } }
const recovery = { action: 'sms', surplusRate: 0.004, allowance: 0.005, dailyReserve: 0.005 }
const improved = { ...previous, recovery }

test('release waits for consecutive mature passes AND repayment of the shock-day shortfall', () => {
  for (const days of [
    [...past, shock],
    [...past, shock, clear1],
    [...past, shock, closed(4, 760), closed(5, 760)],
    [...past, shock, closed(4, 800), closed(5, 800)], // exact repayment
    [...past, shock, closed(4, 749), closed(5, 950)],
    [...past, shock, clear1, closed(6, 920)], // missing day
    [...past, shock, closed(4, 130, 499), clear2],
    [...past, closed(3, 1000), clear1, clear2],
    [...current, closed(6, 650)],
  ])
    assert.equal(state(days)?.adjustment?.recovery, undefined)
  const high = state(current)!
  assert.equal(high.status, 'release')
  const saved = high.adjustment!.recovery!
  assert.equal(saved.action, 'sms')
  near(saved.surplusRate, 60 / 15000)
  near(saved.allowance, 0.005)
  near(saved.dailyReserve, Math.sqrt((0.15 * 0.85) / 5000))
  const smaller = state([...past, shock, clear1, closed(5, 780)])!.adjustment!.recovery!
  near(smaller.allowance, 20 / 10000)
  const { recovery: _, ...ordinary } = high.adjustment!
  assert.deepEqual(ordinary, state(current, true, false)!.adjustment)
  assert.equal(state(current, false)?.adjustment?.recovery, undefined)
})

test('late or corrected feedback can revoke savings without changing past snapshots', () => {
  const before = state(current)
  assert.ok(before?.adjustment?.recovery)
  assert.deepEqual(state(current), before)
  assert.equal(correctionFromDays(current, clear2.ready - 1, true)?.adjustment?.recovery, undefined)
  assert.equal(correctionFromDays(current, clear2.ready + 3 * day, true), undefined)
  const incomplete = closed(4, 840)
  for (let i = 0; i < 110; i++) addOutcome(incomplete, 0.15, undefined, 'sms')
  assert.equal(state([...past, shock, incomplete, clear2])?.adjustment?.recovery, undefined)
  assert.equal(state([...past, shock, clear1, closed(5, 700)])?.adjustment?.recovery, undefined)
  assert.ok(before?.adjustment?.recovery)
})

test('same-draw savings preserve the original floor, the larger uncertainty buffer, probes and the ceiling', () => {
  for (const probe of [0, 0.02, 0.08]) {
    const run = (adj: PayAdjustment) => optimizeMix(scores, 'email', guard, 0.35, probe, adj).payPlan
    const old = run(previous),
      plan = run(improved)
    const limit = plan.lossLimit!,
      audit = limit.adaptive!.saving!
    assert.ok(audit)
    near(audit.beforeRate, old.planRate)
    near(audit.beforeNetCents, old.lossLimit!.planNetCents)
    near(plan.floorRate, old.floorRate)
    near(plan.probeRate, probe)
    near(plan.reserve, old.reserve)
    near(limit.minimumNetCents, old.lossLimit!.minimumNetCents)
    assert.ok(limit.planNetCents > audit.beforeNetCents)
    assert.ok(plan.planRate >= plan.floorRate + plan.reserve - 1e-9)
    near(plan.planRate, old.planRate - recovery.allowance)
    const protectedPlan = run({ ...improved, recovery: { ...recovery, dailyReserve: 0.009 } })
    near(protectedPlan.planRate, guard.referenceBps / 10000 - 0.01 + 0.009)
  }
})

test('never economize against a new shock, an ineligible route, a binding net floor or insufficient headroom', () => {
  const run = (adj: PayAdjustment, p = guard, arms = scores) =>
    optimizeMix(arms, 'email', p, 0.5, 0.02, adj).payPlan.lossLimit?.adaptive?.saving
  assert.equal(run({ ...improved, mode: 'tighten' }), undefined)
  assert.equal(run({ ...improved, shock: { action: 'sms', gap: 0.02, overstatement: 0.05 } }), undefined)
  assert.equal(run({ ...improved, recovery: { ...recovery, action: 'hidden' } }), undefined)
  assert.equal(run({ ...improved, recovery: { ...recovery, dailyReserve: 0.025 } }), undefined)
  assert.equal(run(improved, { ...guard, maxCorrectionLossBps: 0 }), undefined)
  assert.equal(run(improved, { ...guard, adaptiveCorrectionLimit: false }), undefined)
  assert.equal(run(improved, guard, [scores[0], arm('sms', 0.2, 800)]), undefined)
  assert.equal(run(improved, guard, [arm('email', 0.12, -50), arm('sms', 0.2, -90)]), undefined)
})

test('cost pressure uses mature frozen prices, positive bases and same-route forecast decline', () => {
  const limit = optimizeMix(scores, 'email', guard, 0.25, 0, improved).payPlan.lossLimit!
  const settled = (index: number, prediction: number, base: number, cost: number, n = 5000) => {
    const c = newCohort(index * day)
    const snapshot = { ...limit, baselineNetCents: base, planNetCents: base - cost }
    for (let i = 0; i < n; i++) addOutcome(c, 0.15, Number(i < 0.17 * n), 'sms', prediction, snapshot)
    addOutcome(c, 0.15, undefined, 'sms', prediction, { ...snapshot, baselineNetCents: 1e9 })
    return c
  }
  const check = (a: typeof shock, b: typeof shock, ceiling = 2000) =>
    correctionFromDays([...past, shock, a, b], b.ready, true, true, ceiling)?.adjustment?.costControl
  const a = settled(4, 0.19, 300, 60)
  const b = settled(5, 0.18, 100, 4)
  const signal = check(a, b)!
  near(signal.lossRate, 0.16)
  near(signal.targetRate, 0.12)
  near(signal.credit, Math.sqrt((0.15 * 0.85) / 5000) / 4)
  assert.deepEqual(check(a, b), signal)
  assert.equal(check(a, b, 0), undefined)
  assert.equal(check(a, b, 3000), undefined)
  assert.equal(check(a, settled(5, 0.205, 100, 20)), undefined)
  assert.equal(check(settled(4, 0.19, 100, 12), settled(5, 0.18, 100, 12)), undefined)
  assert.equal(check(a, closed(5, 710)), undefined)
  assert.equal(check(a, settled(6, 0.18, 100, 20)), undefined)
  assert.equal(check(a, settled(5, 0.18, 100, 20, 499)), undefined)
  assert.equal(check(clear1, clear2), undefined)
  near(check(a, settled(5, 0.18, -100, 0))!.lossRate, 0.2)
  const inputs = [...past, shock, a, b]
  assert.equal(
    correctionFromDays(inputs, b.ready - 1, true, true, 2000)?.adjustment?.costControl,
    undefined,
  )
  assert.equal(correctionFromDays(inputs, b.ready, true, true)?.adjustment?.costControl, undefined)
  assert.equal(
    correctionFromDays(inputs, b.ready, true, false, 2000)?.adjustment?.costControl,
    undefined,
  )
})

test('the two savings share a single surplus and leave all prices, probes and model reserve intact', () => {
  const control = { lossRate: 0.2, targetRate: 0.12, credit: 0.0025 }
  const adj = { ...improved, extra: 0.006, recovery: { ...recovery, allowance: 0.004 } }
  for (const probe of [0, 0.02, 0.08]) {
    const choose = (c: PayAdjustment) => optimizeMix(scores, 'email', guard, 0.5, probe, c).payPlan
    const old = choose(adj)
    const plan = choose({ ...adj, costControl: control })
    const limit = plan.lossLimit!
    const audit = limit.adaptive!.control!
    near(audit.beforeRate, old.planRate)
    near(audit.beforeNetCents, old.lossLimit!.planNetCents)
    near(limit.baselineNetCents, old.lossLimit!.baselineNetCents)
    near(limit.minimumNetCents, old.lossLimit!.minimumNetCents)
    near(limit.adaptive!.saving!.beforeRate - plan.planRate, adj.recovery.allowance)
    near(plan.probeRate, probe)
    assert.ok(limit.planNetCents > audit.beforeNetCents)
    assert.ok(plan.planRate >= plan.floorRate + plan.reserve - 1e-9)
    const small = choose({ ...adj, extra: 0.001, costControl: control })
    near(small.planRate, small.floorRate + small.reserve)
    const exhausted = choose({ ...improved, costControl: control })
    assert.equal(exhausted.lossLimit?.adaptive?.control, undefined)
  }
})

test('two expensive mature days can overcome a cheap pre-shock week, one day cannot', () => {
  const limit = optimizeMix(scores, 'email', guard, 0.25, 0, improved).payPlan.lossLimit!
  function priced(index: number, prediction: number, base: number, cost: number, payers = 850) {
    const c = newCohort(index * day)
    const frozen = {
      ...limit,
      status: 'within' as const,
      baselineNetCents: base,
      planNetCents: base - cost,
    }
    for (let i = 0; i < 5000; i++) addOutcome(c, 0.15, Number(i < payers), 'sms', prediction, frozen)
    return c
  }
  const low = priced(2, 0.2, 1000, 10, 1000)
  const before = [...past.slice(0, 2), low, shock]
  const a = priced(4, 0.19, 300, 60)
  const b = priced(5, 0.18, 100, 16)
  const adjust = (first: typeof a, second: typeof b, enabled = true, now = second.ready) =>
    correctionFromDays([...before, first, second], now, true, true, 2000, enabled)?.adjustment
  const active = adjust(a, b)!
  assert.equal(active.costControl, undefined)
  assert.ok(active.recentCost)
  near(active.recentCost.lossRate, 0.19)
  near(active.recentCost.targetRate, 0.12)
  assert.ok(active.recentCost.credit > 0 && active.recentCost.credit <= active.recovery!.dailyReserve)
  assert.equal(adjust(a, b, false)?.recentCost, undefined)
  const capped = { ...a, constrained: a.priced }
  const oneFree = adjust(capped, b)?.recentCost
  assert.ok(oneFree && oneFree.credit < active.recentCost.credit)
  assert.equal(adjust(capped, { ...b, constrained: b.priced })?.recentCost, undefined)
  assert.equal(adjust(capped, { ...b, constrained: b.priced / 2 })?.recentCost, undefined)
  assert.equal(adjust(a, { ...b, priced: 499 })?.recentCost, undefined)
  assert.equal(adjust(a, b, true, b.ready - 1)?.recentCost, undefined)
  assert.equal(adjust(a, b, true, b.ready + 3 * day)?.recentCost, undefined)
  for (const bad of [
    priced(5, 0.18, 100, 12), // exactly on the threshold
    priced(5, 0.18, 0, 0),
    priced(5, 0.18, 100, 19, 720),
    priced(5, 0.2, 100, 19),
    priced(6, 0.18, 100, 19),
  ])
    assert.equal(adjust(a, bad)?.recentCost, undefined)
  assert.equal(adjust(priced(4, 0.19, 300, 30), b)?.recentCost, undefined)
  const revised = priced(5, 0.18, 100, 16)
  for (let i = 0; i < 110; i++) addOutcome(revised, 0.15, undefined, 'sms')
  assert.equal(adjust(a, revised)?.recentCost, undefined)
  assert.deepEqual(adjust(a, b), active)
})

test('the two-day window overlaps the weekly credit and can only change a still-expensive plan', () => {
  const adj = {
    ...improved,
    extra: 0.006,
    discounts: { sms: 0.02 },
    costControl: { lossRate: 0.15, targetRate: 0.12, credit: 0.00075 },
  }
  const recentCost = { lossRate: 0.19, targetRate: 0.12, credit: 0.002 }
  const next = { ...adj, recentCost }
  const expensive = [scores[0], arm('sms', 0.2, 120, 0.002)]
  for (const probe of [0, 0.02, 0.08]) {
    const run = (c: PayAdjustment, arms = expensive, g = guard) =>
      optimizeMix(arms, 'email', g, 0.4, probe, c).payPlan
    const old = run(adj)
    const plan = run(next)
    const limit = plan.lossLimit!
    const audit = limit.adaptive!.recentSaving!
    assert.ok(audit)
    near(audit.beforeRate, old.planRate)
    near(audit.beforeNetCents, old.lossLimit!.planNetCents)
    near(limit.baselineNetCents, old.lossLimit!.baselineNetCents)
    near(limit.minimumNetCents, old.lossLimit!.minimumNetCents)
    near(plan.probeRate, probe)
    assert.ok(limit.planNetCents > audit.beforeNetCents)
    assert.ok(plan.planRate + 1e-9 >= plan.floorRate + plan.reserve)
    assert.ok(limit.adaptive!.control!.beforeRate - plan.planRate <= recentCost.credit + 1e-9)
    assert.ok(limit.adaptive!.saving!.beforeRate - plan.planRate <= recovery.allowance + 1e-9)
    assert.equal(run(next, scores).lossLimit?.adaptive?.recentSaving, undefined)
    const easing = run({ ...next, recentCost: { ...recentCost, lossRate: 0.2, credit: 0.0008 } })
    assert.equal(easing.lossLimit?.adaptive?.recentSaving, undefined)
    near(easing.planRate, old.planRate)
    assert.equal(
      run(next, expensive, { ...guard, adaptiveCorrectionLimit: false }).lossLimit?.adaptive
        ?.recentSaving,
      undefined,
    )
    assert.equal(run({ ...next, mode: 'tighten' }).lossLimit?.adaptive?.recentSaving, undefined)
    assert.equal(
      run({ ...next, shock: { action: 'sms', gap: 0.01, overstatement: 0.05 } }).lossLimit?.adaptive
        ?.recentSaving,
      undefined,
    )
  }
})
