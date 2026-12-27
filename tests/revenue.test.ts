import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, hour, reward, schema, status, settledCents } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { settle } from '../lib/feedback'
import { compatible, trainable } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { summarizeTouches, touchReader } from '../lib/multitouch'
import { save } from '../lib/service'
import { Store } from '../lib/store'
import { localPlan } from '../lib/agent/local'
import { metrics } from '../lib/metrics'
import { state } from '../lib/workspace'
import login from '../examples/coffeebar-0682.json'

import { start, policy, setup, payment } from './payment-fixture'

test('sum integer payments per decision before clipping, keep true revenue and separate conversion metrics', (t) => {
  const { s, time, launch, decide, read, feedback } = setup(t)
  const b = launch()
  for (const player of ['regular', 'big', 'none', 'free']) decide(b, player)
  time(7)
  const events = [
    payment('regular', 'a', 1250, 0),
    payment('regular', 'a', '1250', 0),
    payment('regular', 'b', '750'),
    payment('regular', 'outside', 900, 6),
    payment('big', 'c', 8000),
    payment('big', 'd', 7000),
    payment('free', 'free', 0),
  ]
  const receipt = feedback(b, 'a', events)
  assert.deepEqual(receipt.errors, [])
  assert.equal(receipt.duplicate, 1)
  assert.equal(reward(read(b, 'regular')), 0.2)
  assert.equal(read(b, 'regular').eval.features.amount_cents, undefined)
  assert.deepEqual(read(b, 'regular').revenue?.eventIds, ['a', 'b'])
  assert.equal(reward(read(b, 'big')), 1)
  assert.equal(settledCents(read(b, 'big')), 15000)
  assert.equal(reward(read(b, 'free')), 0)
  assert.equal(reward(read(b, 'none')), 0)
  const m = metrics(state(s, b.id))
  assert.equal(m.mean, 0.5)
  assert.equal(m.success, 2)
  assert.deepEqual(m.revenue, {
    totalCents: 17000,
    perSettledCents: 4250,
    perPayerCents: 8500,
    capped: 1,
    excessCents: 5000,
    meanReward: 0.3,
  })
  assert.equal(m.actions.find((a) => a.id === 'email')?.revenue?.totalCents, 17000)
  const model = s.model(b.id)
  assert.equal(model.n, 4)
  assert.equal(model.params.email.s, 2)
  assert.equal(model.spend?.params.email.s, 1.2)
  assert.equal(model.spend?.params.email.f, 0.8)
  assert.equal(feedback(b, 'a', events).duplicate, 1)
  assert.equal(s.model(b.id).id, model.id)
  assert.throws(() => feedback(b, 'a', []), /IDEMPOTENCY_CONFLICT/)
  assert.match(feedback(b, 'changed', [payment('big', 'c', 100)]).errors[0], /EVENT_ID_CONFLICT/)
  assert.equal(settledCents(read(b, 'big')), 15000)
})

test('missing or invalid amounts never certify coverage or manufacture a zero label', (t) => {
  const { s, time, launch, decide, feedback, read } = setup(t)
  const b = launch()
  decide(b, 'p')
  time(7)
  const bad = [undefined, -1, 2.3, '', '1.50', '2e3', true, null, 1_000_000_001]
  const receipt = feedback(
    b,
    'invalid',
    bad.map((amount, i) => payment('p', 'v' + i, amount)),
  )
  assert.equal(receipt.errors.length, bad.length)
  assert.equal(receipt.accepted, 0)
  assert.equal(reward(read(b, 'p')), undefined)
  feedback(b, 'partial', [payment('p', 'v0', '300')], false)
  assert.equal(s.model(b.id).n, 0)
  feedback(b, 'full', [])
  assert.equal(reward(read(b, 'p')), 0.03)
  assert.equal(s.model(b.id).n, 1)
})

