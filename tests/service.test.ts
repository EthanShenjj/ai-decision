import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filteredRecords, metrics } from '../lib/metrics'
import { state } from '../lib/workspace'
import { Store } from '../lib/store'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  example,
  hour,
  predictionStatus,
  reward,
  schema,
  status,
  template,
  type Policy,
} from '../lib/domain'
import {
  bindBatch,
  binding,
  finish,
  pause,
  precompute,
  prepare,
  publish,
  save,
  webhook,
} from '../lib/service'
import { ingest, settle } from '../lib/feedback'
import { choose, train } from '../lib/engine'
import { defaults, Simulator } from '../lib/simulator'
const at = Date.parse('2026-01-01T10:00:00+08:00')
const iso = (h: number) => new Date(at + h * hour).toISOString()
const row = (id: string) => ({ ...example(template), player_key: id })
const item = (id: string, run = 'R01') => ({ params: { run_id: run }, custom_params: row(id) })
function setup(p: Policy = { ...template, algorithm: 'thompson' }) {
  const s = new Store('simulation', ':memory:')
  s.put('clock', 'time', at)
  save(s, p, 0)
  const b = publish(s, p.id, 1, row('P007'))
  return { s, b }
}
const batch: Policy = { ...template, mode: 'batch' }
function feedback(id: string, a: number, b: number, events: unknown[] = []) {
  return {
    source_id: 'demo_game',
    population_id: 'recall_R01',
    event_name: 'login',
    batch_id: id,
    is_complete: true,
    coverage_start: iso(a),
    coverage_end: iso(b),
    events,
  }
}
const event = (event_id: string, t: number, player_key = 'P007') => ({
  event_id,
  occurred_at: iso(t),
  player_key,
  event_name: 'login',
})

