import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  attributionEnd,
  day,
  example,
  hour,
  modelWindow,
  monitorWindow,
  reward,
  schema,
  windowHours,
  windowSummary,
  type Policy,
  type Binding,
} from '../lib/domain'
import { audiencePolicy, journeyPolicy } from '../lib/paths'
import { compatible } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { choose, train } from '../lib/engine'
import { report } from '../lib/monitoring'
import { refreshLearning } from '../lib/learning'
import { probeChoice } from '../lib/drift'
import { ingest, settle } from '../lib/feedback'
import { bindBatch, computeBatch, finish, prepare, publish, save, webhook } from '../lib/service'
import { syncBatch } from '../lib/audiences'
import { digest, Store } from '../lib/store'
import { localPlan } from '../lib/agent/local'
import { preview } from '../lib/agent/plan'
import { isLoginPolicy } from '../lib/login-model'
import login from '../examples/coffeebar-0682.json'

const start = Date.UTC(2026, 0, 1) - 8 * hour
const legacy = journeyPolicy('thompson')
function setHours(p: Policy, overrides: Record<string, number>): Policy {
  return {
    ...p,
    actions: p.actions.map((a) => (a.id in overrides ? { ...a, attributionHours: overrides[a.id] } : a)),
  }
}
const mixed = setHours(legacy, { email: 72, in_app: 6 })
const iso = (t: number) => new Date(t).toISOString()
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  function time(h: number) {
    s.put('clock', 'time', start + h * hour)
  }
  time(0)
  function launch(p: Policy = mixed) {
    return publish(s, p.id, save(s, p, s.get('draft', p.id)?.revision ?? 0).revision, example(p))
  }
  function decide(b: Binding, id: string, player: string) {
    const p = b.config,
      sample = example(p)
    let seed = 0
    while (seed < 1000 && choose(p, sample, s.model(b.id), seed).action !== id) seed++
    assert.ok(seed < 1000)
    const job = prepare(
      s,
      b.id,
      { params: { run_id: p.run }, custom_params: { ...sample, player_key: player } },
      0,
      'req',
      false,
      { simulationSeed: seed },
    )
    finish(s, job, 'accepted')
    assert.equal(job.item.error, undefined)
    assert.equal(job.d?.eval.action, id)
    return job.d!
  }
  function feedback(
    b: Binding,
    batch: string,
    from: number,
    to: number,
    events: [string, number][] = [],
    complete = true,
  ) {
    const p = b.config
    const receipt = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      batch_id: batch,
      coverage_start: iso(start + from * hour),
      coverage_end: iso(start + to * hour),
      is_complete: complete,
      events: events.map(([player_key, h], i) => ({
        player_key,
        event_id: batch + '_' + i,
        event_name: p.event,
        occurred_at: iso(start + h * hour),
      })),
    })
    assert.deepEqual(receipt.errors, [])
  }
  const read = (b: Binding, player: string) => s.get('decision', player, b.id)!
  return { s, launch, time, decide, feedback, read }
}
test('legacy defaults, effective window compatibility and 1772 isolation', (t) => {
  assert.equal(windowSummary(legacy), '24 小时')
  assert.equal(attributionEnd(mixed, 'no_action', start), start + day)
  assert.equal(modelWindow(mixed), 72)
  assert.equal(windowHours(mixed, 'in_app'), 6)
  assert.throws(() => windowHours(mixed, 'gone'), /UNKNOWN_ACTION/)
  for (const n of [0, -1, 1.2, 8761, NaN])
    assert.throws(() => schema.parse(setHours(legacy, { email: n })))
  const explicit = setHours(legacy, { email: 24 })
  assert.ok(compatible(legacy, explicit))
  assert.ok(!compatible(legacy, mixed))
  assert.ok(matchesTask({ ...explicit, id: 'newTask' }, legacy))
  assert.ok(!matchesTask({ ...mixed, id: 'newTask' }, legacy))
  const all = setHours(mixed, { webhook: 24, no_action: 24 })
  assert.ok(compatible(mixed, { ...all, hours: 168 }))
  const shared = schema.parse(login)
  const db = new Store('test', ':memory:')
  t.after(() => db.db.close())
  const id = shared.actions[0].id
  assert.ok(isLoginPolicy(setHours(shared, { [id]: 72 })))
  assert.throws(() => save(db, setHours(shared, { [id]: 1 }), 0), /LOGIN_WINDOW_FIXED/)
})

