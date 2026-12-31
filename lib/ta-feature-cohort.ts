import { z } from 'zod'
import { check, day } from './domain'
import type { Command } from './ta'

// Frozen, anonymous reference population for the 1772 replay only. No account
// leaves TA and no current profile value may become an input to this replay.
const cutoff = Date.parse('2026-12-25T17:00:00+08:00')
const end = cutoff + 3 * day
export const followupAt = end + 30 * 60_000
export const referenceCohort = `WITH history AS (
  SELECT "#user_id" AS uid, "#event_time" AS ts
  FROM "hive"."ta"."v_event_1772"
  WHERE "$part_date" BETWEEN '2026-11-25' AND '2026-12-28'
    AND "$part_event" = 'login' AND "#event_name" = 'login'
    AND "#event_time" >= TIMESTAMP '2026-11-25 17:00:00'
    AND "#event_time" < TIMESTAMP '2026-12-28 17:00:00'
), users AS (
  SELECT "#user_id" AS uid, "#account_id" AS aid, is_demo_user,
    count(*) OVER (PARTITION BY "#account_id") AS account_rows,
    count(*) OVER (PARTITION BY "#user_id") AS user_rows
  FROM "hive"."ta"."v_user_1772"
), activity AS (
  SELECT uid,
    least(300, count_if(ts < TIMESTAMP '2026-12-25 17:00:00')) AS login_count_30d,
    count(DISTINCT IF(ts < TIMESTAMP '2026-12-25 17:00:00', CAST(ts AS DATE), NULL)) AS active_days_30d,
    CAST(floor(date_diff('millisecond', max(IF(ts < TIMESTAMP '2026-12-25 17:00:00', ts, NULL)),
      TIMESTAMP '2026-12-25 17:00:00') / 8.64e7) AS bigint) AS days_since_login,
    IF(count_if(ts >= TIMESTAMP '2026-12-25 17:00:00') > 0, 1, 0) AS hit
  FROM history
  GROUP BY uid
  HAVING count_if(ts < TIMESTAMP '2026-12-18 00:00:00') > 0
    AND count_if(ts >= TIMESTAMP '2026-12-18 00:00:00' AND ts < TIMESTAMP '2026-12-25 17:00:00') = 0
), eligible AS (
  SELECT uid, login_count_30d, active_days_30d, days_since_login, hit, count(*) OVER () AS cohort_total
  FROM activity JOIN users USING (uid)
  WHERE account_rows = 1 AND user_rows = 1 AND length(trim(aid)) > 0
    AND NOT coalesce(is_demo_user, false)
)`
const sql = `${referenceCohort}, heartbeat AS (
  SELECT date_diff('millisecond', TIMESTAMP '1970-01-01 08:00:00', max("#event_time")) AS watermark_ms
  FROM "hive"."ta"."v_event_1772"
  WHERE "$part_date" BETWEEN '2026-12-28' AND '2026-12-29'
    AND "$part_event" = 'login' AND "#event_name" = 'login'
    AND "#event_time" >= TIMESTAMP '2026-12-28 17:00:00'
    AND "#event_time" < TIMESTAMP '2026-12-29 17:00:00'
)
SELECT login_count_30d, active_days_30d, days_since_login, hit, count(*) AS n, cohort_total, watermark_ms
FROM eligible CROSS JOIN heartbeat
GROUP BY login_count_30d, active_days_30d, days_since_login, hit, cohort_total, watermark_ms
ORDER BY 1, 2, 3, 4`

