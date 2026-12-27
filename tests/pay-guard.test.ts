import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, schema, type PayGuard, type Policy, type Score } from '../lib/domain'
import { choose, fitModel, random, reserveProbes, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { paySummary, optimizeMix } from '../lib/pay-guard'
import { localPlan } from '../lib/agent/local'
import { verifyPlan } from '../lib/agent/rules'
import { state } from '../lib/workspace'
import { metrics } from '../lib/metrics'
import { webhook, computeBatch, bindBatch } from '../lib/service'
import { digest } from '../lib/store'
import { monitorUsage } from '../lib/monitoring'
import { policy, setup, payment } from './payment-fixture'

const guard: PayGuard = { maxDropBps: 100 }
function strategy(g: PayGuard | undefined, algorithm: 'thompson' | 'contextual' = 'thompson'): Policy {
  return {
    ...policy(algorithm),
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 10 }],
      ...(g && { payGuard: g }),
    },
  }
}
const score = (id: string, payRate: number, draw: number, paySE?: number): Score => ({
  id,
  payRate,
  draw,
  mean: draw,
  paySE,
})
const scores = [score('profit', 0.12, 6), score('payers', 0.16, 4)]
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, x + ' ≠ ' + y)

test('guard requires net scoring, accepts zero and only integer basis points, keeps compatible observations', () => {
  const p = strategy(guard),
    before = strategy(undefined)
  assert.ok(schema.safeParse(p).success)
  assert.ok(schema.safeParse(strategy({ maxDropBps: 0 })).success)
  for (const bad of [
    { maxDropBps: -1 },
    { maxDropBps: 0.5 },
    { maxDropBps: 10001 },
    { ...guard, referenceBps: 50 },
    { ...guard, referenceBps: 10001 },
    { ...guard, bogus: 1 },
  ])
    assert.ok(!schema.safeParse(strategy(bad)).success)
  assert.ok(!schema.safeParse({ ...p, revenue: { capCents: 100, payGuard: guard } }).success)
  assert.ok(!schema.safeParse({ ...p, algorithm: 'random' }).success)
  assert.ok(compatible(p, before))
  assert.ok(matchesTask({ ...p, id: 'new_policy' }, before))
  assert.ok(!compatible(p, policy()))
})

test('one-point tolerance splits two channels 75:25 and the randomization is reproducible', () => {
  const f = (u: number) => optimizeMix(scores, 'profit', guard, u)
  const plan = f(0.1).payPlan
  near(plan.floorRate, 0.15)
  near(plan.planRate, 0.15)
  near(plan.mix[0].share, 0.75)
  assert.equal(f(0.249).action, 'profit')
  assert.equal(f(0.251).action, 'payers')
  assert.equal(optimizeMix(scores, 'profit', { maxDropBps: 0 }, 0.1).action, 'payers')
  assert.equal(optimizeMix(scores, 'profit', { maxDropBps: 400 }, 0.7).action, 'profit')
  const fixed = optimizeMix(scores, 'profit', { ...guard, referenceBps: 1450 }, 0.3)
  near(fixed.payPlan.floorRate, 0.135)
  near(fixed.payPlan.planRate, 0.135)
  const impossible = optimizeMix(scores, 'profit', { ...guard, referenceBps: 2000 }, 0)
  assert.ok(impossible.payPlan.infeasible)
  assert.equal(impossible.action, 'payers')
  near(impossible.payPlan.planRate, 0.16)
})

test('enumerates all pairs, including a superior intermediate route and signed net scores', () => {
  const candidates = [score('a', 0.2, -40), score('b', 0.19, -10), score('c', 0.12, -1)]
  const r = optimizeMix(candidates, 'c', { maxDropBps: 200 }, 0.7)
  assert.deepEqual(
    r.payPlan.mix.map((v) => v.id),
    ['b', 'c'],
  )
  near(r.payPlan.mix[1].share, 1 / 7)
  const pure = optimizeMix([...candidates, score('d', 0.18, -2)], 'c', { maxDropBps: 200 }, 0.8)
  near(pure.payPlan.mix[0].share, 1)
  assert.equal(pure.action, 'd')
  const equal = optimizeMix([score('x', 0.2, -1), score('y', 0.2, -1)], 'y', { maxDropBps: 0 }, 0.1)
  assert.equal(equal.action, 'y')
})