test('settle each actual interval separately, with coverage, boundary, late correction and clean lineage', (t) => {
  const { s, launch, time, decide, feedback, read } = setup(t)
  const b = launch({ ...mixed, learning: 'recent' })
  for (const name of ['first', 'edge', 'late']) decide(b, 'in_app', name)
  decide(b, 'email', 'mail')
  decide(b, 'webhook', 'web')
  decide(b, 'no_action', 'control')
  time(5)
  feedback(b, 'a', 0, 5, [
    ['first', 0],
    ['first', 1],
    ['mail', 3],
  ])
  assert.equal(settle(s), 0)
  assert.equal(read(b, 'first').eventAt, start)
  time(6)
  feedback(b, 'partial', 5, 6, [], false)
  assert.equal(settle(s), 0)
  assert.deepEqual(read(b, 'edge').gaps, [[start + 5 * hour, start + 6 * hour]])
  feedback(b, 'b', 5, 6)
  assert.equal(settle(s), 3)
  assert.equal(s.model(b.id).n, 3)
  assert.equal(s.model(b.id).params.in_app.s, 1)
  assert.equal(reward(read(b, 'mail')), undefined)
  time(24)
  feedback(b, 'c', 6, 24, [
    ['edge', 6],
    ['web', 23],
    ['late', 8],
  ])
  assert.equal(settle(s), 2)
  assert.equal(read(b, 'edge').event, undefined)
  assert.equal(reward(read(b, 'edge')), 0)
  assert.equal(read(b, 'late').conflict, false)
  assert.equal(s.model(b.id).n, 5)
  feedback(b, 'delayed', 0, 6, [['late', 5.99]])
  assert.equal(settle(s), 0)
  assert.equal(read(b, 'late').conflict, true)
  assert.equal(s.model(b.id).n, 4)
  assert.equal(settle(s, read(b, 'late').id), 1)
  assert.equal(s.model(b.id).params.in_app.s, 2)
  assert.equal(s.model(b.id).params.in_app.f, 1)
  assert.equal(s.model(b.id).n, 5)
  time(72)
  feedback(b, 'd', 24, 72)
  assert.equal(settle(s), 1)
  assert.equal(s.model(b.id).n, 6)
  assert.equal(reward(read(b, 'mail')), 1)
  assert.equal(s.model(b.id).decay?.cutoff, start)
  const same = launch({ ...setHours(b.config, { webhook: 24 }), run: 'R02' })
  assert.equal(s.model(same.id).n, 6)
  const changed = launch({ ...setHours(b.config, { email: 48 }), run: 'R03' })
  assert.equal(s.model(changed.id).n, 0)
  assert.equal(read(b, 'mail').end, start + 72 * hour)
})

test('overlap is checked per event against frozen windows, including adjacent times', (t) => {
  const { s, launch, time, decide, feedback, read } = setup(t)
  const a = launch()
  for (const id of ['boundary', 'ambiguous']) decide(a, 'in_app', id)
  time(3)
  const b = launch({ ...mixed, run: 'R02' })
  for (const id of ['boundary', 'ambiguous']) decide(b, 'email', id)
  time(75)
  feedback(b, 'overlap', 0, 75, [
    ['boundary', 6],
    ['ambiguous', 5],
  ])
  assert.equal(settle(s), 2)
  assert.equal(reward(read(a, 'boundary')), 0)
  assert.equal(reward(read(b, 'boundary')), 1)
  for (const r of [a, b]) assert.ok(read(r, 'ambiguous').ambiguous)
  assert.equal(s.model(b.id).n, 2)
})

test('final randomized route sets deadline, retry is idempotent, monitor waits for its pair only', async (t) => {
  const { s, launch, time, read } = setup(t)
  const p = setHours(mixed, { webhook: 168 })
  const candidates = p.actions.map((a) => a.id)
  const b = launch({ ...p, monitor: { pair: ['in_app', 'email'], candidates, dailyLimit: 100 } })
  assert.equal(monitorWindow(b.config), 72)
  assert.equal(modelWindow(b.config), 168)
  assert.equal(report(s, b.id)?.next, start + 24 * day)
  let player = ''
  for (let i = 0; i < 10000; i++) {
    const id = 'probe' + i
    const hash = digest(['monitor-v1', b.id, id])
    if (
      probeChoice(
        parseInt(hash.slice(0, 8), 16) / 2 ** 32,
        parseInt(hash.slice(8, 16), 16) / 2 ** 32,
        candidates,
      )?.action === 'in_app'
    ) {
      player = id
      break
    }
  }
  assert.ok(player)
  const body = [{ params: { run_id: p.run }, custom_params: { ...example(p), player_key: player } }]
  const result = await webhook(s, b.id, body)
  assert.deepEqual(result, { return_code: 0, return_message: '', data: { fail_list: [] } })
  const d = read(b, player)
  assert.equal(d.eval.probe?.action, 'in_app')
  assert.equal(d.end, start + 6 * hour)
  assert.equal(d.route, p.run + '|in_app')
  time(9)
  assert.deepEqual(await webhook(s, b.id, body), result)
  assert.deepEqual(read(b, player), d)
  time(24 * 24 - 1)
  refreshLearning(s, b)
  assert.equal(report(s, b.id)?.checks.length, 0)
  time(24 * 24)
  refreshLearning(s, b)
  assert.equal(report(s, b.id)?.checks.length, 1)
})