test('late payments suspend stale income even above cap and rebuild descendants after review', (t) => {
  const { s, time, launch, decide, feedback, read } = setup(t)
  const b = launch()
  const d = decide(b, 'p')
  time(7)
  feedback(b, 'first', [payment('p', 'p1', 12000)])
  const next = launch({ ...b.config, run: 'R02' })
  assert.equal(s.model(next.id).n, 1)
  time(8)
  feedback(b, 'late', [payment('p', 'p2', 800, 3)])
  assert.equal(status(read(b, 'p'), s.now()), '待更正')
  assert.equal(trainable(read(b, 'p')), false)
  assert.equal(settledCents(read(b, 'p')), undefined)
  assert.equal(s.model(next.id).n, 0)
  assert.equal(settle(s, d.id), 1)
  assert.deepEqual(
    read(b, 'p').rewards.map((r) => r.amountCents),
    [12000, 12800],
  )
  assert.equal(s.model(next.id).n, 1)
  assert.equal(settle(s), 0)
  const reset = launch({ ...b.config, run: 'R03', revenue: { capCents: 20000 } })
  assert.equal(s.model(reset.id).n, 0)
})

test('delayed receipts redistribute individual orders once, preserving history and excluding failed execution', (t) => {
  const { s, time, launch, decide, read, send, feedback } = setup(t)
  const p = policy()
  p.multiTouch = { lookbackHours: 48 }
  p.actions = p.actions.map((a) => (a.id === 'no_action' ? a : { ...a, attributionFrom: 'delivered' }))
  const a = launch(p)
  const first = decide(a, 'p')
  send(a, 'p', 0)
  decide(a, 'bad')
  send(a, 'bad', 0, 'failed')
  time(2)
  const b = launch({ ...p, run: 'R02' })
  const second = decide(b, 'p', 'in_app')
  time(10)
  feedback(b, 'batch', [
    payment('p', 'old', 200, 3, first.id),
    payment('p', 'new', 400, 4),
    payment('bad', 'x', 500),
  ])
  assert.equal(settledCents(read(a, 'p')), 600)
  assert.equal(settledCents(read(a, 'bad')), undefined)
  send(b, 'p', 2)
  assert.equal(settledCents(read(b, 'p')), 400)
  assert.equal(reward(read(a, 'p')), undefined)
  assert.equal(settle(s, first.id), 1)
  assert.equal(settledCents(read(a, 'p')), 200)
  assert.equal(read(b, 'p').eval.touch?.channels.email.responses, 0)
  assert.equal(touchReader(s, p, s.now())('p')?.channels.email.responses, 1)
  assert.deepEqual(read(b, 'p').eval.touch, second.eval.touch)
  assert.equal(s.model(b.id).n, 2)
})

test('binary policies keep legacy events, reward semantics and history boundaries', (t) => {
  const { time, launch, decide, feedback, read } = setup(t)
  const p = policy(),
    legacy = { ...p, revenue: undefined }
  const b = launch(legacy)
  decide(b, 'p')
  time(7)
  assert.equal(feedback(b, 'binary', [payment('p', 'order')]).accepted, 1)
  assert.equal(reward(read(b, 'p')), 1)
  assert.equal(settledCents(read(b, 'p')), undefined)
  assert.ok(!compatible(p, legacy))
  assert.ok(!matchesTask({ ...p, id: 'other' }, legacy))
  assert.ok(!matchesTask({ ...p, id: 'other', revenue: { capCents: 12 } }, p))
  assert.ok(matchesTask({ ...p, id: 'other' }, p))
  assert.ok(!schema.safeParse({ ...p, algorithm: 'random' }).success)
  assert.ok(!schema.safeParse({ ...p, revenue: { capCents: 0 } }).success)
  const db = new Store('test', ':memory:')
  t.after(() => db.db.close())
  assert.throws(() => save(db, { ...login, revenue: p.revenue }, 0), /SHARED_LEARNING/)
})

