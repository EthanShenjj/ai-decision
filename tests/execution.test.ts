import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  hour,
  day,
  example,
  attributionStart,
  reward,
  schema,
  status,
  type Policy,
  type Binding,
  type Anchor,
} from '../lib/domain'
import { importExecutions } from '../lib/execution'
import { ingest, settle } from '../lib/feedback'
import { choose } from '../lib/engine'
import { publish, save, prepare, finish, computeBatch, webhook } from '../lib/service'
import { syncBatch } from '../lib/audiences'
import { journeyPolicy, audiencePolicy } from '../lib/paths'
import { Store } from '../lib/store'
import { compatible, trainable } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { metrics } from '../lib/metrics'
import { state } from '../lib/workspace'
import { reliability } from '../lib/reliability'
import { localPlan } from '../lib/agent/local'
import { report } from '../lib/monitoring'
import login from '../examples/coffeebar-0682.json'

const start = Date.UTC(2026, 0, 1) - 8 * hour
const iso = (h: number) => new Date(start + h * hour).toISOString()
function tracked(p: Policy = journeyPolicy('thompson'), anchor: Anchor = 'delivered'): Policy {
  return {
    ...p,
    hours: 6,
    actions: p.actions.map((a) => (a.id === 'no_action' ? a : { ...a, attributionFrom: anchor })),
  }
}
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const time = (h: number) => s.put('clock', 'time', start + h * hour)
  time(0)
  const launch = (p = tracked()) =>
    publish(s, p.id, save(s, p, s.get('draft', p.id)?.revision ?? 0).revision, example(p))
  function decide(b: Binding, player: string, id = 'email') {
    const p = b.config,
      row = example(p)
    let seed = 0
    while (seed < 2000 && choose(p, row, s.model(b.id), seed).action !== id) seed++
    assert.ok(seed < 2000)
    const job = prepare(
      s,
      b.id,
      { params: { run_id: p.run }, custom_params: { ...row, player_key: player } },
      1,
      'req',
      false,
      { simulationSeed: seed },
    )
    finish(s, job, 'accepted')
    assert.ok(!job.item.error)
    return job.d!
  }
  function feedback(b: Binding, end: number, events: [string, number][], from = 0) {
    const p = b.config,
      batch_id = 'batch_' + end
    const receipt = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      batch_id,
      coverage_start: iso(from),
      coverage_end: iso(end),
      is_complete: true,
      events: events.map(([player_key, h], i) => ({
        player_key,
        event_id: batch_id + '_' + i,
        event_name: p.event,
        occurred_at: iso(h),
      })),
    })
    assert.deepEqual(receipt.errors, [])
    return settle(s)
  }
  const read = (b: Binding, name: string) => s.get('decision', name, b.id)!
  const send = (b: Binding, rows: unknown[]) => s.tx(() => importExecutions(s, b, rows))
  return { s, launch, time, decide, feedback, read, send }
}
function row(player_key: string, delivery: string, h: number, id = player_key + '_' + delivery) {
  return { receipt_id: id, player_key, delivery, occurred_at: iso(h) }
}
test('delayed delivery shifts the entire half-open interval, not the activation, even across retries', async (t) => {
  const { s, launch, decide, read, time, send, feedback } = setup(t)
  const b = launch()
  for (const id of ['first', 'early', 'late', 'end', 'missing']) decide(b, id)
  decide(b, 'control', 'no_action')
  time(7)
  assert.equal(
    feedback(b, 7, [
      ['early', 1],
      ['first', 2],
      ['control', 2],
    ]),
    1,
  )
  assert.equal(reward(read(b, 'control')), 1)
  assert.equal(status(read(b, 'first'), s.now()), '待执行回执')
  assert.equal(read(b, 'first').event, undefined)
  assert.equal(s.model(b.id).n, 1)
  time(8)
  send(b, [row('first', 'sent', 2)])
  assert.equal(attributionStart(read(b, 'first')), undefined)
  send(
    b,
    ['first', 'early', 'late', 'end'].map((id) => row(id, 'delivered', 8)),
  )
  const d = read(b, 'first')
  assert.equal(d.at, start)
  assert.equal(d.end, start + 14 * hour)
  assert.deepEqual(d.gaps, [[start + 8 * hour, d.end]])
  assert.deepEqual(
    await webhook(s, b.id, [
      { params: { run_id: b.config.run }, custom_params: { ...example(b.config), player_key: 'first' } },
    ]),
    { return_code: 0, return_message: '', data: { fail_list: [] } },
  )
  assert.deepEqual(read(b, 'first'), d)
  time(15)
  assert.equal(
    feedback(
      b,
      15,
      [
        ['first', 8],
        ['late', 13.99],
        ['end', 14],
      ],
      8,
    ),
    4,
  )
  assert.equal(read(b, 'first').eventAt, start + 8 * hour)
  assert.deepEqual(
    ['first', 'early', 'late', 'end', 'missing'].map((id) => reward(read(b, id))),
    [1, 0, 1, 0, undefined],
  )
  assert.equal(s.model(b.id).n, 5)
  assert.equal(metrics(state(s, b.id)).execution.pending, 1)
})
test('late receipt replays imported events across a republish, even if delivered arrives before sent', (t) => {
  const { s, launch, time, send, decide, read, feedback } = setup(t)
  const a = launch()
  decide(a, 'late')
  time(2)
  const b = launch({ ...a.config, run: 'R02' })
  time(20)
  assert.equal(feedback(a, 20, [['late', 12]]), 0)
  assert.deepEqual(send(a, [row('late', 'delivered', 9)]), { accepted: 1, duplicate: 0, settled: 1 })
  assert.equal(s.model(b.id).n, 1)
  assert.equal(s.model(b.id).inherited, 1)
  const snapshot = s.model(b.id).id
  send(a, [row('late', 'sent', 3)])
  const d = read(a, 'late')
  assert.equal(d.delivery, 'delivered')
  assert.equal(attributionStart(d), start + 9 * hour)
  assert.equal(d.executions?.[0].received, start + 20 * hour)
  assert.equal(reward(d), 1)
  assert.equal(s.model(b.id).id, snapshot)
  assert.deepEqual(send(a, [row('late', 'delivered', 9)]), { accepted: 0, duplicate: 1, settled: 0 })
  assert.throws(() => send(a, [row('late', 'failed', 10)]), /EXECUTION_CONFLICT/)
})
test('known failures and blocks suppress rewards, including later retractions, and reduce reliability only', (t) => {
  const { s, launch, time, decide, read, send, feedback } = setup(t)
  const b = launch(tracked(journeyPolicy('thompson'), 'sent'))
  for (const id of ['ok', 'failed', 'blocked', 'revoked']) decide(b, id)
  time(24)
  send(b, [
    row('ok', 'sent', 1),
    row('failed', 'failed', 1),
    row('blocked', 'blocked', 1),
    row('revoked', 'sent', 1),
  ])
  assert.equal(
    feedback(b, 24, [
      ['ok', 2],
      ['blocked', 3],
      ['failed', 3],
      ['revoked', 3],
    ]),
    2,
  )
  assert.equal(s.model(b.id).n, 2)
  send(b, [row('revoked', 'failed', 2)])
  assert.equal(read(b, 'revoked').rewards.length, 1)
  for (const name of ['failed', 'blocked', 'revoked']) {
    const d = read(b, name)
    assert.equal(reward(d), undefined)
    assert.equal(d.event, undefined)
    assert.ok(!trainable(d))
  }
  const m = s.model(b.id)
  assert.equal(m.n, 1)
  assert.equal(m.params.email.s, 1)
  assert.equal(m.params.email.f, 0)
  assert.equal(m.reliability?.email, 0.4)
  const score = choose(b.config, example(b.config), m, 9).scores.find((a) => a.id === 'email')!
  assert.equal(score.mean, (2 / 3) * 0.4)
  const info = metrics(state(s, b.id))
  assert.equal(info.settled, 1)
  assert.equal(info.success, 1)
  assert.deepEqual(info.execution, {
    tracked: 4,
    confirmed: 1,
    failed: 3,
    pending: 0,
    rate: 0.25,
    meanDelayMs: hour,
  })
})
test('batch conflicts, invalid clocks, wrong route and no_action never partially import', (t) => {
  const { s, launch, time, send, read, decide } = setup(t)
  const b = launch()
  decide(b, 'p')
  decide(b, 'other')
  decide(b, 'skip', 'no_action')
  time(3)
  const event = row('p', 'delivered', 2)
  for (const bad of [
    row('p', 'sent', 3),
    row('p', 'failed', 2),
    row('other', 'sent', 1, event.receipt_id),
    row('skip', 'delivered', 2),
    row('other', 'sent', -1),
    row('other', 'sent', 4),
    { ...event, route: 'bad' },
    { ...event, run_id: 'R02' },
    { ...event, action_id: 'webhook' },
    { ...event, decision_id: 'wrong' },
  ]) {
    assert.throws(() => send(b, [event, bad]))
    assert.equal(read(b, 'p').delivery, undefined)
  }
  assert.throws(
    () => s.tx(() => importExecutions(s, b, { player_key: 'p', delivery: 'sent' }, true)),
    /EXECUTION_TIME_REQUIRED/,
  )
  assert.deepEqual(send(b, [event, event]), { accepted: 1, duplicate: 1, settled: 0 })
  assert.equal(read(b, 'p').executions?.length, 1)
  assert.throws(() => send(b, [row('p', 'delivered', 1)]), /EXECUTION_ID_CONFLICT/)
})
test('late overlapping receipt removes ambiguous training and a failed send cannot steal an event', (t) => {
  const { s, launch, time, send, read, decide, feedback } = setup(t)
  const a = launch()
  for (const id of ['p', 'q']) decide(a, id)
  time(2)
  const b = launch({ ...a.config, run: 'R02' })
  for (const id of ['p', 'q']) decide(b, id)
  time(14)
  send(b, [row('p', 'delivered', 3), row('q', 'delivered', 3)])
  assert.equal(
    feedback(b, 14, [
      ['p', 4],
      ['q', 4],
    ]),
    2,
  )
  send(a, [row('p', 'delivered', 2), row('q', 'failed', 1)])
  assert.ok(read(a, 'p').ambiguous && read(b, 'p').ambiguous)
  assert.ok(!trainable(read(b, 'p')))
  assert.equal(reward(read(b, 'p')), undefined)
  assert.equal(reward(read(b, 'q')), 1)
  assert.equal(s.model(b.id).n, 1)
})
test('TA activation needs real proof of delivery and contextual scores reflect the execution factor', async (t) => {
  const { s, launch, time, send, read, feedback } = setup(t)
  const b = launch(tracked(audiencePolicy('contextual')))
  const inputs = ['p', 'q'].map((player_key) => ({
    ...example(b.config),
    player_key,
    webhook_allowed: false,
    email_allowed: true,
  }))
  const batch = await computeBatch(s, b, inputs, 'batch', false)
  time(2)
  await syncBatch(s, b.id, batch.id)
  assert.equal(attributionStart(read(b, 'p')), undefined)
  assert.throws(() => send(b, [row('p', 'delivered', 1)]))
  time(24)
  send(b, [row('p', 'delivered', 8), row('q', 'failed', 3)])
  assert.equal(
    feedback(b, 24, [
      ['p', 9],
      ['q', 3],
    ]),
    1,
  )
  const model = s.model(b.id)
  const score = choose(b.config, inputs[0], model, 8).scores[0]
  const base = choose(b.config, inputs[0], { ...model, reliability: undefined }, 8).scores[0]
  assert.ok(Math.abs(score.mean! - (base.mean! * 2) / 3) < 1e-12)
  assert.ok(Math.abs(score.draw - (base.draw * 2) / 3) < 1e-12)
})
test('day cohort excludes early failures until close and incomplete evidence bounds success without labelling pending users', () => {
  const g = { action: 'email', at: start, confirmed: 30, failed: 50, pending: 20 }
  assert.equal(
    reliability([g], start + 23 * hour, () => 1),
    undefined,
  )
  assert.equal(reliability([g], start + day, () => 1)?.email, 1 - 50 / 101)
  assert.equal(reliability([{ ...g, confirmed: 50, pending: 0 }], start + day, () => 1)?.email, 51 / 101)
})
test('monitoring defers the review until the actual delivered window closes', (t) => {
  const { s, launch, send, time, decide, feedback } = setup(t)
  const p = tracked()
  const b = launch(p)
  const d = decide(b, 'probe')
  const config = {
    ...p,
    monitor: {
      pair: ['email', 'in_app'] as [string, string],
      candidates: p.actions.map((a) => a.id),
      dailyLimit: 100,
    },
  }
  s.put('binding', b.id, { ...b, config })
  d.eval.probe = {
    action: 'email',
    candidates: config.monitor.candidates,
    probability: 0.02,
    conditional: 0.25,
  }
  s.put('decision', d.player, { ...d, write: 'accepted' }, b.id)
  time(21 * 24 + 6)
  send(b, [row('probe', 'delivered', 21 * 24 + 2)])
  assert.equal(report(s, b.id)?.checks.length, 0)
  time(21 * 24 + 8)
  feedback(b, 21 * 24 + 8, [])
  assert.equal(report(s, b.id)?.checks.length, 1)
})
test('Agent, learning isolation, decision-based compatibility and dedicated login policy', (t) => {
  const plan = localPlan('召回沉默玩家，邮件按实际送达后72小时，Push按发送后24小时')
  assert.ok('plan' in plan)
  assert.deepEqual(plan.plan.attributionFrom, { push: 'sent', email: 'delivered' })
  assert.equal(plan.config.actions.find((a) => a.id === 'push')?.attributionHours, 24)
  const p = journeyPolicy('thompson')
  const base = { ...p, hours: 6 }
  assert.ok(compatible(base, tracked(base, 'decision')))
  assert.ok(!compatible(base, tracked(base)))
  assert.ok(!matchesTask({ ...tracked(base), id: 'target' }, base))
  assert.throws(() =>
    schema.parse({ ...p, actions: p.actions.map((a) => ({ ...a, attributionFrom: 'delivered' })) }),
  )
  const db = new Store('test', ':memory:')
  t.after(() => db.db.close())
  assert.throws(() => save(db, { ...tracked(schema.parse(login)), hours: 72 }, 0), /LOGIN_WINDOW_FIXED/)
})

test('legacy observations without timestamps retain decision timing and never reopen failed attempts', (t) => {
  const { s, launch, time, read, decide, feedback, send } = setup(t)
  const b = launch({ ...journeyPolicy('thompson'), hours: 6 })
  decide(b, 'old')
  decide(b, 'failed')
  time(3)
  const sent = { player_key: 'old', delivery: 'sent' }
  s.tx(() => importExecutions(s, b, sent, true))
  time(6)
  s.tx(() => importExecutions(s, b, sent, true))
  const d = read(b, 'old')
  assert.equal(d.executions?.length, 1)
  assert.equal(attributionStart(d), start)
  assert.equal(d.end, start + 6 * hour)
  s.put('decision', 'failed', { ...read(b, 'failed'), delivery: 'failed' }, b.id)
  assert.throws(() => send(b, [row('failed', 'delivered', 5)]), /EXECUTION_CONFLICT/)
  assert.equal(
    feedback(b, 6, [
      ['old', 1],
      ['failed', 3],
    ]),
    1,
  )
  assert.equal(s.model(b.id).reliability, undefined)
  assert.equal(reward(read(b, 'old')), 1)
  assert.equal(reward(read(b, 'failed')), undefined)
})
