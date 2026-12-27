import assert from 'node:assert/strict'
import { test } from 'node:test'
import { payGuardSchema, type Score, type PayAdjustment, day } from '../lib/domain'
import { optimizeMix } from '../lib/pay-guard'
import { addOutcome, correctionFromDays, newCohort } from '../lib/pay-correction'
import { random } from '../lib/engine'

const fixed = { autoCorrect: true, referenceBps: 1600, maxDropBps: 100, maxCorrectionLossBps: 2000 }
const dynamic = { ...fixed, adaptiveCorrectionLimit: true }
const arm = (id: string, payRate: number, netCents: number, paySE = 0): Score => ({
  id,
  payRate,
  netCents,
  mean: netCents / 10000,
  draw: netCents / 10000,
  paySE,
})
const pair = [arm('email', 0.1, 300), arm('sms', 0.2, 100)]
const signal = (extra: number, discounts: Record<string, number> = {}): PayAdjustment => ({
  mode: extra > 0 ? 'tighten' : 'release',
  extra,
  discounts,
})
const plan = (a?: PayAdjustment, scores = pair, probe = 0, guard = dynamic) =>
  optimizeMix(scores, 'email', guard, 0.4, probe, a).payPlan
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b)

test('adaptive caps require explicit correction and a hard ceiling; legacy decisions are unchanged', () => {
  assert.ok(payGuardSchema.safeParse(dynamic).success)
  for (const change of [
    { autoCorrect: false },
    { maxCorrectionLossBps: undefined },
    { adaptiveCorrectionLimit: 'true' },
    { maxCorrectionLossBps: 5.5 },
  ])
    assert.equal(payGuardSchema.safeParse({ ...dynamic, ...change }).success, false)
  assert.deepEqual(plan(), optimizeMix(pair, 'email', fixed, 0.4).payPlan)
  assert.deepEqual(plan(signal(0)), plan())
  assert.deepEqual(plan(signal(0, { hidden: 0.05 })), plan())
  const legacy = optimizeMix(pair, 'email', fixed, 0.4, 0, signal(0.02))
  assert.deepEqual(
    legacy.payPlan,
    plan(signal(0.02), pair, 0, { ...dynamic, adaptiveCorrectionLimit: false }),
  )
  assert.equal(legacy.payPlan.lossLimit?.maxLossBps, 2000)
  assert.equal(legacy.payPlan.lossLimit?.adaptive, undefined)
})

test('a larger miss and supported channel error raise the cap; an unsupported arm cannot raise it', () => {
  const mild = plan(signal(0.004)).lossLimit!
  const large = plan(signal(0.02, { hidden: 0.08 })).lossLimit!
  assert.equal(mild.maxLossBps, 140)
  assert.equal(large.maxLossBps, 300)
  assert.equal(large.adaptive!.channelDrop, 0)
  near(large.adaptive!.signalRate, 0.01)
  near(large.adaptive!.headroom, 0.05)
  const error = plan(signal(0.02, { sms: 0.003 })).lossLimit!
  near(error.adaptive!.channelDrop, 0.0015)
  assert.ok(error.maxLossBps > large.maxLossBps && error.maxLossBps < 2000)
  assert.equal(plan(signal(0.02, { sms: 0.02 })).lossLimit!.maxLossBps, 2000)
  assert.equal(plan(signal(0, { sms: 0.02 })).lossLimit!.maxLossBps, 2000)
  const withReserve = [pair[0], arm('sms', 0.2, 100, 0.01)]
  const reserved = plan(signal(0.02, { sms: 0.01 }), withReserve, 0.02)
  assert.ok(reserved.lossLimit!.maxLossBps > 300)
  // The 2% probes already put 1% on each arm. With 60% SMS in
  // total, only the other 39% on email is available for switching.
  near(reserved.lossLimit!.adaptive!.headroom, 0.39 * (0.19 - 0.1))
})

test('an affordable original floor gets priority over economizing on the buffer', () => {
  // Even a 0.05 pp gap takes 12.5% net loss to close on these nearly tied arms.
  const scores = [arm('email', 0.148, 300), arm('sms', 0.152, 100)]
  const adjustment = signal(0.001, { email: 0.0005, sms: 0.0005 })
  const p = plan(adjustment, scores)
  assert.ok(p.lossLimit!.maxLossBps >= 1250 && p.lossLimit!.maxLossBps <= 1251)
  assert.equal(p.infeasible, false)
  assert.equal(p.lossLimit!.status, 'reduced')
  const tight = plan(adjustment, scores, 0, { ...dynamic, maxCorrectionLossBps: 500 })
  assert.equal(tight.lossLimit!.maxLossBps, 500)
  assert.ok(tight.infeasible)
  near(tight.floorRate, 0.15)
})

test('no headroom, explicit zero and nonpositive baselines prohibit additional losses', () => {
  const a = signal(0.02, { sms: 0.02 })
  const cases = [
    plan(a, [arm('email', 0.2, 100), arm('sms', 0.2, 0)]),
    plan(a, pair, 0.02, { ...dynamic, maxCorrectionLossBps: 0 }),
    plan(a, [arm('email', 0.1, 0), arm('sms', 0.2, -100)]),
  ]
  for (const p of cases) {
    const limit = p.lossLimit!
    assert.equal(limit.maxLossBps, 0)
    assert.ok(limit.planNetCents >= limit.baselineNetCents - 1e-9)
  }
  near(cases[0].lossLimit!.adaptive!.headroom, 0)
})

test('closed-day feedback opens the ceiling after a shock and withdraws it after recovery', () => {
  const days: ReturnType<typeof newCohort>[] = []
  function feedback(payers: number) {
    const row = newCohort(days.length * day)
    for (let i = 0; i < 2000; i++) addOutcome(row, 0.15, Number(i < payers), 'sms', 0.2)
    days.push(row)
    return correctionFromDays(days, row.ready)
  }
  assert.equal(feedback(400)?.status, 'stable')
  const drop = feedback(210)
  assert.equal(correctionFromDays(days, days[1].ready - 1)?.status, 'stable')
  assert.equal(plan(drop?.adjustment).lossLimit?.maxLossBps, 2000)
  assert.equal(plan(feedback(400)?.adjustment).correction?.mode, 'release')
  for (let i = 0; i < 7; i++) feedback(400)
  assert.equal(plan(feedback(400)?.adjustment).lossLimit, undefined)
})

test('varied channels and probes preserve every hard cap and every feasible original floor', () => {
  const rng = random(205)
  for (let i = 0; i < 250; i++) {
    const scores = ['email', 'sms', 'push'].map((id) => ({
      ...arm(id, 0.06 + 0.18 * rng(), 400 * rng() - 100, rng() * 0.015),
      draw: rng(),
    }))
    const a = signal(0.02 * rng(), { email: 0.02 * rng(), sms: 0.02 * rng() })
    const probe = [0, 0.02, 0.08][i % 3]
    const guard = { ...dynamic, maxCorrectionLossBps: Math.floor(rng() * 10001) }
    const p = plan(a, scores, probe, guard)
    const c = p.lossLimit!
    assert.ok(
      Number.isInteger(c.maxLossBps) && c.maxLossBps >= 0 && c.maxLossBps <= guard.maxCorrectionLossBps,
    )
    assert.ok(c.planNetCents + 1e-8 >= c.minimumNetCents)
    const old = plan(a, scores, probe, { ...guard, adaptiveCorrectionLimit: false })
    if (!old.infeasible) assert.equal(p.infeasible, false)
    if (c.maxLossBps === guard.maxCorrectionLossBps) assert.deepEqual(p.mix, old.mix)
  }
})