test('deterministic trial, boolean filtering, enum and ID validation, Beta counts', () => {
  for (const algorithm of ['contextual', 'thompson', 'random'] as const) {
    const p = { ...template, algorithm },
      m = { id: 'cold', params: {} }
    for (let seed = 0; seed < 100; seed++) {
      const v = choose(p, row('a'), m, seed)
      assert.deepEqual(v, choose(p, row('a'), m, seed))
      assert.notEqual(v.action, 'sms')
      assert.equal(choose(p, { inactive_days: 0 }, m, seed).action, 'no_action')
    }
  }
  assert.throws(() => schema.parse({ ...template, identity: 'inactive_days' }))
  const samples = Array.from({ length: 10 }, (_, i) => ({ x: [1], action: 'push', value: +(i < 3) }))
  const beta = () => {
    const { s, f } = train('thompson', samples).push
    return [s + 1, f + 1]
  }
  assert.deepEqual(beta(), [4, 8])
  samples[5].value = 1
  assert.deepEqual(beta(), [5, 7])
  assert.deepEqual(train('random', samples), {})
})
test('100 predictions, 40 activations, 5 retries, pause and version freeze', async () => {
  const { s, b } = setup(batch)
  const rows = Array.from({ length: 100 }, (_, i) => row('P' + i))
  const data = precompute(s, b, rows, 'a')
  assert.equal(data.id, precompute(s, b, rows, 'a').id)
  assert.throws(() => precompute(s, b, [row('z')], 'a'), /CONFLICT/)
  assert.equal(s.all('decision').length, 0)
  bindBatch(s, b, data.id, 1)
  const incoming = rows.slice(0, 40).map((r) => item(r.player_key))
  await webhook(s, b.id, incoming, true)
  assert.equal(s.all('request_item').length, 0)
  s.put('clock', 'time', at + hour)
  await webhook(s, b.id, incoming)
  const decisions = s.all('decision')
  assert.equal(decisions.length, 40)
  assert.equal(data.rows.filter((r) => !decisions.some((d) => d.prediction === r.id)).length, 60)
  s.put('clock', 'time', at + 2 * hour)
  await webhook(s, b.id, incoming.slice(0, 5))
  assert.deepEqual(s.all('decision'), decisions)
  assert.equal(s.all('request_item').length, 45)
  pause(s, b, true, 'pause')
  assert.equal((await webhook(s, b.id, [item('P91')])).data.fail_list[0].message, 'PAUSED')
  pause(s, b, false, 'resume')
  assert.throws(() => save(s, batch, 0), /CONFLICT/)
  save(s, { ...batch, run: 'R02', hours: 24 }, 1)
  publish(s, batch.id, 2, row('P'))
  assert.equal(binding(s, b.id).config.hours, 72)
  assert.equal((await webhook(s, b.id, [item('P0')])).data.fail_list[0].message, 'RUN_EXPIRED')
  s.put('clock', 'time', at + 74 * hour)
  ingest(s, feedback('old', 0, 74, [event('early', 0.5, 'P0')]))
  assert.equal(settle(s), 40)
  assert.equal(s.model(b.id).n, 40)
  assert.equal(reward(s.get('decision', 'P0', b.id)!), 0)
})
test('mixed receipts preserve original ordinals, no fallback for missing, expired or revoked', async () => {
  const { s, b } = setup(batch)
  const data = precompute(s, b, ['ok', 'none', 'expired', 'revoked'].map(row), 'a')
  for (const r of data.rows) {
    r.eval!.action = r.player === 'none' ? 'no_action' : 'push'
    if (r.player === 'expired') r.expires = at - 1
  }
  s.put('batch', data.id, data, b.id)
  bindBatch(s, b, data.id, 1)
  const incoming = ['ok', 'none', 'missing', 'expired', 'revoked'].map((v) => item(v))
  Object.assign(incoming[4].custom_params, { push_allowed: false })
  const fail = [
    { index: 3, message: 'PRECOMPUTE_MISSING' },
    { index: 4, message: 'PRECOMPUTE_EXPIRED' },
    { index: 5, message: 'ACTION_INELIGIBLE' },
  ]
  assert.deepEqual((await webhook(s, b.id, incoming)).data.fail_list, fail)
  assert.deepEqual(
    s.all('decision').map((d) => d.route),
    ['R01|push', 'R01|no_action'],
  )
  assert.deepEqual((await webhook(s, b.id, [item('ok'), item('missing')])).data.fail_list, [
    { ...fail[0], index: 2 },
  ])
  assert.equal((await webhook(s, b.id, [item('ok', 'R00')])).data.fail_list[0].message, 'RUN_MISMATCH')
  const bad = precompute(
    s,
    b,
    [row('001'), row('001'), { ...row('Y'), push_allowed: 'yes' }, { ...row('Z'), inactive_days: -1 }],
    'bad',
    true,
  )
  assert.equal(bad.rows[0].player, '001')
  assert.deepEqual(
    bad.rows.filter((r) => r.error).map((r) => r.line),
    [3, 4, 5],
  )
})
test('preflight catches expired and invalid timestamps before a batch becomes immutable', () => {
  const { s, b } = setup(batch)
  const input = [
    { ...row('expired'), expires_at: iso(0) },
    { ...row('invalid'), expires_at: false },
    { ...row('ok'), expires_at: iso(1) },
  ]
  const preview = precompute(s, b, input, 'test', true)
  assert.match(preview.rows[0].error!, /PRECOMPUTE_EXPIRED/)
  assert.match(preview.rows[1].error!, /INVALID_TIME/)
  assert.ok(preview.rows[2].eval)
  assert.equal(s.all('batch').length, 0)
  const stale = precompute(s, b, [input[2]], 'stale')
  s.put('clock', 'time', at + hour)
  assert.throws(() => bindBatch(s, b, stale.id, 1), /PRECOMPUTE_EXPIRED/)
  assert.equal(binding(s, b.id).batch, undefined)
  assert.equal(s.prediction(b.id, stale.id, 'ok'), undefined)
})

