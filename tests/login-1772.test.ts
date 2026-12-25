import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import config from '../examples/coffeebar-0682.json'
import { day, example, hour, reward, schema, type Policy } from '../lib/domain'
import { coverage, ingest, settle } from '../lib/feedback'
import { monitor, recordFailure, syncLogins } from '../lib/login-feedback'
import { decisionModel, isLoginPolicy, pool } from '../lib/login-model'
import { loginReader, loginSql, type ReadLogins } from '../lib/login-query'
import { finish, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { state } from '../lib/workspace'

const at = Date.parse('2026-12-25T15:38:00.696+08:00')
const end = at + 3 * day
const window = { id: 'D1', player: 'U1', at, end }
const policy = schema.parse(config)
function setup(t: TestContext, db = ':memory:', p: Policy = policy) {
  const s = new Store('test', db)
  t.after(() => s.db.close())
  let now = at
  s.now = () => now
  save(s, p, 0)
  const b = publish(s, p.id, 1, example(p))
  function add(player: string, delivery?: string, accepted = true) {
    const job = prepare(
      s,
      b.id,
      { params: { run_id: p.run }, custom_params: { ...example(p), player_key: player } },
      1,
      'R',
      false,
    )
    assert.equal(job.item.error, undefined)
    finish(s, job, accepted ? 'accepted' : 'rejected')
    const d = s.get('decision', player, b.id)!
    if (delivery) s.put('decision', player, { ...d, delivery }, b.id)
    return d
  }
  return { s, b, add, clock: (ms: number) => (now = ms) }
}
const events =
  (byPlayer: Record<string, number>, latest: number | null): ReadLogins =>
  async (windows) =>
    new Map(
      windows.map((w) => [
        w.id,
        { first: byPlayer[w.player] ?? null, count: Number(w.player in byPlayer), latest },
      ]),
    )

test('1772 queries login only, in local time with inclusive lower and exclusive upper bound', async () => {
  const read = loginReader(async (args) => {
    assert.equal(args[args.indexOf('--project-id') + 1], '1772')
    assert.equal(args[args.indexOf('--host') + 1], 'https://web-ta-demo.thinkingdata.cn')
    assert.equal(args[args.indexOf('--use-cache') + 1], 'false')
    const sql = JSON.parse(args[args.indexOf('--definition') + 1]).sql
    for (const fragment of [
      'v_event_1772',
      'v_user_1772',
      '"#account_id" = t.account_key',
      'e.ts >= t.lo AND e.ts < t.hi',
      "'login'",
      '2026-12-25 15:38:00.696',
      '2026-12-28 15:38:00.696',
    ])
      assert.ok(sql.includes(fragment))
    return { has_more: false, returned_rows: 1, rows: [['D1', '1', '3', String(at), end]] }
  })
  assert.deepEqual((await read([window], end + hour)).get('D1'), { first: at, count: 3, latest: end })
  assert.match(loginSql([window], at + hour), /2026-12-25 16:38:00.696/)
  assert.throws(() => loginSql([{ ...window, player: "bad'id" }], end), /LOGIN_WINDOW/)
})

test('fail closed on incomplete TA results, unknown account mappings and misdated events', async () => {
  const row = ['D1', 1, 1, at, end]
  for (const change of [
    { has_more: true },
    { returned_rows: 2 },
    { rows: [] },
    { rows: [['D2', 1, 1, at, end]] },
    { rows: [['D1', 0, 0, null, end]] },
    { rows: [['D1', 2, 1, at, end]] },
    { rows: [['D1', 1, 0, at, end]] },
    { rows: [['D1', 1, 1, at - 1, end]] },
    { rows: [['D1', 1, 1, end, end]] },
    { rows: [['D1', 1, 0, null, end + hour]] },
  ]) {
    const read = loginReader(async () => ({ has_more: false, returned_rows: 1, rows: [row], ...change }))
    await assert.rejects(read([window], end + hour), /LOGIN_/)
  }
})

test('1772 splits requests into complete pages and validates identity per decision', async () => {
  let calls = 0
  const windows = Array.from({ length: 101 }, (_, i) => ({ ...window, id: 'D' + i, player: 'U' + i }))
  const query = loginReader(async () => {
    const items = windows.slice(100 * calls, 100 * ++calls)
    return {
      has_more: false,
      returned_rows: items.length,
      rows: items.reverse().map((w) => [w.id, 1, 0, null, null]),
    }
  })
  assert.equal((await query(windows, end)).size, 101)
  assert.equal(calls, 2)
})

test('login receipts are per decision, zero waits for grace and fresh data, late hit replaces a label once', async (t) => {
  const { s, b, add, clock } = setup(t)
  const a = add('alice', 'sent'),
    z = add('bob')
  const poll = (latest: number | null, late = false) =>
    syncLogins(s, [], events(late ? { alice: at, bob: end - 1 } : { alice: at }, latest))
  clock(at + hour)
  for (let i = 0; i < 2; i++) {
    const r = await poll(at)
    assert.equal(r.samples, 0)
    assert.equal(r.rows.find((x) => x.id === a.id)?.first, at)
    assert.equal(r.rows.find((x) => x.id === a.id)?.reward, undefined)
  }
  assert.equal(s.all('event').length, 1)
  clock(end)
  assert.equal((await poll(end - 1)).samples, 1)
  assert.deepEqual(coverage(s, b), [])
  assert.deepEqual(coverage(s, b, a.id), [[at, end]])
  assert.deepEqual(coverage(s, b, z.id), [])
  clock(end + hour / 4 - 1)
  assert.equal((await poll(end)).samples, 1)
  clock(end + hour)
  assert.equal((await poll(null)).samples, 1)
  assert.equal((await poll(end - 1)).samples, 1)
  const settled = await poll(end)
  assert.equal(settled.samples, 2)
  assert.equal(settled.model, 'L002')
  assert.equal(reward(s.get('decision', 'bob', b.id)!), 0)
  assert.equal((await poll(end)).model, 'L002')
  clock(end + 2 * day)
  const revised = await poll(end + hour, true)
  assert.equal(revised.model, 'L003')
  assert.equal(revised.samples, 2)
  assert.deepEqual(
    s.get('decision', 'bob', b.id)!.rewards.map((r) => r.value),
    [0, 1],
  )
  assert.equal((await poll(end + hour, true)).model, 'L003')
  assert.equal(s.all('event').length, 2)
  assert.equal(s.all('model', pool).length, 3)
  const report = state(s, b.id)
  assert.deepEqual(report.login1772, monitor(s))
  assert.equal(report.models.at(-1)?.id, 'L003')
  assert.equal(add('new').eval.model, 'L003')
  assert.equal(add('alice').eval.model, 'M000')
})

test('isolated webhook stores train a shared model, visible on a new request without changing the original', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'login-1772-'))
  const file = join(root, 'test.sqlite')
  const prev = process.env.TA_1772_MODEL_DATABASE
  t.after(() => {
    if (prev === undefined) delete process.env.TA_1772_MODEL_DATABASE
    else process.env.TA_1772_MODEL_DATABASE = prev
    rmSync(root, { force: true, recursive: true })
  })
  const main = setup(t, file),
    one = setup(t),
    two = setup(t)
  one.add('unique', 'sent')
  main.add('demo-old')
  one.add('failed', 'failed')
  main.add('rejected', undefined, false)
  one.add('overlap')
  two.add('overlap')
  for (const instance of [main, one, two]) instance.clock(end + hour)
  const r = await syncLogins(main.s, [one.s, two.s], async (windows, now) => {
    assert.deepEqual(
      windows.map((w) => w.player),
      ['unique'],
    )
    return events({ unique: at + hour }, end)(windows, now)
  })
  assert.equal(r.samples, 1)
  assert.deepEqual(r.skipped, { demo: 1, delivery: 1, overlap: 2 })
  assert.equal(main.s.all('event').length, 0)
  assert.equal(one.s.all('event').length, 1)
  assert.doesNotMatch(JSON.stringify(r), /unique/)
  process.env.TA_1772_MODEL_DATABASE = file
  assert.equal(two.add('other').eval.model, 'L001')
  assert.equal(one.add('unique').eval.model, 'M000')
  assert.equal(decisionModel(two.s, two.b).n, 1)
  assert.equal(isLoginPolicy({ ...policy, hours: 24 }), false)
  assert.equal(isLoginPolicy({ ...policy, features: policy.features.slice().reverse() }), false)
  assert.equal(isLoginPolicy({ ...policy, actions: policy.actions.slice().reverse() }), false)
})

