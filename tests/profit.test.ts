import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, schema, reward, type CostRule, type Policy } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { settle } from '../lib/feedback'
import { compatible } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { metrics } from '../lib/metrics'
import { state } from '../lib/workspace'
import { verifyPlan } from '../lib/agent/rules'
import { localPlan } from '../lib/agent/local'
import { costFor, pricing, financials } from '../lib/profit'
import { csv } from '../app/ui'
import { setup, policy, payment } from './payment-fixture'

test('export preserves signed numeric amounts and protects formula-like strings', () => {
  assert.equal(csv([[-15, '-15', '=10+5']]), `"-15","'-15","'=10+5"`)
})

const email: CostRule = {
  action: 'email',
  smsCents: 5,
  channelCents: 10,
  couponCents: 250,
  giftCents: 100,
}
function net(costs: CostRule[] = [email]): Policy {
  return { ...policy(), revenue: { capCents: 10000, costs } }
}

test('net is opt-in, prices validated, compatible only across matching tasks', () => {
  const p = net()
  for (const bad of [
    [email, email],
    [{ action: 'no_action' }],
    [{ action: 'what' }],
    [{ ...email, smsCents: -1 }],
    [{ ...email, giftCents: 0.1 }],
    [{ ...email, unknown: 1 }],
  ]) {
    assert.ok(!schema.safeParse(net(bad)).success)
  }
  assert.ok(!compatible(policy(), p))
  assert.ok(!compatible(net([]), policy()))
  assert.ok(!matchesTask({ ...policy(), id: 'other' }, p))
  const changed = net([{ ...email, channelCents: 11 }])
  assert.ok(!compatible(changed, p))
  assert.ok(!matchesTask({ ...changed, id: 'other' }, p))
  const q = { action: 'webhook', couponCents: 30 }
  assert.ok(compatible(net([q, email]), net([email, q])))
  const model = { id: 'old', params: {} }
  const before = choose(policy(), example(p), model, 7)
  const after = choose(net([]), example(p), model, 7)
  assert.equal(before.action, after.action)
  assert.deepEqual(
    before.scores.map((s) => s.draw),
    after.scores.map((s) => s.draw),
  )
  assert.equal(before.scores[0].netCents, undefined)
})

test('budget is a fallback, explicit zero overrides it, hard constraints remain', () => {
  const p = net([{ action: 'email', couponCents: 50 }])
  p.rules = {
    audience: [],
    frequency: null,
    budgets: [{ action: 'email', unitCents: 9, dailyCents: 18 }],
  }
  assert.equal(pricing(p, 'email').channelCents, 9)
  assert.equal(costFor(pricing(p, 'email'), 1, 1).totalCents, 59)
  p.revenue!.costs = [email]
  assert.equal(costFor(pricing(p, 'email'), 1, 0).totalCents, 15)
  p.revenue!.costs = [{ action: 'email', smsCents: 0 }]
  assert.equal(pricing(p, 'email').channelCents, 0)
  assert.ok(
    choose(p, example(p), { id: 'm', params: {} }, 10, { contacts: 0, spent: { email: 18 } }).excluded
      .email,
  )
})

test('both models subtract fixed expenses and contingent costs with exactly one execution probability', () => {
  for (const algorithm of ['contextual', 'thompson'] as const) {
    const p = { ...net(), algorithm }
    const x = example(p)
    const rows: Observation[] = [
      { action: 'email', value: 0.3, features: x, fold: false, weight: 20 },
      { action: 'email', value: 0, features: x, fold: false, weight: 80 },
    ]
    const m = { id: 'm', ...fitModel(p, rows), reliability: { email: 0.5 } }
    const score = (p: Policy) => choose(p, x, m, 41).scores.find((s) => s.id === 'email')!
    const gross = score(policy(algorithm)),
      s = score(p)
    assert.equal(s.expectedCents, gross.expectedCents)
    assert.equal(s.expectedCosts?.smsCents, 2.5)
    assert.equal(s.expectedCosts?.couponCents, s.payRate! * 250)
    assert.equal(s.netCents, s.expectedCents! - s.expectedCosts!.totalCents)
    assert.ok(Math.abs(s.draw - (gross.draw * (1 - 350 / 3000) - 7.5 / 10000)) < 1e-10)
    p.revenue!.costs = [{ ...email, billing: 'activation', giftOn: 'contact' }]
    assert.equal(score(p).expectedCosts?.giftCents, 100)
    assert.equal(score(p).expectedCosts?.smsCents, 5)
  }
})

test('signed negative draws let voluntary no_action win without changing conversion labels', () => {
  const p = net(
    policy()
      .actions.filter((a) => a.id !== 'no_action')
      .map((a) => ({ action: a.id, channelCents: 20000 })),
  )
  const result = choose(p, example(p), { id: 'm', params: {} }, 11)
  assert.equal(result.action, 'no_action')
  assert.equal(result.blocked, false)
  assert.equal(result.scores[0].expectedCosts?.totalCents, 0)
  assert.ok(result.scores.slice(1).every((s) => s.draw < 0 && s.netCents! < 0))
})