test('optimizer agrees with an independent dense grid on random three-arm cases', () => {
  const rng = random(112)
  for (let i = 0; i < 60; i++) {
    const rows = ['a', 'b', 'c']
      .map((id) => score(id, rng(), rng() * 2 - 1))
      .sort((a, b) => b.draw - a.draw)
    const { payPlan: p } = optimizeMix(rows, rows[0].id, { maxDropBps: Math.floor(2500 * rng()) }, rng())
    near(
      p.mix.reduce((n, x) => n + x.share, 0),
      1,
    )
    const value = p.mix.reduce((n, x) => n + x.share * rows.find((r) => r.id === x.id)!.draw, 0)
    assert.ok(p.planRate + 1e-10 >= p.floorRate)
    for (let x = 0; x <= 100; x++)
      for (let y = 0; y <= 100 - x; y++) {
        const z = 100 - x - y
        if (rows[0].payRate! * x + rows[1].payRate! * y + rows[2].payRate! * z < 100 * p.floorRate)
          continue
        assert.ok(value * 100 + 1e-9 >= rows[0].draw * x + rows[1].draw * y + rows[2].draw * z)
      }
  }
})

test('safety margin and probe reserve are bounded; infeasible explores are reported', () => {
  const safety = optimizeMix([scores[0], score('payers', 0.16, 4, 0.002)], 'profit', guard, 0.9, 0.08)
  near(safety.payPlan.planRate, 0.152)
  near(safety.payPlan.reserve, 0.002)
  const tight = optimizeMix(scores, 'profit', { maxDropBps: 0 }, 0.9, 0.08)
  assert.ok(tight.payPlan.infeasible)
  near(tight.payPlan.planRate, 0.16 * 0.92 + 0.14 * 0.08)
  assert.deepEqual(tight.payPlan.mix, [{ id: 'payers', share: 1 }])
})

function fitted(p: Policy) {
  const rows: Observation[] = []
  for (const [id, rate, value] of [
    ['email', 0.2, 0.1],
    ['webhook', 0.1, 0.95],
    ['in_app', 0.06, 0.12],
    ['no_action', 0.03, 0.1],
  ] as const)
    for (const y of [0, value])
      rows.push({
        action: id,
        fold: false,
        features: example(p),
        value: y,
        weight: (y ? rate : 1 - rate) * 100000,
      })
  return { id: 'fit', ...fitModel(p, rows) }
}
test('both learners preserve net draws, paid probability, hard exclusions, cold start and seeded replay', () => {
  for (const algorithm of ['thompson', 'contextual'] as const) {
    const p = strategy(guard, algorithm),
      old = strategy(undefined, algorithm),
      x = example(p)
    const model = fitted(p)
    const a = choose(old, x, model, 77),
      b = choose(p, x, model, 77)
    assert.equal(a.action, 'webhook')
    assert.equal(a.payPlan, undefined)
    assert.equal(b.payPlan?.netAction, a.action)
    assert.deepEqual(
      b.scores.map((s) => s.draw),
      a.scores.map((s) => s.draw),
    )
    assert.equal(b.payPlan?.mix[0].id, 'email')
    assert.deepEqual(choose(p, x, model, 77), b)
    const adjusted = reserveProbes(p, b, 0.02)
    assert.ok(adjusted.payPlan!.mix[0].share > b.payPlan!.mix[0].share)
    const untrained = choose(p, x, { id: 'cold', params: {} }, 77)
    assert.equal(untrained.payPlan, undefined)
    assert.equal(untrained.action, choose(old, x, { id: 'cold', params: {} }, 77).action)
    const denied = choose(p, { ...x, email_allowed: false }, model, 77)
    assert.ok(denied.excluded.email)
    assert.ok(!denied.payPlan?.mix.some((v) => v.id === 'email'))
    assert.ok(denied.payPlan!.referenceRate < 0.12)
    const failed = choose(p, x, { ...model, reliability: { email: 0.2 } }, 77)
    assert.ok(failed.payPlan!.referenceRate < 0.12)
    const blocked = choose(
      p,
      { ...x, email_allowed: false, webhook_allowed: false, in_app_allowed: false },
      model,
      77,
    )
    assert.ok(blocked.blocked && !blocked.payPlan)
    const partial = { ...model, params: { ...model.params } }
    delete partial.params.webhook
    const delayed = {
      ...p,
      actions: p.actions.map((a) => (a.id === 'webhook' ? { ...a, attributionHours: 72 } : a)),
    }
    const trials = Array.from({ length: 100 }, (_, i) => choose(delayed, x, partial, i))
    assert.ok(trials.every((e) => e.windowBalance))
    assert.ok(trials.some((e) => e.action === 'webhook' && !e.payPlan))
    assert.ok(trials.some((e) => e.payPlan?.partial))
    assert.ok(trials.every((e) => !e.payPlan?.mix.some((m) => m.id === 'webhook')))
    const limited = choose(
      {
        ...p,
        rules: {
          frequency: null,
          audience: [],
          budgets: [{ action: 'email', dailyCents: 2, unitCents: 2 }],
        },
      },
      x,
      model,
      77,
      { contacts: 0, spent: { email: 2 } },
    )
    assert.ok(limited.excluded.email)
    assert.ok(!limited.payPlan?.mix.some((v) => v.id === 'email'))
  }
})