test('query failure or concurrent changes never settle a missing login, retries keep last success', async (t) => {
  const { s, b, add, clock } = setup(t)
  add('a')
  clock(end + hour)
  const previous = await syncLogins(s, [], events({}, null))
  await assert.rejects(
    syncLogins(s, [], async () => new Map()),
    /INCOMPLETE/,
  )
  await assert.rejects(
    syncLogins(s, [], async (w, now) => {
      add('b')
      return events({}, end)(w, now)
    }),
    /STATE_CHANGED/,
  )
  recordFailure(s, 'TA_CLI_FAILED')
  assert.equal(monitor(s)?.error, 'TA_CLI_FAILED')
  assert.equal(monitor(s)?.checked, previous.checked)
  assert.equal(s.get('decision', 'a', b.id)!.rewards.length, 0)
  assert.equal(s.all('model').length, 0)
  const retry = await syncLogins(s, [], events({}, end))
  assert.equal(retry.error, undefined)
  assert.equal(retry.samples, 1)
})

test('manual completeness cannot seed the 1772 model or overwrite an unconfirmed decision', async (t) => {
  const { s, b, add, clock } = setup(t)
  add('alice')
  clock(end + hour)
  ingest(s, {
    source_id: policy.source,
    population_id: policy.population,
    event_name: 'login',
    batch_id: 'manual',
    coverage_start: new Date(at).toISOString(),
    coverage_end: new Date(end).toISOString(),
    is_complete: true,
    events: [],
  })
  settle(s)
  assert.equal(s.model(b.id).n, 1)
  const pending = await syncLogins(s, [], events({}, end - 1))
  assert.equal(pending.samples, 0)
  assert.equal(pending.rows[0].conflict, true)
  assert.equal(decisionModel(s, b).id, 'M000')
  const hit = await syncLogins(s, [], events({ alice: at + 1000 }, end + 1))
  assert.equal(hit.samples, 0)
  assert.equal(hit.rows[0].conflict, true)
  assert.equal(reward(s.get('decision', 'alice', b.id)!), 0)
})

test('confirmed zeros are rechecked for seven days and delivery corrections remove the sample', async (t) => {
  const { s, b, add, clock } = setup(t)
  add('alice')
  clock(end + hour)
  const initial = await syncLogins(s, [], events({}, end + 1))
  assert.equal(initial.rows[0].reward, 0)
  clock(end + 7 * day)
  const noPoll = async () => {
    throw Error('Unexpected TA request')
  }
  const done = await syncLogins(s, [], noPoll)
  assert.equal(done.model, 'L001')
  const d = s.get('decision', 'alice', b.id)!
  s.put('decision', 'alice', { ...d, delivery: 'blocked' }, b.id)
  const revised = await syncLogins(s, [], noPoll)
  assert.equal(revised.samples, 0)
  assert.equal(revised.model, 'L002')
  assert.deepEqual(decisionModel(s, b).params, {})
})
