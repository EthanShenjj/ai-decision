import { z } from 'zod'
import { check, dateKey, day, hour, player } from './domain'
import type { Command } from './ta'

export type LoginWindow = { id: string; player: string; at: number; end: number }
export type LoginResult = { first: number | null; count: number; latest: number | null }
export type ReadLogins = (windows: LoginWindow[], now: number) => Promise<Map<string, LoginResult>>

// Project 1772 stores local timestamps (UTC+8). Use calendar arithmetic, not the
// machine or Trino session timezone. Only aggregate results leave the warehouse.
export function stamp(ms: number) {
  return "TIMESTAMP '" + new Date(ms + 8 * hour).toISOString().slice(0, 23).replace('T', ' ') + "'"
}
const epoch = stamp(0)
const eventTable = '"hive"."ta"."v_event_1772"'
const userTable = '"hive"."ta"."v_user_1772"'
export function loginSql(windows: LoginWindow[], now: number) {
  check(windows.length > 0 && windows.length <= 100 && Number.isSafeInteger(now), 'LOGIN_WINDOW')
  const first = Math.min(...windows.map((w) => w.at))
  const targets = windows.map((w) => {
    check(
      player.safeParse(w.id).success &&
        player.safeParse(w.player).success &&
        Number.isSafeInteger(w.at) &&
        w.at < now &&
        w.end === w.at + 3 * day,
      'LOGIN_WINDOW',
    )
    return (
      "('" + w.id + "', '" + w.player + "', " + stamp(w.at) + ', ' + stamp(Math.min(now, w.end)) + ')'
    )
  })
  const filter = `"$part_event" = 'login' AND "#event_name" = 'login'`
  // The stream maximum is a liveness guard, not proof that late events are impossible.
  return `WITH targets (decision_key, account_key, lo, hi) AS (VALUES ${targets.join(', ')}),
    logins AS (
      SELECT "#user_id" AS uid, "#event_time" AS ts FROM ${eventTable}
      WHERE "$part_date" BETWEEN '${dateKey(first)}' AND '${dateKey(Math.min(now, Math.max(...windows.map((w) => w.end))))}'
        AND ${filter}
    ), heartbeat AS (
      SELECT date_diff('millisecond', ${epoch}, max("#event_time")) AS watermark FROM ${eventTable}
      WHERE "$part_date" BETWEEN '${dateKey(now - day)}' AND '${dateKey(now)}'
        AND ${filter} AND "#event_time" < ${stamp(now)}
    )
    SELECT t.decision_key, count(DISTINCT u."#user_id"), count(e.ts),
      date_diff('millisecond', ${epoch}, min(e.ts)), max(h.watermark)
    FROM targets t CROSS JOIN heartbeat h
    LEFT JOIN ${userTable} u ON u."#account_id" = t.account_key
    LEFT JOIN logins e ON u."#user_id" = e.uid AND e.ts >= t.lo AND e.ts < t.hi
    GROUP BY t.decision_key`
}

const integer = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative())
const response = z.object({
  has_more: z.literal(false),
  returned_rows: integer,
  rows: z.array(z.tuple([z.string(), integer, integer, integer.nullable(), integer.nullable()])),
})
export function loginReader(call: Command): ReadLogins {
  return async (windows, now) => {
    const result = new Map<string, LoginResult>()
    const wanted = new Map(windows.map((w) => [w.id, w]))
    check(wanted.size === windows.length, 'DUPLICATE_DECISION')
    for (let i = 0; i < windows.length; i += 100) {
      const chunk = windows.slice(i, i + 100)
      const sql = loginSql(chunk, now)
      const data = response.safeParse(
        await call([
          'analysis',
          'adhoc',
          'run',
          '--model-type',
          'sql',
          '--definition',
          JSON.stringify({ sql }),
          '--project-id',
          '1772',
          '--host',
          'https://web-ta-demo.thinkingdata.cn',
          '--use-cache',
          'false',
          '--preview-rows',
          '100',
          '--timeout-seconds',
          '120',
        ]),
      )
      check(
        data.success &&
          data.data.rows.length === chunk.length &&
          data.data.returned_rows === chunk.length,
        'LOGIN_QUERY_INCOMPLETE',
      )
      for (const [id, users, count, first, latest] of data.data.rows) {
        const w = wanted.get(id)
        check(w && chunk.includes(w) && !result.has(id), 'LOGIN_ROW_MISMATCH')
        check(users === 1, 'LOGIN_IDENTITY_NOT_UNIQUE')
        check(
          (first === null ? count === 0 : count > 0 && first >= w.at && first < Math.min(w.end, now)) &&
            (latest === null || latest < now),
          'LOGIN_TIME_INVALID',
        )
        result.set(id, { first, count, latest })
      }
    }
    return result
  }
}
