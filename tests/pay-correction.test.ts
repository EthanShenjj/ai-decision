import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, hour, example, schema, type Policy, type PayGuard, type Score } from '../lib/domain'
import {
  addOutcome,
  assignmentFloor,
  correctionFromDays,
  newCohort,
  paymentOutcome,
  rebuildCorrection,
} from '../lib/pay-correction'
import { optimizeMix, paySummary } from '../lib/pay-guard'
import { choose, reserveProbes } from '../lib/engine'
import { localPlan } from '../lib/agent/local'
import { verifyPlan } from '../lib/agent/rules'
import { settle } from '../lib/feedback'
import { refreshLearning } from '../lib/learning'
import { webhook, computeBatch, bindBatch } from '../lib/service'
import { payment, policy, setup, start } from './payment-fixture'

const fixed = { referenceBps: 1600, maxDropBps: 100, autoCorrect: true }
const midnight = start - 8 * hour
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, x + ' != ' + y)
function strategy(payGuard: PayGuard = fixed): Policy {
  return {
    ...policy(),
    revenue: { capCents: 10000, costs: [{ action: 'email', channelCents: 10 }], payGuard },
  }
}
function cohort(index: number, paid: number, n = 5000, predicted = 0.15) {
  const c = newCohort(midnight + index * day)
  for (let i = 0; i < n; i++) addOutcome(c, 0.15, Number(i < paid), 'email', predicted)
  return c
}
test('only closed UTC+8 decision days inform the guard, with coverage, sample and freshness gates', () => {
  const bad = cohort(0, 100)
  assert.equal(correctionFromDays([bad], midnight + day - 1), undefined)
  const now = midnight + day
  assert.equal(correctionFromDays([cohort(0, 0, 499)], now)?.status, 'insufficient')
  assert.equal(correctionFromDays([cohort(0, 75, 500)], now)?.status, 'stable')
  assert.equal(correctionFromDays([bad, cohort(1, 0)], now)?.n, 5000)
  assert.equal(correctionFromDays([bad], now + 3 * day), undefined)
  const partial = cohort(1, 0, 980)
  for (let i = 0; i < 20; i++) addOutcome(partial, 0.15, undefined, 'email')
  const reliable = correctionFromDays([bad, partial], now + day)!
  assert.equal(reliable.status, 'tighten')
  assert.equal(reliable.n, 5980)
  addOutcome(partial, 0.15, undefined, 'email')
  const missing = correctionFromDays([bad, partial], now + day)!
  assert.equal(missing.status, 'incomplete')
  assert.equal(missing.n, 5000)
  assert.equal(missing.adjustment, undefined)
})

test('single noisy day is tolerated, persistent misses trigger, and severe pressure is bounded and released', () => {
  const rows = [cohort(0, 720)]
  const read = () => correctionFromDays(rows, rows.at(-1)!.ready)!
  assert.equal(read().status, 'stable')
  rows.push(cohort(1, 720))
  assert.equal(read().status, 'tighten')
  rows.push(cohort(2, 0, 5000, 0.7))
  for (let i = 0; i < 100; i++) addOutcome(rows[2], 0.15, 0, 'sparse', 0.8)
  assert.equal(read().adjustment?.extra, 0.02)
  assert.deepEqual(read().adjustment?.discounts, { email: 0.08 })
  let last = 0.02
  for (let i = 3; i <= 5; i++) {
    rows.push(cohort(i, 1750))
    const next = read()
    assert.equal(next.status, 'release')
    assert.ok(next.adjustment!.extra < last)
    last = next.adjustment!.extra
  }
  rows.push(cohort(6, 1750))
  assert.equal(read().status, 'stable')
  assert.equal(read().adjustment, undefined)
  assert.equal(correctionFromDays([cohort(0, 0), cohort(10, 750)], midnight + 11 * day)?.n, 5000)
})