test('same-price round inherits observations, Hermes retry keeps plan, independent probe stops at quota', async (t) => {
  const { s, launch, time, decide, feedback } = setup(t)
  const first = launch(strategy(undefined))
  const events = []
  for (const { id } of first.config.actions)
    for (let i = 0; i < 12; i++) {
      const player = id + i
      decide(first, player, id)
      if (i < (id === 'email' ? 6 : 2))
        events.push(payment(player, player, id === 'webhook' ? 9000 : 1000))
    }
  time(8)
  feedback(first, 'prior', events)
  const p = strategy(guard)
  p.run = 'R02'
  p.monitor = { candidates: p.actions.map((a) => a.id), pair: ['email', 'webhook'], dailyLimit: 1 }
  const b = launch(p)
  assert.equal(s.model(b.id).n, 48)
  const names = ['ordinary', 'probe', 'after'].map((prefix) => {
    for (let i = 0; i < 10000; i++) {
      const name = prefix + i
      const r = parseInt(digest(['monitor-v1', b.id, name]).slice(0, 8), 16) / 2 ** 32
      if (r < 0.02 === (prefix !== 'ordinary')) return name
    }
    throw Error('missing sample')
  })
  const payload = names.map((player_key) => ({
    params: { run_id: p.run },
    custom_params: { ...example(p), player_key },
  }))
  const response = { return_code: 0, return_message: '', data: { fail_list: [] } }
  assert.deepEqual(await webhook(s, b.id, payload), response)
  const rows = s.all('decision', b.id)
  assert.equal(rows.length, 3)
  assert.equal(rows[0].eval.payPlan?.probeRate, 0.02)
  assert.equal(rows[1].eval.probe?.action, rows[1].eval.action)
  assert.equal(rows[1].eval.probe?.conditional, 0.25)
  assert.equal(rows[2].eval.payPlan?.probeRate, 0)
  assert.equal(monitorUsage(s, p, s.now()).count, 1)
  for (const row of rows) assert.equal(row.route, p.run + '|' + row.eval.action)
  assert.deepEqual(await webhook(s, b.id, payload), response)
  assert.deepEqual(s.all('decision', b.id), rows)
  assert.equal(metrics(state(s, b.id)).payGuard?.pending, 3)
  time(16)
  feedback(b, 'new', [payment(names[0], 'more', 3500, 9)])
  const m = metrics(state(s, b.id))
  assert.equal(m.payGuard?.planned, 3)
  assert.equal(m.payGuard?.eligible, 3)
  assert.equal(m.payGuard?.actual, 1 / 3)
  assert.equal(m.payGuard?.probes, 1)
  assert.equal(m.revenue?.totalCents, 3500)
  assert.equal(s.model(b.id).n, 51)
})