test('uncapped settlement, non-payers and cumulative orders charge each item once, retries and late corrections', (t) => {
  const { s, launch, time, feedback, decide, read } = setup(t)
  const p = net(),
    b = launch(p)
  const d = decide(b, 'payer')
  decide(b, 'free')
  const pending = metrics(state(s, b.id)).profit!
  assert.equal(pending.netCents, -30)
  assert.equal(pending.pending, 2)
  time(7)
  const orders = [payment('payer', 'a', 10000), payment('payer', 'b', 2000)]
  assert.equal(feedback(b, 'f', [...orders, orders[0]]).duplicate, 1)
  assert.equal(reward(read(b, 'payer')), 1)
  assert.equal(read(b, 'payer').rewards[0].netCents, 11635)
  assert.equal(read(b, 'free').rewards[0].netCents, -15)
  assert.equal(reward(read(b, 'free')), 0)
  const m = metrics(state(s, b.id))
  assert.deepEqual(m.profit?.costs, {
    smsCents: 10,
    channelCents: 20,
    couponCents: 250,
    giftCents: 100,
    totalCents: 380,
  })
  assert.equal(m.profit?.netCents, 11620)
  assert.equal(m.profit?.perAssignedCents, 5810)
  assert.equal(m.actions.find((a) => a.id === 'email')?.profit?.netCents, 11620)
  assert.equal(m.series[0].profit?.netCents, 11620)
  assert.equal(m.mean, 0.5)
  assert.equal(s.model(b.id).params.email.s, 1)
  feedback(b, 'f', [...orders, orders[0]])
  assert.equal(read(b, 'payer').rewards.length, 1)
  feedback(b, 'late', [{ ...payment('payer', 'c', 500), coupon_cost_cents: 0 }])
  assert.equal(metrics(state(s, b.id)).profit?.netCents, -30)
  assert.equal(settle(s, d.id), 1)
  assert.equal(settle(s), 0)
  assert.deepEqual(
    read(b, 'payer').rewards.map((r) => r.netCents),
    [11635, 12385],
  )
  assert.equal(metrics(state(s, b.id)).profit?.netCents, 12370)
})

test('positive payments own itemized actuals, including explicit zero, learned with shrinkage and decay', (t) => {
  const { s, launch, time, feedback, decide, read } = setup(t)
  const p = net(),
    b = launch(p)
  decide(b, 'p')
  decide(b, 'hold', 'no_action')
  time(8)
  const first = { ...payment('p', 'a', 500), coupon_cost_cents: '0', gift_cost_cents: 20 }
  const events = [
    first,
    first,
    { ...payment('p', 'b', 800), coupon_cost_cents: '', gift_cost_cents: 50 },
    { ...payment('p', 'c', 0), coupon_cost_cents: 99 },
    { ...payment('hold', 'd', 50), gift_cost_cents: 500 },
  ]
  assert.equal(feedback(b, 'actual', events).duplicate, 1)
  assert.equal(read(b, 'p').rewards[0].netCents, 1215)
  assert.equal(read(b, 'hold').rewards[0].netCents, 50)
  const model = s.model(b.id)
  assert.deepEqual(model.paidCosts?.email, { couponCents: 125, giftCents: 85 })
  assert.equal(model.paidCosts?.no_action, undefined)
  const next = launch({ ...p, run: 'R02' })
  assert.deepEqual(s.model(next.id).paidCosts, model.paidCosts)
  const r: Observation = {
    action: 'email',
    fold: false,
    features: {},
    value: 0.1,
    paidCosts: { couponCents: 10 },
    weight: 2,
  }
  const trained = fitModel(
    p,
    [r, { ...r, value: 0, weight: 999 }],
    [{ ...r, weight: 0.5, paidCosts: { couponCents: 0 } }],
  )
  assert.equal(trained.paidCosts?.email.couponCents, 270 / 3.5)
})

test('invalid subsidies cannot certify a payment or replace an accepted order', (t) => {
  const { launch, time, feedback, decide, read } = setup(t)
  const b = launch(net())
  decide(b, 'p')
  time(8)
  const bad = [-1, 1.2, 'bad', null, 1e10].map((v, i) => ({
    ...payment('p', 'a' + i, 500),
    coupon_cost_cents: v,
  }))
  assert.equal(feedback(b, 'bad', bad).errors.length, 5)
  assert.equal(reward(read(b, 'p')), undefined)
  const order = { ...payment('p', 'o', 100), gift_cost_cents: 0 }
  feedback(b, 'good', [order])
  assert.match(feedback(b, 'dup', [{ ...order, gift_cost_cents: 5 }]).errors[0], /EVENT_ID_CONFLICT/)
  assert.equal(read(b, 'p').rewards[0].netCents, -165)
})