test('the safety margin can expire before a persistent channel bias, which releases without new misses', () => {
  const days = [cohort(0, 625)]
  for (let i = 1; i <= 4; i++) days.push(cohort(i, 900, 5000, 0.22))
  const state = correctionFromDays(days, days.at(-1)!.ready)!
  assert.equal(state.status, 'release')
  assert.equal(state.adjustment?.extra, 0)
  assert.ok(state.adjustment!.discounts.email > 0)
  for (let i = 5; i <= 7; i++) days.push(cohort(i, 900, 5000, 0.22))
  assert.equal(correctionFromDays(days, days.at(-1)!.ready)?.status, 'stable')
})

test('route calibration never moves a dynamic target, changes signed rewards or overwrites the original forecast', () => {
  const scores: Score[] = [
    { id: 'sms', mean: -0.1, draw: -0.1, payRate: 0.2 },
    { id: 'email', mean: 1, draw: 1, payRate: 0.12 },
  ]
  const g = { maxDropBps: 500, autoCorrect: true }
  const a = optimizeMix(scores, 'email', g, 0.5)
  const adj = { mode: 'tighten' as const, extra: 0.01, discounts: { sms: 0.03 } }
  const b = optimizeMix(scores, 'email', g, 0.5, 0, adj)
  near(a.payPlan.floorRate, 0.15)
  near(b.payPlan.floorRate, 0.15)
  near(b.payPlan.planRate, 0.16)
  near(b.payPlan.mix[0].share, 0.8)
  assert.equal(a.action, 'email')
  assert.equal(b.action, 'sms')
  assert.equal(scores[0].payRate, 0.2)
  assert.equal(scores[0].draw, -0.1)
  const off = optimizeMix(scores, 'email', { ...g, autoCorrect: false }, 0.5, 0, adj)
  assert.deepEqual(off, a)
  assert.deepEqual(
    optimizeMix(scores, 'email', g, 0.5, 0, { ...adj, extra: 0, discounts: { push: 0.02 } }),
    a,
  )
  assert.equal(
    optimizeMix(scores, 'email', { ...g, maxDropBps: 2000 }, 0.5, 0, adj).payPlan.correction,
    undefined,
  )
  const impossible = optimizeMix(scores, 'email', fixed, 0.1, 0.08, { ...adj, discounts: { sms: 0.08 } })
  assert.equal(impossible.payPlan.infeasible, true)
  near(impossible.payPlan.planRate, 0.12)
})

test('failed delivery counts as unpaid, disputed and assisted outcomes remain unknown, and all competing windows must close', (t) => {
  const { launch, decide, read } = setup(t)
  const p = strategy()
  p.actions.find((a) => a.id === 'webhook')!.attributionHours = 36
  const b = launch(p)
  decide(b, 'u')
  const d = read(b, 'u')
  assert.equal(d.write, 'accepted')
  assert.equal(assignmentFloor(d, { maxDropBps: 100 }), undefined)
  assert.equal(assignmentFloor({ ...d, write: 'pending' }, fixed), undefined)
  assert.equal(assignmentFloor({ ...d, eval: { ...d.eval, blocked: true } }, fixed), undefined)
  assert.equal(paymentOutcome(d), undefined)
  assert.equal(paymentOutcome({ ...d, delivery: 'failed' }), 0)
  assert.equal(paymentOutcome({ ...d, delivery: 'blocked' }), 0)
  const paid = {
    ...d,
    gaps: [],
    rewards: [{ at: start + 6 * hour, value: 0.2, amountCents: 2000, model: 'M0' }],
  }
  assert.equal(paymentOutcome(paid), 1)
  assert.equal(paymentOutcome({ ...paid, conflict: true }), undefined)
  assert.equal(paymentOutcome({ ...paid, attribution: { method: 'assisted', event: 'evt' } }), undefined)
  assert.equal(paymentOutcome({ ...paid, ambiguous: true }), undefined)
  assert.equal(
    paymentOutcome({ ...paid, revenue: { amountCents: 0, missing: true, eventIds: [] } }),
    undefined,
  )
  const check = (h: number, end = d.end) =>
    rebuildCorrection(p, [{ b, rows: [{ ...paid, end }] }], start + h * hour)
  assert.equal(check(35), undefined)
  assert.equal(check(36)?.paid, 1)
  assert.equal(check(36, start + 40 * hour), undefined)
  assert.equal(check(40, start + 40 * hour)?.paid, 1)
})