for (const algorithm of ['thompson', 'contextual'] as const)
  test(
    algorithm + ' separates probability and value, applies delivery rate once and respects eligibility',
    () => {
      const p = policy(algorithm),
        legacy = { ...p, revenue: undefined },
        features = example(p)
      const rows: Observation[] = []
      for (const [action, n, ticket] of [
        ['email', 100, 0.9],
        ['webhook', 300, 0.1],
        ['in_app', 150, 0.25],
        ['no_action', 20, 0.05],
      ] as const) {
        rows.push(
          { action, features, fold: false, value: ticket, weight: n },
          { action, features, fold: false, value: 0, weight: 1000 - n },
        )
      }
      const model = { id: 'm', ...fitModel(p, rows) }
      const baseline = {
        id: 'm',
        ...fitModel(
          legacy,
          rows.map((r) => ({ ...r, value: Number(r.value > 0) })),
        ),
      }
      const result = choose(p, features, model, 42)
      const email = result.scores.find((v) => v.id === 'email')!,
        hook = result.scores.find((v) => v.id === 'webhook')!
      assert.ok(email.payRate! < hook.payRate!)
      assert.ok(email.expectedCents! > hook.expectedCents!)
      assert.equal(baseline.params.webhook.s, model.params.webhook.s)
      const tracked = choose(p, features, { ...model, reliability: { email: 0.25 } }, 42)
      const adjusted = tracked.scores.find((v) => v.id === 'email')!
      assert.equal(adjusted.expectedCents, email.expectedCents! * 0.25)
      assert.equal(adjusted.draw, email.draw * 0.25)
      assert.equal(adjusted.payerCents, email.payerCents)
      assert.ok(
        !choose(p, { ...features, email_allowed: false }, model, 42).scores.some(
          (s) => s.id === 'email',
        ),
      )
      const fixed = {
        id: 'm',
        ...fitModel(
          p,
          rows.map((r) => ({ ...r, value: r.value ? 0.5 : 0 })),
        ),
      }
      for (let seed = 0; seed < 100; seed++)
        assert.equal(
          choose(p, features, fixed, seed).action,
          choose(legacy, features, baseline, seed).action,
        )
      assert.throws(() => fitModel(p, [{ ...rows[0], value: 1.1 }]), /TRAINING_INVALID/)
    },
  )

test('payer moments follow fractional decay, multi-touch cells and global priors', () => {
  const p = policy()
  p.multiTouch = { lookbackHours: 48 }
  const touch = summarizeTouches(start, 48, [{ channel: 'email', at: start - hour, responded: false }])
  const rows: Observation[] = [
    { action: 'email', features: {}, fold: false, value: 0.1, weight: 0.5, touch },
    { action: 'email', features: {}, fold: false, value: 0, weight: 0.25, touch },
  ]
  const m = { id: 'm', ...fitModel(p, rows, [{ action: 'email', weight: 2, value: 0.6 }]) }
  assert.equal(m.params.email.s, 2.5)
  assert.equal(m.params.email.f, 0.25)
  assert.equal(m.spend?.mean, 0.5)
  assert.ok(Math.abs(m.spend!.squares.email - 0.725) < 1e-9)
  assert.equal(Object.values(m.spend!.touchStats!)[0].s, 0.05)
  assert.ok(choose(p, example(p), m, 42, undefined, touch).scores.every((s) => Number.isFinite(s.draw)))
})

test('a real warm start carries conditional payer amounts and conversion mass separately', (t) => {
  const { s, launch, time, decide, feedback } = setup(t)
  const donor = launch()
  const events = []
  for (const { id } of donor.config.actions) {
    for (let i = 0; i < 25; i++) {
      const player = id + i
      decide(donor, player, id)
      if (i < 10) events.push(payment(player, player, i < 5 ? 3000 : 7000))
    }
  }
  time(8)
  feedback(donor, 'prior', events)
  const target = launch({
    ...policy(),
    id: 'receiver',
    property: 'receiver_route',
    warmStart: { from: donor.config.id },
  })
  const model = s.model(target.id)
  assert.equal(model.warm?.stage, 'prior')
  assert.equal(model.n, 0)
  assert.ok(model.spend)
  const { s: hits, f: misses } = model.params.email
  assert.ok(Math.abs(hits / (hits + misses) - 0.4) < 1e-10)
  assert.ok(Math.abs(model.spend.mean - 0.5) < 1e-10)
  assert.ok(Math.abs(model.spend.second - 0.29) < 1e-10)
})

test('Agent distinguishes a revenue objective from a historical profile field', () => {
  const plan = localPlan('按付费金额优化，邮件和Push，训练上限200元，全局分配')
  assert.ok('plan' in plan)
  assert.equal(plan.config.revenue?.capCents, 20000)
  assert.equal(plan.config.event, 'purchase')
  assert.ok(!plan.config.features.some((f) => f.name === 'total_pay'))
  const edit = localPlan('改回转化率', plan.plan)
  assert.ok('plan' in edit && !edit.config.revenue)
  const profile = localPlan('召回沉默玩家，使用累计付费金额作为特征')
  assert.ok('plan' in profile && !profile.config.revenue)
})
