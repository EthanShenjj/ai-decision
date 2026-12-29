import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { day, hour } from '../lib/domain'
import { Store, digest } from '../lib/store'
import { readTaFeatures, refreshTaFeatures, cachedTaFeatures } from '../lib/ta-features'

const asOf = Date.parse('2025-12-25T15:38:00.696+08:00')
const allow = new Set(['demo-1', 'demo-2'])
const zero = [0, 1, null, null, null, 0, 0, null]
const response = (...rows: unknown[][]) => ({ has_more: false, returned_rows: rows.length, rows })
const sql = (args: string[]): string => JSON.parse(args[args.indexOf('--definition') + 1]).sql

function memory(t: TestContext, env: 'test' | 'simulation' = 'simulation') {
  const s = new Store(env, ':memory:')
  t.after(() => s.db.close())
  return s
}

test('TA features read only approved accounts, preserving nulls and observed zeros', async () => {
  const values = await readTaFeatures(allow, async (args) => {
    assert.deepEqual(args.slice(0, 5), ['analysis', 'adhoc', 'run', '--model-type', 'sql'])
    assert.equal(args[args.indexOf('--host') + 1], 'https://web-ta-demo.thinkingdata.cn')
    assert.equal(args[args.indexOf('--project-id') + 1], '1772')
    assert.equal(args[args.indexOf('--use-cache') + 1], 'false')
    const q = sql(args)
    for (const key of [
      'v_event_1772',
      'v_user_1772',
      'u.order_count',
      'u.member_progress',
      'u.total_paid_cents',
      'demo-1',
      'demo-2',
      'count(DISTINCT CAST(l.ts AS DATE))',
      '"$part_event" = \'login\'',
      '"#event_name" = \'login\'',
    ]) {
      assert.ok(q.includes(key), key)
    }
    assert.doesNotMatch(q, /allowed|email|phone/i)
    return response(['1', '1', '0', '62.5', '1000.0', '0', '0', null], zero)
  })
  assert.deepEqual(values.get('demo-1')?.values, { login_count_30d: 0, active_days_30d: 0 })
  assert.deepEqual(values.get('demo-2')?.values, {
    order_count: 0,
    member_progress: 62.5,
    total_paid_cents: 1000,
    login_count_30d: 0,
    active_days_30d: 0,
  })
  assert.equal(values.get('demo-1')?.historical, false)
})

test('1772 feature replay uses [asOf minus 30 days, asOf) in UTC+8 and never reads the current profile', async () => {
  const result = await readTaFeatures(
    allow,
    async (args) => {
      const q = sql(args)
      assert.match(q, /"\$part_date" BETWEEN '2025-11-25' AND '2025-12-25'/)
      assert.match(q, /"#event_time" >= TIMESTAMP '2025-11-25 15:38:00.696'/)
      assert.match(q, /"#event_time" < TIMESTAMP '2025-12-25 15:38:00.696'/)
      assert.doesNotMatch(q, /order_count|member_progress|total_paid_cents/)
      return response(
        [0, 1, null, null, null, 1, 1, String(asOf - 30 * day)],
        [1, 1, null, null, null, 401, 31, asOf - 1],
      )
    },
    { asOf },
  )
  assert.deepEqual(result.get('demo-1'), {
    historical: true,
    asOf,
    values: { login_count_30d: 1, active_days_30d: 1, days_since_login: 30 },
  })
  assert.deepEqual(result.get('demo-2')?.values, {
    login_count_30d: 300,
    active_days_30d: 31,
    days_since_login: 0,
  })
  await readTaFeatures(
    allow,
    async (args) => {
      assert.match(sql(args), /"\$part_date" BETWEEN '2025-11-25' AND '2025-12-24'/)
      assert.doesNotMatch(sql(args), /demo-1/)
      return response(zero)
    },
    { asOf: Date.parse('2025-12-25T00:00:00+08:00'), players: ['demo-2'] },
  )
})

test('1772 rejects user, scope or cutoff errors before dispatching a query', async (t) => {
  let requests = 0
  const send = async () => {
    requests++
    return response(zero)
  }
  for (const id of ["unsafe' OR 1=1 --", '', 'abc\n', 'x'.repeat(101)]) {
    await assert.rejects(readTaFeatures(new Set([id]), send), /TA_ACCOUNT_DENIED/)
  }
  const ids = Array.from({ length: 100 }, (_, i) => 'user' + i)
  await assert.rejects(
    readTaFeatures(new Set(ids), send, { players: [...ids, 'out-of-scope'] }),
    /TA_ACCOUNT_DENIED/,
  )
  await assert.rejects(
    readTaFeatures(allow, send, { players: ['demo-1', 'demo-1'] }),
    /TA_FEATURE_DUPLICATE/,
  )
  for (const ts of [NaN, 0, asOf + 0.1, Date.now() + day]) {
    await assert.rejects(readTaFeatures(allow, send, { asOf: ts }), /TA_FEATURE_TIME/)
  }
  await assert.rejects(
    refreshTaFeatures(memory(t, 'test'), allow, send, { asOf }),
    /TA_FEATURE_REPLAY_ONLY/,
  )
  assert.equal(requests, 0)
})