test('fixed benchmark includes cold outcomes and failed delivery; pending and ineligible assignments are excluded', (t) => {
  const { launch, s, time, decide, send, feedback } = setup(t)
  const p = strategy({ ...guard, referenceBps: 1500 })
  p.actions.find((a) => a.id === 'email')!.attributionFrom = 'delivered'
  const b = launch(p)
  for (const id of ['fail', 'ok', 'pending']) decide(b, id)
  time(1)
  send(b, 'fail', 0, 'failed')
  send(b, 'ok', 0)
  time(8)
  feedback(b, 'f', [payment('ok', 'ok', 200)])
  const m = metrics(state(s, b.id)),
    g = m.payGuard!
  assert.equal(m.mean, 1)
  assert.equal(g.eligible, 2)
  assert.equal(g.actual, 0.5)
  near(g.floor!, 0.14)
  assert.equal(g.pending, 1)
  assert.equal(g.cold, 3)
  assert.equal(paySummary(guard, m.rows).actual, null)
})

test('batch preview uses the same guard and only activation contributes to metrics', async (t) => {
  const { launch, s } = setup(t)
  const p = strategy(guard)
  p.mode = 'batch'
  const b = launch(p)
  const m = s.model(b.id)
  s.put('model', m.id, { ...m, ...fitted(p), id: m.id }, b.id)
  const row = { ...example(p), player_key: 'batchuser' }
  const batch = await computeBatch(s, b, [row], 'batch', false)
  assert.ok(batch.rows[0].eval?.payPlan)
  assert.equal(metrics(state(s, b.id)).payGuard?.eligible, 0)
  bindBatch(s, b, batch.id, b.version)
  const receipt = await webhook(s, b.id, [{ params: { run_id: p.run }, custom_params: row }])
  assert.deepEqual(receipt.data.fail_list, [])
  assert.deepEqual(s.all('decision', b.id)[0].eval.payPlan, batch.rows[0].eval?.payPlan)
})

test('Agent handles percentage points, fixed reference, follow-ups and explicit removal', () => {
  const text =
    '组合指标优化净收益，付费率最多下降1.25个百分点，基准付费率16%，短信每条5分，邮件渠道费2分'
  const a = localPlan(text)
  assert.ok('plan' in a)
  assert.deepEqual(a.config.revenue?.payGuard, { maxDropBps: 125, referenceBps: 1600 })
  assert.equal(verifyPlan(a.plan, text), undefined)
  assert.ok(verifyPlan(a.plan, text.replace('1.25', '1.26')))
  const b = localPlan('降幅改为0.5个百分点', a.plan)
  assert.ok('plan' in b)
  assert.deepEqual(b.config.revenue?.payGuard, { maxDropBps: 50, referenceBps: 1600 })
  assert.deepEqual(b.config.revenue?.costs, a.config.revenue?.costs)
  const c = localPlan('关闭付费率约束', b.plan)
  assert.ok('plan' in c && c.config.revenue?.costs && !c.config.revenue.payGuard)
  const d = localPlan('付费率不低于12.5%', a.plan)
  assert.ok('plan' in d)
  assert.deepEqual(d.config.revenue?.payGuard, { maxDropBps: 0, referenceBps: 1250 })
  assert.ok('question' in localPlan('付费率最多下降2%', a.plan))
  assert.ok('question' in localPlan('付费率最多下降-1个百分点', a.plan))
  assert.ok('question' in localPlan('付费率下限12', a.plan))
  const dynamic = localPlan('改成动态基准', a.plan)
  assert.ok('plan' in dynamic)
  assert.deepEqual(dynamic.config.revenue?.payGuard, { maxDropBps: 125 })
})