test('batch observation starts at Hermes activation or verified TA sync, not precomputation', async (t) => {
  const { s, launch, time, read } = setup(t)
  const b = launch({ ...setHours(mixed, { webhook: 9, no_action: 2 }), mode: 'batch' })
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...example(b.config), player_key: 'p' + i }))
  const batch = await computeBatch(s, b, rows, 'frozen', false)
  bindBatch(s, b, batch.id, b.version)
  time(12)
  const result = await webhook(
    s,
    b.id,
    rows.map((custom_params) => ({ params: { run_id: b.config.run }, custom_params })),
  )
  assert.deepEqual(result.data.fail_list, [])
  for (const r of batch.rows) {
    const d = read(b, r.player)
    assert.equal(d.at, start + 12 * hour)
    assert.equal(d.eval.action, r.eval?.action)
    assert.equal(d.end - d.at, windowHours(b.config, d.eval.action) * hour)
  }
  const ta = launch(setHours(audiencePolicy('thompson'), { webhook: 6, email: 48 }))
  const batch2 = await computeBatch(
    s,
    ta,
    ['email', 'webhook'].map((id) => ({
      ...example(ta.config),
      player_key: id,
      email_allowed: id === 'email',
      webhook_allowed: id === 'webhook',
    })),
    'sync',
    false,
  )
  time(18)
  await syncBatch(s, ta.id, batch2.id)
  for (const [id, h] of [
    ['email', 48],
    ['webhook', 6],
  ] as const) {
    const d = read(ta, id)
    assert.equal(d.at, start + 18 * hour)
    assert.equal(d.end - d.at, h * hour)
    assert.deepEqual(d.gaps, [[d.at, d.end]])
  }
})

test('unobserved long arms keep their equal share while known arms compete, then regular sampling resumes', () => {
  const model = {
    id: 'M001',
    params: train('thompson', [{ action: 'in_app', x: [], value: 0, weight: 400 }]),
  }
  const counts: Record<string, number> = {}
  for (let i = 0; i < 5000; i++) {
    const e = choose(mixed, example(mixed), model, i)
    assert.ok(e.windowBalance)
    counts[e.action] = (counts[e.action] ?? 0) + 1
  }
  for (const a of mixed.actions) assert.ok(Math.abs(counts[a.id] / 5000 - 0.25) < 0.03)
  assert.deepEqual(
    choose(legacy, example(legacy), model, 42),
    choose(setHours(legacy, { email: 24 }), example(legacy), model, 42),
  )
  const full = {
    id: 'M002',
    params: train(
      'thompson',
      mixed.actions.map((a) => ({ action: a.id, x: [], value: 0 })),
    ),
  }
  assert.deepEqual(choose(legacy, example(legacy), full, 42), choose(mixed, example(mixed), full, 42))
})

test('Agent keeps defaults separate from overrides, edits one window, and supports explicit unification', () => {
  const a = localPlan('召回7天未登录的用户，邮件72小时，Push 24小时，站内信6小时，每人每周最多2次')
  assert.ok('plan' in a)
  assert.equal(a.config.hours, 72)
  assert.equal(a.config.rules?.frequency?.hours, 168)
  assert.equal(windowHours(a.config, 'in_app'), 6)
  assert.equal(windowHours(a.config, 'push'), 24)
  assert.equal(windowHours(a.config, 'no_action'), 72)
  const b = localPlan('把邮件归因窗口改为2天', a.plan)
  assert.ok('plan' in b)
  assert.deepEqual(b.plan.channels, a.plan.channels)
  assert.equal(windowHours(b.config, 'email'), 48)
  assert.equal(windowHours(b.config, 'in_app'), 6)
  const edit = localPlan('Push 改为 12 小时', b.plan)
  assert.ok('plan' in edit)
  assert.equal(windowHours(edit.config, 'push'), 12)
  assert.equal(windowHours(edit.config, 'email'), 48)
  assert.equal(edit.config.hours, 72)
  const c = localPlan('去掉站内信', b.plan)
  assert.ok('plan' in c)
  assert.equal(c.plan.attributionHours?.in_app, undefined)
  const d = localPlan('统一窗口为36小时', c.plan)
  assert.ok('plan' in d)
  assert.equal(windowSummary(d.config), '36 小时')
  assert.throws(() => preview({ ...d.plan, attributionHours: { sms: 5 } }), /AGENT_WINDOWS/)
})