test('request filters use retry time while predictions and decisions retain their original date', async () => {
  const { s, b } = setup(batch)
  const data = precompute(s, b, [row('id')], 'start')
  bindBatch(s, b, data.id, 1)
  const action = data.rows[0].eval!.action
  await webhook(s, b.id, [item('id')])
  s.put('clock', 'time', at + 24 * hour)
  await webhook(s, b.id, [item('id'), item('missing')])
  const current = state(s, b.id)
  const original = filteredRecords(current, '2026-01-01', '2026-01-01', action)
  assert.equal(original.rows.length, 1)
  assert.equal(original.predictions.length, 1)
  assert.equal(original.requests.length, 1)
  const retry = filteredRecords(current, '2026-01-02', '2026-01-02', action)
  assert.equal(retry.rows.length, 0)
  assert.equal(retry.predictions.length, 0)
  assert.deepEqual(
    retry.requests.map((i) => i.player),
    ['id'],
  )
  assert.equal(metrics(current, '2026-01-02', '', action).requested, 1)
  assert.equal(metrics(current, '2026-01-02').requested, 2)
})
test('write reservation, timeout, replay, retry limit and transaction rollback', () => {
  const { s, b } = setup()
  const call = () => s.tx(() => prepare(s, b.id, item('P007'), 1, 'same'))
  const a = call()
  assert.equal(call().item.error, 'WRITE_IN_PROGRESS')
  assert.equal(finish(s, a, 'unknown').error, 'WRITE_TIMEOUT')
  const retry = call()
  assert.equal(retry.d!.id, a.d!.id)
  assert.equal(retry.d!.route, a.d!.route)
  finish(s, retry, 'rejected')
  finish(s, call(), 'unknown')
  assert.equal(call().item.error, 'WRITE_LIMIT')
  assert.throws(() =>
    s.tx(() => {
      s.put('clock', 'time', 0)
      throw Error('oops')
    }),
  )
  assert.equal(s.now(), at)
  s.put('clock', 'time', at + 73 * hour)
  ingest(s, feedback('a', 0, 73))
  assert.equal(settle(s), 0)
})
for (const filled of [false, true])
  test('gap, invalid data, boundaries, duplicates and correction · ' + filled, async () => {
    const { s, b } = setup()
    await webhook(s, b.id, [item('P007'), item('P008'), item('P009')])
    s.put('clock', 'time', at + 73 * hour)
    ingest(s, feedback('end', 71.75, 73, [event('end', 72), event('near', 71.9, 'P009')]))
    ingest(
      s,
      feedback('start', -1, 71.5, [
        event('before', -0.01),
        event('exact', 0, 'P008'),
        event('twice', 1, 'P008'),
      ]),
    )
    const fill = feedback('fill', 71.5, 71.75, filled ? [event('hit', 71.6)] : [])
    ingest(s, { ...fill, source_id: 'other' })
    ingest(s, { ...fill, population_id: 'elsewhere', batch_id: 'other', events: [] })
    ingest(s, { ...fill, batch_id: 'partial', is_complete: false, events: [] })
    assert.equal(ingest(s, feedback('invalid', 71.5, 71.75, [{}])).errors.length, 1)
    assert.equal(settle(s), 0)
    const current = () => s.get('decision', 'P007', b.id)!
    assert.equal(status(current(), s.now()), '待补数据')
    assert.deepEqual(current().gaps, [[at + 71.5 * hour, at + 71.75 * hour]])
    ingest(s, fill)
    assert.equal(settle(s), 3)
    assert.deepEqual(s.all('decision').map(reward), [+filled, 1, 1])
    assert.equal(ingest(s, { ...fill, batch_id: 'csv' }).duplicate, +filled)
    ingest(s, fill)
    assert.equal(settle(s), 0)
    assert.equal(s.all('model').length, 1)
    if (!filled) {
      ingest(s, feedback('late', 0, 72, [event('late', 12)]))
      settle(s)
      assert.equal(current().conflict, true)
      assert.equal(settle(s, current().id), 1)
      assert.equal(current().rewards.length, 2)
      assert.equal(s.model(b.id).n, 3)
      assert.deepEqual(
        s.model(b.id).params,
        train(
          'thompson',
          s.all('decision').map((d) => ({ x: d.eval.x, action: d.eval.action, value: reward(d)! })),
        ),
      )
    }
  })