test('failure and pending deliveries follow billing trigger and never train as non-payers', (t) => {
  const { s, launch, time, feedback, decide, send, read } = setup(t)
  const p = net([
    { ...email, giftOn: 'contact' },
    { ...email, action: 'in_app', billing: 'activation', giftOn: 'contact' },
  ])
  for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  const b = launch(p)
  decide(b, 'sent')
  decide(b, 'lost')
  decide(b, 'fail')
  decide(b, 'billed', 'in_app')
  assert.equal(metrics(state(s, b.id)).profit?.netCents, -115)
  time(2)
  send(b, 'sent', 1)
  send(b, 'lost', 1, 'failed')
  send(b, 'billed', 1, 'failed')
  time(8)
  feedback(b, 'settle', [])
  const m = metrics(state(s, b.id))
  assert.equal(m.profit?.netCents, -230)
  assert.equal(m.profit?.pending, 1)
  assert.equal(m.settled, 1)
  assert.equal(s.model(b.id).n, 1)
  assert.equal(financials(p, read(b, 'lost')).netCents, 0)
  assert.equal(financials(p, read(b, 'sent')).netCents, -115)
})

test('local planner distinguishes expense settings from daily budgets, edits and gross revenue', () => {
  const result = localPlan(
    '按净收益优化，全局分配，短信每条0.05元，邮件渠道费0.02元，邮件优惠券成本10元，Push礼包成本2元按触达',
  )
  assert.ok('plan' in result)
  assert.equal(result.config.event, 'purchase')
  assert.equal(
    verifyPlan(
      result.plan,
      '按净收益优化，短信每条0.05元，邮件渠道费0.02元，邮件优惠券成本10元，Push礼包成本2元按触达',
    ),
    undefined,
  )
  assert.ok(verifyPlan(result.plan, '按净收益优化，短信每条8分'))
  const priced = localPlan('按净收益优化，短信每天预算10元，每条5分，短信从送达起算，按发送计费')
  assert.ok('plan' in priced)
  assert.equal(pricing(priced.config, 'sms').billing, 'sent')
  assert.equal(priced.plan.rules?.budgets[0].unitCents, 5)
  assert.equal(costFor(pricing(priced.config, 'sms'), 1, 0).totalCents, 5)
  assert.equal(result.config.rules?.budgets.length, 0)
  assert.equal(pricing(result.config, 'sms').smsCents, 5)
  assert.equal(pricing(result.config, 'email').couponCents, 1000)
  assert.equal(pricing(result.config, 'email').channelCents, 2)
  assert.equal(pricing(result.config, 'push').giftOn, 'contact')
  assert.equal(pricing(result.config, 'push').giftCents, 200)
  const edit = localPlan('邮件优惠券成本改为5元', result.plan)
  assert.ok('plan' in edit)
  assert.equal(pricing(edit.config, 'email').couponCents, 500)
  assert.equal(pricing(edit.config, 'sms').smsCents, 5)
  const gross = localPlan('改回按收入优化', edit.plan)
  assert.ok('plan' in gross && gross.plan.revenue && !gross.plan.revenue.costs)
  assert.ok('question' in localPlan('按净收益优化，短信每条0.001元'))
})

test('send billing is independent of successful delivery, replayed receipts and late terminal failures', (t) => {
  const { s, launch, time, decide, send, read, feedback } = setup(t)
  const p = net([{ ...email, billing: 'sent' }])
  assert.ok(!schema.safeParse(p).success)
  p.actions.find((a) => a.id === 'email')!.attributionFrom = 'delivered'
  const b = launch(p)
  decide(b, 'late')
  decide(b, 'ok')
  decide(b, 'never')
  time(1)
  send(b, 'late', 1, 'sent')
  send(b, 'late', 1, 'sent')
  assert.equal(metrics(state(s, b.id)).profit?.netCents, -15)
  time(2)
  send(b, 'late', 2, 'failed')
  send(b, 'ok', 2)
  send(b, 'never', 2, 'failed')
  time(25)
  feedback(b, 'orders', [])
  const m = s.model(b.id)
  assert.equal(m.n, 1)
  assert.equal(m.sendRates?.email, 0.75)
  assert.equal(m.reliability?.email, 0.5)
  assert.equal(metrics(state(s, b.id)).profit?.netCents, -30)
  assert.equal(financials(p, read(b, 'late')).netCents, -15)
  const v = choose(p, example(p), m, 11).scores.find((c) => c.id === 'email')!
  assert.equal(v.billRate, 0.75)
  assert.equal(v.expectedCosts?.channelCents, 7.5)
})

test('overlapping windows charge both contacts and allocate the subsidy to the unique owner', (t) => {
  const { s, launch, time, decide, send, read, feedback } = setup(t)
  const p = net([email, { ...email, action: 'in_app' }])
  p.multiTouch = { lookbackHours: 48 }
  for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  const first = launch(p)
  decide(first, 'p')
  send(first, 'p', 0)
  time(1)
  const last = launch({ ...p, run: 'R02' })
  decide(last, 'p', 'in_app')
  send(last, 'p', 1)
  time(10)
  feedback(last, 'shared', [
    { ...payment('p', 'o', 1000, 2), coupon_cost_cents: 60, gift_cost_cents: 0 },
  ])
  assert.equal(read(first, 'p').attribution?.method, 'assisted')
  assert.equal(metrics(state(s, first.id)).profit?.netCents, -15)
  assert.equal(metrics(state(s, last.id)).profit?.netCents, 925)
})