// A new silent cohort 30 min after the first window closes. A login on
// Dec 18–20 explicitly disqualifies this account from the first population.
// Do not query outcomes for the new users, only their pre-decision features.
const followupSql = `WITH logins AS (
 SELECT "#user_id" AS uid, "#event_time" AS ts
 FROM "hive"."ta"."v_event_1772"
 WHERE "$part_date" BETWEEN '2026-11-28' AND '2026-12-29'
 AND "$part_event" = 'login' AND "#event_name" = 'login'
 AND "#event_time" >= TIMESTAMP '2026-11-28 17:30:00'
 AND "#event_time" < TIMESTAMP '2026-12-29 00:05:00'
), users AS (
 SELECT "#user_id" AS uid, "#account_id" AS aid, is_demo_user,
 count(*) OVER (PARTITION BY "#account_id") AS account_rows,
 count(*) OVER (PARTITION BY "#user_id") AS user_rows
 FROM "hive"."ta"."v_user_1772"
), activity AS (
 SELECT uid, least(300,count(*)) AS logins30,
 count(DISTINCT CAST(ts AS DATE)) AS active30,
 CAST(floor(date_diff('millisecond',max(ts),TIMESTAMP '2026-12-28 17:30:00')/8.64e7) AS bigint) AS age
 FROM logins WHERE ts < TIMESTAMP '2026-12-28 17:30:00'
 GROUP BY uid
 HAVING max(ts) >= TIMESTAMP '2026-12-18 00:00:00'
 AND max(ts) < TIMESTAMP '2026-12-21 00:00:00'
), eligible AS (
 SELECT logins30, active30, age, count(*) OVER () AS total
 FROM activity JOIN users USING(uid)
 WHERE account_rows=1 AND user_rows=1 AND length(trim(aid))>0 AND NOT coalesce(is_demo_user,false)
), heartbeat AS (
 SELECT date_diff('millisecond', TIMESTAMP '1970-01-01 08:00:00',max(ts)) AS watermark FROM logins
)
SELECT logins30, active30, age, count(*) AS n, total, watermark
FROM eligible CROSS JOIN heartbeat GROUP BY logins30, active30, age, total, watermark
ORDER BY 1,2,3`

const integer = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative())
const output = z.object({
  has_more: z.literal(false),
  returned_rows: integer,
  rows: z.array(z.tuple([integer, integer, integer, integer, integer, integer, integer.nullable()])),
})

export function query1772(call: Command, sql: string) {
  return call([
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
    '1000',
    '--timeout-seconds',
    '120',
  ])
}

export async function read1772Followup(call: Command) {
  const data = output
    .extend({
      rows: z.array(z.tuple([integer, integer, integer, integer, integer, integer])),
    })
    .safeParse(await query1772(call, followupSql))
  check(
    data.success && data.data.rows.length > 0 && data.data.returned_rows === data.data.rows.length,
    'TA_FOLLOWUP_INCOMPLETE',
  )
  const rows = data.data.rows
  const [, , , , total, watermark] = rows[0]
  check(
    watermark >= followupAt && watermark < Date.parse('2026-12-29T00:05:00+08:00'),
    'TA_FOLLOWUP_WATERMARK',
  )
  check(total <= 10000 && rows.reduce((sum, r) => sum + r[3], 0) === total, 'TA_FOLLOWUP_INCOMPLETE')
  const seen = new Set<string>()
  return rows.flatMap(([login_count_30d, active_days_30d, days_since_login, n, count, latest]) => {
    const key = [login_count_30d, active_days_30d, days_since_login].join(':')
    check(
      n > 0 &&
        total === count &&
        watermark === latest &&
        login_count_30d <= 300 &&
        active_days_30d > 0 &&
        active_days_30d <= Math.min(login_count_30d, 23, 31 - days_since_login) &&
        days_since_login >= 7 &&
        days_since_login <= 10 &&
        !seen.has(key),
      'TA_FOLLOWUP_CELL',
    )
    seen.add(key)
    return Array.from({ length: n }, () => ({ login_count_30d, active_days_30d, days_since_login }))
  })
}

export async function read1772Reference(call: Command) {
  const res = output.safeParse(await query1772(call, sql))
  check(
    res.success && res.data.returned_rows === res.data.rows.length && res.data.rows.length > 0,
    'TA_REFERENCE_INCOMPLETE',
  )
  const { rows } = res.data
  const [, , , , , expected, watermark] = rows[0]
  check(watermark !== null && watermark >= end && watermark < end + day, 'TA_REFERENCE_WATERMARK')
  const seen = new Set<string>()
  let total = 0
  const cells = rows.map(
    ([login_count_30d, active_days_30d, days_since_login, flag, n, count, latest]) => {
      const id = [login_count_30d, active_days_30d, days_since_login, flag].join(':')
      check(
        n > 0 &&
          flag <= 1 &&
          login_count_30d <= 300 &&
          active_days_30d > 0 &&
          active_days_30d <= Math.min(login_count_30d, 23, 31 - days_since_login) &&
          days_since_login >= 7 &&
          days_since_login <= 30 &&
          !seen.has(id),
        'TA_REFERENCE_CELL',
      )
      check(count === expected && latest === watermark, 'TA_REFERENCE_INCONSISTENT')
      seen.add(id)
      total += n
      return { login_count_30d, active_days_30d, days_since_login, hit: flag === 1, n }
    },
  )
  check(total === expected, 'TA_REFERENCE_INCOMPLETE')
  return cells
}