test('simulation is isolated and delay prevents premature learning', () => {
  const a = new Simulator({ ...defaults, delay: 8 }),
    b = new Simulator({ ...defaults, delay: 8 })
  a.step()
  b.step()
  assert.deepEqual(a.report(), b.report())
  assert.equal(a.report()[0].mean, null)
  a.advance(8)
  assert.equal(a.report()[0].n, 500)
  assert.equal(b.report()[0].n, 0)
})
test('overlapping windows and conflicting event content are quarantined', async () => {
  const { s, b } = setup()
  await webhook(s, b.id, [item('P007')])
  const another = { ...template, id: 'other', property: 'other_route' }
  save(s, another, 0)
  const second = publish(s, another.id, 1, row('P007'))
  await webhook(s, second.id, [item('P007')])
  s.put('clock', 'time', at + 73 * hour)
  ingest(s, feedback('shared', 0, 72, [event('one', 1)]))
  assert.equal(settle(s), 0)
  assert.ok(s.all('decision').every((d) => d.ambiguous && !d.rewards.length))
  assert.match(ingest(s, feedback('changed', 0, 72, [event('one', 2)])).errors[0], /EVENT_ID_CONFLICT/)
})
test('concurrent calls create a single decision and one confirmed write', async () => {
  const { s, b } = setup()
  const results = await Promise.all(Array.from({ length: 8 }, () => webhook(s, b.id, [item('P007')])))
  assert.equal(results.filter((v) => !v.data.fail_list.length).length, 1)
  assert.equal(s.all('decision').length, 1)
  assert.equal(s.all('decision')[0].attempts, 1)
  assert.equal(s.all('request_item').length, 8)
  assert.deepEqual((await webhook(s, b.id, [item('P007')])).data.fail_list, [])
})

test('only confirmed writes count toward allocation, including after a successful retry', async () => {
  const { s, b } = setup()
  const begin = (id: string) => prepare(s, b.id, item(id), 1, 'req_' + id)
  const rejected = begin('a')
  finish(s, rejected, 'rejected')
  finish(s, begin('b'), 'unknown')
  const pending = begin('c')
  const report = (action = '') => metrics(state(s, b.id), '', '', action)
  const empty = report()
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.rows, [])
  assert.deepEqual(empty.series, [])
  assert(empty.actions.every((a) => a.total === 0 && a.mean === null))
  assert.equal(empty.unconfirmed, 3)
  assert.equal(empty.requested, 3)
  assert.equal(empty.successRate, 0)
  const action = rejected.d!.eval.action
  assert.equal(report(action).successRate, 0)
  assert(report(action).unconfirmed >= 1)
  finish(s, pending, 'accepted')
  const one = report()
  assert.equal(one.total, 1)
  assert.equal(one.unconfirmed, 2)
  assert.equal(one.rows[0].player, 'c')
  assert.equal(
    one.actions.reduce((n, a) => n + a.total, 0),
    1,
  )
  assert.equal(
    one.series[0].split.reduce((n, m) => n + m, 0),
    1,
  )
  await webhook(s, b.id, [item('a'), item('a')])
  const retried = report()
  assert.equal(retried.total, 2)
  assert.equal(retried.unconfirmed, 1)
  assert.equal(retried.successRate, 3 / 5)
  assert.equal(retried.rows.find((d) => d.player === 'a')!.id, rejected.d!.id)
  assert.equal(s.all('request_item').filter((r) => r.error).length, 2)
  s.put('clock', 'time', at + 73 * hour)
  ingest(s, feedback('confirm', 0, 73, [event('yes', 1, 'a')]))
  assert.equal(settle(s), 2)
  assert.equal(report().mean, 0.5)
  assert.equal(report().settled, 2)
  s.db.close()
})