test('1772 rejects unknown identities, partial rows, inconsistent aggregates and leakage', async () => {
  const single = new Set(['demo-1'])
  for (const row of [
    { has_more: true },
    { returned_rows: 0 },
    { rows: [] },
    { rows: [zero, zero] },
    ...[
      [1, 1, null, null, null, 0, 0, null],
      [0, 0, null, null, null, 0, 0, null],
      [0, 2, null, null, null, 0, 0, null],
      [0, 1, 0, null, null, 0, 0, null],
      [0, 1, null, null, null, null, 0, null],
      [0, 1, null, null, null, 1, 0, asOf - 1],
      [0, 1, null, null, null, 1, 2, asOf - 1],
      [0, 1, null, null, null, 0, 0, asOf - 1],
      [0, 1, null, null, null, 1, 1, null],
      [0, 1, null, null, null, 1, 1, asOf],
      [0, 1, null, null, null, 1, 1, asOf - 30 * day - 1],
      [0, 1, null, null, null, 2, 2, asOf - 30 * day],
      [0, 1, null, null, null, 0, 0, null, true],
    ].map((r) => ({ rows: [r] })),
  ]) {
    await assert.rejects(
      readTaFeatures(single, async () => ({ ...response(zero), ...row }), { asOf }),
      /TA_FEATURE_/,
    )
  }
  await assert.rejects(
    readTaFeatures(allow, async () => response(zero, zero)),
    /TA_FEATURE_ROW/,
  )
  for (const bad of [-1, '', false, {}, 101, 'not a number']) {
    await assert.rejects(
      readTaFeatures(single, async () => response([0, 1, 1, bad, 20, 0, 0, null])),
      /TA_FEATURE_INCOMPLETE/,
    )
  }
})

test('all 1772 pages commit atomically, refresh failures and out-of-order reads preserve the latest valid cache', async (t) => {
  const s = memory(t)
  const ids = new Set(Array.from({ length: 101 }, (_, i) => 'user' + i))
  const page = Array.from(ids, (_, i) => [i, 1, null, null, null, 1, 1, asOf - day])
  const first = async () => response(...page.slice(0, 100).reverse())
  const changing = new Set(ids)
  await assert.rejects(
    refreshTaFeatures(
      s,
      changing,
      async () => {
        assert.equal(changing.delete('user100'), true)
        return first()
      },
      { asOf },
    ),
    /TA_ACCOUNT_DENIED/,
  )
  assert.equal(s.all('meta').length, 0)
  let calls = 0
  await refreshTaFeatures(
    s,
    ids,
    async (args) => {
      if (++calls === 1) return first()
      assert.match(sql(args), /\(100, 'user100'\)/)
      return response(page[100])
    },
    { asOf },
  )
  assert.equal(calls, 2)
  assert.equal(s.all('meta').length, 101)
  assert.equal(cachedTaFeatures(s, 'user100', ids, asOf)?.values.days_since_login, 1)
  calls = 0
  await assert.rejects(
    refreshTaFeatures(
      s,
      ids,
      async () => {
        if (++calls === 1) return first()
        throw Error('offline')
      },
      { asOf: asOf + 100 },
    ),
  )
  assert.equal(calls, 2)
  const single = new Set(['user0'])
  await refreshTaFeatures(s, single, async () => response(zero), { asOf: asOf - 1 })
  assert.equal(cachedTaFeatures(s, 'user0', ids, asOf + 100)?.asOf, asOf)
  assert.equal(cachedTaFeatures(s, 'user0', new Set(), asOf), undefined)
  assert.equal(cachedTaFeatures(s, 'user0', ids, asOf - 1), undefined)
  assert.equal(cachedTaFeatures(s, 'user0', ids, asOf + hour - 1)?.values.login_count_30d, 1)
  assert.equal(cachedTaFeatures(s, 'user0', ids, asOf + hour), undefined)
})

test('cache cannot authorize actions, leak future snapshots, or return malformed values', async (t) => {
  const s = memory(t, 'test')
  const one = new Set(['demo-1'])
  const before = Date.now() - 1
  const snapshot = await refreshTaFeatures(s, one, async () => response(zero))
  assert.deepEqual(cachedTaFeatures(s, 'demo-1', one), snapshot.get('demo-1'))
  assert.equal(cachedTaFeatures(s, 'demo-1', one, before), undefined)
  const { id, scope } = s.db.prepare('SELECT id, scope FROM meta').get()!
  assert.equal(id, digest('demo-1'))
  const raw = s.get('meta', String(id), String(scope))!
  const data = JSON.parse(raw)
  for (const bad of [
    '{',
    JSON.stringify({ ...data, historical: true }),
    JSON.stringify({ ...data, values: { ...data.values, cart_allowed: true } }),
  ]) {
    s.put('meta', String(id), bad, String(scope))
    assert.equal(cachedTaFeatures(s, 'demo-1', one), undefined)
  }
})