test('frozen floors are weighted by decisions, not by day, and calibration uses the selected arm only', () => {
  const low = newCohort(midnight),
    high = newCohort(midnight + day)
  for (let i = 0; i < 200; i++) addOutcome(low, 0.1, 0, 'sms', 0.22)
  for (let i = 0; i < 800; i++) addOutcome(high, 0.2, Number(i < 120), 'email', 0.14)
  const result = correctionFromDays([low, high], high.ready)!
  near(result.floor, 0.18)
  near(result.latestFloor!, 0.2)
  near(result.latestRate!, 0.15)
  assert.equal(result.paid, 120)
  assert.deepEqual(result.adjustment?.discounts, { sms: 0.08 })
})

test('model rebuild enables the fast signal only on dynamic guards and removes it on corrected feedback', (t) => {
  const { launch, decide, read, time, feedback } = setup(t)
  const guard = { ...fixed, maxCorrectionLossBps: 2000, adaptiveCorrectionLimit: true }
  const p = strategy(guard)
  const b = launch(p)
  decide(b, 'first')
  time(8)
  feedback(b, 'closed', [])
  const first = read(b, 'first')
  assert.equal(first.write, 'accepted')
  assert.deepEqual(first.gaps, [])
  const scores: Score[] = [{ id: 'email', payRate: 0.2, draw: 0.1, mean: 0.1, netCents: 100 }]
  const planned = optimizeMix(scores, 'email', guard, 0.25)
  function settled(index: number, payers: number) {
    const at = start + index * day
    return Array.from({ length: 1000 }, (_, i) => ({
      ...first,
      id: 'd' + index + '-' + i,
      player: 'player' + index + '-' + i,
      at,
      end: at + 6 * hour,
      eval: { ...first.eval, ...planned, scores },
      rewards: [{ at: at + 6 * hour, model: 'M001', value: Number(i < payers) }],
    }))
  }
  const initial = { b, rows: settled(0, 200) }
  const drop = { b, rows: settled(1, 100) }
  const now = start + 2 * day
  const history = [initial, drop]
  const old = rebuildCorrection(strategy({ ...guard, adaptiveCorrectionLimit: false }), history, now)
  const current = rebuildCorrection(p, history, now)
  assert.equal(old?.adjustment?.shock, undefined)
  assert.equal(current?.adjustment?.shock?.action, 'email')
  assert.ok(current!.adjustment!.discounts.email > old!.adjustment!.discounts.email)
  assert.equal(rebuildCorrection(p, [drop], now)?.adjustment?.shock, undefined)
  assert.equal(rebuildCorrection(p, [initial, { b, rows: settled(1, 200) }], now)?.adjustment, undefined)
})

