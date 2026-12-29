import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day } from '../lib/domain'
import { read1772Reference } from '../lib/ta-feature-cohort'

const end = Date.parse('2026-12-28T17:00:00+08:00')
const row = [8, 4, 9, 0, 3, 3, end]
const response = (...rows: unknown[][]) => ({ has_more: false, returned_rows: rows.length, rows })

test('1772 reference exports only anonymous cells, with quiet days and outcomes separate from prior features', async () => {
  const cells = await read1772Reference(async (args) => {
    assert.deepEqual(args.slice(0, 5), ['analysis', 'adhoc', 'run', '--model-type', 'sql'])
    for (const [key, value] of Object.entries({
      '--project-id': '1772',
      '--host': 'https://web-ta-demo.thinkingdata.cn',
      '--use-cache': 'false',
    }))
      assert.equal(args[args.indexOf(key) + 1], value)
    const sql: string = JSON.parse(args[args.indexOf('--definition') + 1]).sql
    assert.doesNotMatch(sql, /member_progress|order_count|total_paid_cents|email|phone/)
    for (const fragment of [
      '"$part_event" = \'login\' AND "#event_name" = \'login\'',
      '"#event_time" >= TIMESTAMP \'2026-11-25 17:00:00\'',
      '"#event_time" < TIMESTAMP \'2026-12-28 17:00:00\'',
      "ts >= TIMESTAMP '2026-12-18 00:00:00' AND ts < TIMESTAMP '2026-12-25 17:00:00'",
      "count_if(ts >= TIMESTAMP '2026-12-25 17:00:00')",
      "count(DISTINCT IF(ts < TIMESTAMP '2026-12-25 17:00:00'",
      "max(IF(ts < TIMESTAMP '2026-12-25 17:00:00'",
      'account_rows = 1 AND user_rows = 1 AND length(trim(aid)) > 0',
      'NOT coalesce(is_demo_user, false)',
    ])
      assert.ok(sql.includes(fragment), fragment)
    assert.doesNotMatch(
      sql.slice(sql.lastIndexOf('SELECT')),
      /\b(?:uid|aid|is_demo_user)\b|#account_id|#user_id/,
    )
    return response(
      [8, 4, 9, 0, 1, 5, end],
      ['8', '4', '9', '1', '2', '5', String(end)],
      [1, 1, 30, 0, 2, 5, end],
    )
  })
  assert.deepEqual(cells, [
    { login_count_30d: 8, active_days_30d: 4, days_since_login: 9, hit: false, n: 1 },
    { login_count_30d: 8, active_days_30d: 4, days_since_login: 9, hit: true, n: 2 },
    { login_count_30d: 1, active_days_30d: 1, days_since_login: 30, hit: false, n: 2 },
  ])
})

test('1772 reference rejects missing counts, duplicated cells, invalid recency and stale watermarks', async () => {
  for (const payload of [
    response(),
    { ...response(row), has_more: true },
    { ...response(row), returned_rows: 2 },
    response([8, 4, 9, 0, 2, 3, end]),
    response([8, 4, 9, 0, 1, 3, end], [8, 4, 9, 0, 2, 3, end]),
    response([8, 4, 9, 0, 1, 3, end], [8, 4, 9, 1, 2, 4, end]),
    response([8, 4, 9, 0, 1, 3, end], [8, 4, 9, 1, 2, 3, end + 1]),
    ...[null, end - 1, end + day].map((ms) => response([...row.slice(0, -1), ms])),
    ...[
      [5, 6, 10, 1],
      [0, 0, 7, 0],
      [1, 1, 6, 0],
      [1, 1, 31, 1],
      [2, 2, 30, 1],
      [1, 1, 8, 2],
    ].map((values) => response([...values, 1, 1, end])),
    response([...row, 'account']),
  ])
    await assert.rejects(
      read1772Reference(async () => payload),
      /TA_REFERENCE_/,
    )
})