test('batch Webhooks and preflight read single predictions without loading the batch JSON', async (t) => {
  const { s, b } = setup(batch)
  const players = Array.from({ length: 100 }, (_, i) => 'cust' + i)
  const data = precompute(s, b, players.map(row), 'indexed')
  bindBatch(s, b, data.id, 1)
  bindBatch(s, b, data.id, 1)
  const get = t.mock.method(s, 'get')
  const rows = players
    .slice()
    .reverse()
    .map((id) => item(id))
  for (const preview of [true, false]) {
    assert.deepEqual((await webhook(s, b.id, rows, preview)).data.fail_list, [])
    assert.equal(s.all('decision').length, preview ? 0 : players.length)
  }
  assert.equal(get.mock.calls.filter((c) => c.arguments[0] === 'batch').length, 0)
  for (const r of data.rows) {
    const d = s.get('decision', r.player, b.id)!
    assert.equal(d.prediction, r.id)
    assert.deepEqual(d.eval, r.eval)
  }
  s.db.close()
})

test('binding rollback, scoped predictions and rejected writes keep their own status', async () => {
  const { s, b } = setup(batch)
  const data = precompute(s, b, [row('007')], 'a')
  const other = precompute(s, b, [row('007')], 'b')
  assert.throws(
    () =>
      s.tx(() => {
        bindBatch(s, b, data.id, 1)
        throw Error('abort')
      }),
    /abort/,
  )
  assert.equal(binding(s, b.id).batch, undefined)
  assert.equal(s.prediction(b.id, data.id, '007'), undefined)
  s.tx(() => bindBatch(s, b, data.id, 1))
  assert.equal(s.prediction('other', data.id, '007'), undefined)
  assert.equal(s.prediction(b.id, other.id, '007'), undefined)
  assert.equal(s.prediction(b.id, data.id, '7'), undefined)
  const pred = data.rows[0]
  const job = prepare(s, b.id, item('007'), 1, 'a')
  finish(s, job, 'rejected')
  const statusNow = () => predictionStatus(pred, s.get('decision', '007', b.id), true, s.now())
  assert.equal(statusNow(), '回写未确认')
  assert.equal(metrics(state(s, b.id)).total, 0)
  await webhook(s, b.id, [item('007')])
  assert.equal(statusNow(), '已生效')
  assert.equal(metrics(state(s, b.id)).total, 1)
  s.db.close()
})

test('v2 upgrade indexes only bound batches and preserves results when reopened', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'decision-v2-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'v2.sqlite')
  const s = new Store('simulation', file)
  s.put('clock', 'time', at)
  save(s, batch, 0)
  const b = publish(s, batch.id, 1, row('012'))
  const data = precompute(s, b, [row('012'), row('013')], 'adopted')
  const ignored = precompute(s, b, [row('014')], 'unused')
  s.put('binding', b.id, { ...b, batch: data.id })
  s.db.exec('DROP TABLE bound_prediction; PRAGMA user_version=2')
  s.db.close()
  for (let i = 0; i < 2; i++) {
    const db = new Store('simulation', file)
    try {
      assert.equal(db.db.prepare('PRAGMA user_version').get()?.user_version, 4)
      assert.equal(db.db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
      assert.equal(db.prediction(b.id, ignored.id, '014'), undefined)
      assert.deepEqual(db.prediction(b.id, data.id, '013'), data.rows[1])
      assert.deepEqual((await webhook(db, b.id, [item('012'), item('014')])).data.fail_list, [
        { index: 2, message: 'PRECOMPUTE_MISSING' },
      ])
      assert.equal(db.get('decision', '012', b.id)?.attempts, 1)
    } finally {
      db.db.close()
    }
  }
})
