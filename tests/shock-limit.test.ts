import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, type Score } from '../lib/domain'
import { addOutcome, correctionFromDays, newCohort } from '../lib/pay-correction'
import { optimizeMix } from '../lib/pay-guard'

function cohort(i: number, sms = 400, email = 360, n = 2000, predicted = true) {
  const c = newCohort(i * day)
  for (let j = 0; j < n; j++) addOutcome(c, 0.15, Number(j < sms), 'sms', predicted ? 0.2 : undefined)
  for (let j = 0; j < 3000; j++)
    addOutcome(c, 0.15, Number(j < email), 'email', predicted ? 0.12 : undefined)
  return c
}
const history = [cohort(0), cohort(1), cohort(2)]
const latest = cohort(3, 320)
const rows = [...history, latest]
const score = (id: string, payRate: number, netCents: number): Score => ({
  id,
  payRate,
  netCents,
  draw: netCents / 10000,
  mean: netCents / 10000,
})
const scores = [score('email', 0.12, 600), score('sms', 0.2, 400)]
const dynamic = {
  autoCorrect: true,
  adaptiveCorrectionLimit: true,
  maxCorrectionLossBps: 2000,
  referenceBps: 1600,
  maxDropBps: 100,
}
const fast = correctionFromDays(rows, latest.ready, true)!.adjustment!
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b)

test('a joint day and channel surprise is visible only at maturity, with a one-day calibration on that route', () => {
  const old = correctionFromDays(rows, latest.ready)!.adjustment!
  assert.equal(old.shock, undefined)
  assert.equal(correctionFromDays(rows, latest.ready - 1, true)?.adjustment, undefined)
  assert.equal(fast.shock?.action, 'sms')
  near(fast.shock!.gap, 0.014)
  near(fast.shock!.overstatement, 0.04)
  near(fast.discounts.sms, (80 - 0.8 * Math.sqrt(320)) / 2100)
  assert.ok(fast.discounts.sms > old.discounts.sms)
  near(fast.extra, old.extra)
  assert.deepEqual(correctionFromDays(rows, latest.ready, true)?.adjustment, fast)
  const recovered = cohort(4)
  assert.equal(
    correctionFromDays([...rows, recovered], recovered.ready, true)?.adjustment?.shock,
    undefined,
  )
  assert.equal(correctionFromDays(rows, latest.ready + 3 * day, true), undefined)
  assert.equal(correctionFromDays([...history, cohort(3)], latest.ready, true)?.adjustment, undefined)
})

test('cold starts, ordinary noise, unsupported routes, persistent bias and incomplete results do not accelerate', () => {
  const incomplete = cohort(3, 320)
  for (let i = 0; i < 110; i++) addOutcome(incomplete, 0.15, undefined, 'sms')
  const tiny = newCohort(3 * day)
  for (let i = 0; i < 499; i++) addOutcome(tiny, 0.15, 0, 'sms', 0.2)
  for (const days of [
    [latest],
    [...history, cohort(3, 320, 460)],
    [...history, cohort(3, 320, 360, 2000, false)],
    [...history, cohort(3, 360, 320)],
    [...history, cohort(3, 0, 315, 199)],
    [...history, cohort(3, 0, 315, 250)],
    [...history, tiny],
    [...history, incomplete],
    [cohort(0, 320), cohort(1, 320), cohort(2, 320), latest],
    [cohort(-2), latest],
  ])
    assert.deepEqual(
      correctionFromDays(days, latest.ready, true),
      correctionFromDays(days, latest.ready),
    )
})

test('rapid response respects the configured ceiling, probes, nonpositive profit and route eligibility', () => {
  for (const cap of [0, 125, 850, 2000, 2500]) {
    const guard = { ...dynamic, maxCorrectionLossBps: cap }
    const { payPlan: p } = optimizeMix(scores, 'email', guard, 0.5, 0.02, fast)
    const l = p.lossLimit!
    assert.equal(l.maxLossBps, cap)
    assert.equal(l.adaptive!.shock?.action, cap ? 'sms' : undefined)
    assert.ok(l.planNetCents + 1e-8 >= l.minimumNetCents)
    near(p.floorRate, 0.15)
    near(p.probeRate, 0.02)
    near(l.minimumNetCents, l.baselineNetCents * (1 - cap / 10000))
  }
  const unrelated = optimizeMix(
    [scores[0], score('push', 0.2, 400)],
    'email',
    dynamic,
    0.5,
    0,
    fast,
  ).payPlan
  assert.equal(unrelated.lossLimit?.adaptive?.shock, undefined)
  assert.ok(unrelated.lossLimit!.maxLossBps < 2000)
  const unexposed = optimizeMix([...scores, score('push', 0.22, 700)], 'push', dynamic, 0.5, 0, fast)
  assert.equal(unexposed.payPlan.lossLimit?.adaptive?.shock, undefined)
  const losing = optimizeMix(
    [score('email', 0.12, -1), score('sms', 0.2, -20)],
    'email',
    dynamic,
    0.5,
    0,
    fast,
  )
  assert.equal(losing.payPlan.lossLimit!.maxLossBps, 0)
  assert.equal(losing.payPlan.lossLimit!.adaptive!.shock, undefined)
  const noGain = optimizeMix([scores[1]], 'sms', dynamic, 0.5, 0, fast)
  assert.equal(noGain.payPlan.lossLimit!.maxLossBps, 0)
  assert.equal(noGain.payPlan.lossLimit!.adaptive!.shock, undefined)
})

test('the ceiling opens even when the original reserve absorbs most of the shock', () => {
  const withReserve = [scores[0], { ...scores[1], paySE: 0.01 }]
  const adjustment = { ...fast, discounts: { sms: 0.015 } }
  const prior = optimizeMix(withReserve, 'email', dynamic, 0.5, 0, {
    ...adjustment,
    shock: undefined,
  }).payPlan
  const now = optimizeMix(withReserve, 'email', dynamic, 0.5, 0, adjustment).payPlan
  assert.ok(prior.lossLimit!.maxLossBps < 2000)
  assert.equal(now.lossLimit!.maxLossBps, 2000)
  assert.ok(now.planRate >= prior.planRate - 1e-9)
  assert.equal(now.floorRate, prior.floorRate)
})