test('a rebuild can spend only a settled surplus with cost evidence under the current dynamic cap', (t) => {
  const { launch, decide, read, time, feedback } = setup(t)
  const guard = { ...fixed, maxCorrectionLossBps: 2000, adaptiveCorrectionLimit: true }
  const p = strategy(guard)
  const b = launch(p)
  decide(b, 'first')
  time(8)
  feedback(b, 'closed', [])
  const first = read(b, 'first')
  function group(index: number, payers: number, payRate: number, priced: boolean) {
    const at = start + index * day
    const scores: Score[] = [
      { id: 'email', payRate, draw: 0.01, mean: 0.01, netCents: 100 },
      { id: 'webhook', payRate: 0.1, draw: 0.05, mean: 0.05, netCents: 500 },
    ]
    const action = optimizeMix(
      scores,
      'webhook',
      guard,
      0.99,
      0,
      priced ? { mode: 'tighten', extra: 0.02, discounts: { email: 0.01 } } : undefined,
    )
    assert.equal(action.action, 'email')
    return {
      b,
      rows: Array.from({ length: 1000 }, (_, i) => ({
        ...first,
        id: index + '-' + i,
        player: index + '-' + i,
        at,
        end: at + 6 * hour,
        eval: { ...first.eval, ...action, scores },
        rewards: [{ at: at + 6 * hour, model: 'M001', value: Number(i < payers) }],
      })),
    }
  }
  const history = [
    group(0, 200, 0.2, false),
    group(1, 100, 0.2, false),
    group(2, 180, 0.19, true),
    group(3, 180, 0.18, true),
  ]
  const now = start + 4 * day
  const signal = rebuildCorrection(p, history, now)?.adjustment?.costControl
  assert.ok(signal)
  near(signal.lossRate, 0.2)
  const other = strategy({ ...guard, maxCorrectionLossBps: 1000 })
  assert.equal(rebuildCorrection(other, history, now)?.adjustment?.costControl, undefined)
  const revised = [...history.slice(0, 3), group(3, 160, 0.18, true)]
  assert.equal(rebuildCorrection(p, revised, now)?.adjustment?.costControl, undefined)
  assert.deepEqual(rebuildCorrection(p, history, now)?.adjustment?.costControl, signal)
})

test('enabled feedback rebuilds once per revision, honors expiry, same-target inheritance, probes and unchanged Hermes retries', async (t) => {
  const { s, launch, time, feedback, read } = setup(t)
  const p = strategy()
  const b = launch(p)
  const success = { return_code: 0, return_message: '', data: { fail_list: [] } }
  const payload = (key: string) => ({
    params: { run_id: p.run },
    custom_params: { ...example(p), player_key: key },
  })
  for (let j = 0; j < 6; j++) {
    const batch = Array.from({ length: 100 }, (_, i) => payload('a' + (j * 100 + i)))
    assert.deepEqual(await webhook(s, b.id, batch), success)
  }
  time(8)
  feedback(
    b,
    'complete',
    Array.from({ length: 30 }, (_, i) => payment('a' + i, 'p' + i, 1000)),
  )
  assert.equal(s.model(b.id).n, 600)
  assert.equal(s.model(b.id).payCorrection, undefined)
  time(16)
  refreshLearning(s, b)
  const m = s.model(b.id)
  assert.equal(m.payCorrection?.status, 'tighten')
  assert.equal(m.payCorrection?.n, 600)
  assert.equal(m.payCorrection?.paid, 30)
  const before = s.all('model', b.id).length
  settle(s)
  assert.equal(s.all('model', b.id).length, before)
  assert.deepEqual(await webhook(s, b.id, [payload('next')]), success)
  const first = read(b, 'next')
  assert.equal(first.route, p.run + '|' + first.eval.action)
  const plan = first.eval.payPlan!
  near(plan.floorRate, 0.15)
  assert.equal(plan.correction?.extra, 0.02)
  assert.equal(paySummary(fixed, [first]).correcting, 1)
  const probed = reserveProbes(p, first.eval, 0.08)
  assert.equal(probed.payPlan?.probeRate, 0.08)
  assert.deepEqual(probed.payPlan?.correction, plan.correction)
  const expired = choose(p, example(p), m, 77, undefined, undefined, m.payCorrection!.expires)
  assert.ok(expired.payPlan && !expired.payPlan.correction)
  const old = choose(strategy({ ...fixed, autoCorrect: false }), example(p), m, 77)
  assert.deepEqual(old, expired)
  feedback(b, 'late', [payment('a45', 'extra', 3000)])
  assert.equal(s.model(b.id).payCorrection?.n, 599)
  assert.equal(s.model(b.id).payCorrection?.paid, 30)
  settle(s, read(b, 'a45').id)
  const revised = s.model(b.id)
  assert.equal(revised.payCorrection?.n, 600)
  assert.equal(revised.payCorrection?.paid, 31)
  assert.deepEqual(await webhook(s, b.id, [payload('next')]), success)
  assert.deepEqual(read(b, 'next').eval, first.eval)
  assert.equal(read(b, 'next').route, first.route)
  const inherited = launch({ ...p, run: 'R02' })
  assert.deepEqual(s.model(inherited.id).payCorrection, revised.payCorrection)
  const changed = launch({ ...strategy({ ...fixed, referenceBps: 1200 }), run: 'R03' })
  assert.equal(s.model(changed.id).n, 600)
  assert.equal(s.model(changed.id).payCorrection, undefined)
  const restored = launch({ ...p, run: 'R04' })
  assert.equal(s.model(restored.id).payCorrection, undefined)
})

test('batch preview and activation retain correction and exclude unactivated predictions', async (t) => {
  const { s, launch, time, feedback } = setup(t)
  const p = { ...strategy(), mode: 'batch' as const }
  const b = launch(p)
  const rows = Array.from({ length: 500 }, (_, i) => ({ ...example(p), player_key: 'b' + i }))
  const first = await computeBatch(s, b, rows, 'a', false)
  bindBatch(s, b, first.id, b.version)
  for (let i = 0; i < rows.length; i += 100) {
    const result = await webhook(
      s,
      b.id,
      rows.slice(i, i + 100).map((custom_params) => ({ custom_params, params: { run_id: p.run } })),
    )
    assert.deepEqual(result.data.fail_list, [])
  }
  time(24)
  feedback(b, 'none', [])
  assert.equal(s.model(b.id).payCorrection?.n, 500)
  const fresh = [{ ...example(p), player_key: 'batchuser' }]
  const next = launch({ ...p, run: 'R02' })
  const preview = await computeBatch(s, next, fresh, 'b', true)
  assert.ok(preview.rows[0].eval?.payPlan?.correction)
  const batch = await computeBatch(s, next, fresh, 'b', false)
  assert.ok(batch.rows[0].eval?.payPlan?.correction)
  assert.equal(s.all('decision', b.id).length, 500)
  assert.equal(s.all('decision', next.id).length, 0)
  bindBatch(s, next, batch.id, next.version)
  const activation = await webhook(s, next.id, [{ params: { run_id: 'R02' }, custom_params: fresh[0] }])
  assert.deepEqual(activation.data.fail_list, [])
  assert.deepEqual(s.all('decision', next.id)[0].eval.payPlan, batch.rows[0].eval?.payPlan)
})

test('opt-in is typed and the agent preserves the numeric target and pricing when toggled', () => {
  assert.equal(
    schema.safeParse(strategy({ ...fixed, autoCorrect: 'yes' as unknown as boolean })).success,
    false,
  )
  const text =
    '优化净收益，付费率最多下降1个百分点，基准付费率16%，短信每条5分，邮件渠道费2分，开启付费率自动纠偏'
  const a = localPlan(text)
  assert.ok('plan' in a)
  assert.deepEqual(a.config.revenue?.payGuard, fixed)
  assert.equal(verifyPlan(a.plan, text), undefined)
  assert.ok(verifyPlan(a.plan, text.replace('开启', '关闭')))
  const b = localPlan('降幅调整为0.5个百分点', a.plan)
  assert.ok('plan' in b)
  assert.deepEqual(b.config.revenue?.payGuard, { ...fixed, maxDropBps: 50 })
  const c = localPlan('关闭自动纠偏', b.plan)
  assert.ok('plan' in c)
  assert.deepEqual(c.config.revenue?.payGuard, { ...fixed, maxDropBps: 50, autoCorrect: false })
  assert.deepEqual(c.config.revenue?.costs, a.config.revenue?.costs)
})
