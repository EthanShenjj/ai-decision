import { z } from 'zod'
import { check, dateKey, day, hour, player } from './domain'
import { digest, type Store } from './store'
import type { Command } from './ta'
import type { taFeatureNames } from './ta-feature-schema'

type Options = { players?: readonly string[]; asOf?: number }
export type TaFeatureSnapshot = {
  asOf: number
  historical: boolean
  values: Partial<Record<(typeof taFeatureNames)[number], number>>
}

const scope = 'ta_features_1772_v1'
const lookback = 30 * day
const batchSize = 100
const integer = z.number().int().nonnegative()
const numeric = z.union([
  z.number(),
  z
    .string()
    .regex(/^\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/)
    .transform(Number),
])
const count = numeric.pipe(integer)
const result = z.object({
  has_more: z.literal(false),
  returned_rows: count,
  rows: z.array(
    z.tuple([
      count,
      count,
      numeric.pipe(integer.max(10000)).nullable(),
      numeric.pipe(z.number().min(0).max(100)).nullable(),
      numeric.pipe(integer.max(100000000)).nullable(),
      count,
      numeric.pipe(integer.max(31)),
      count.nullable(),
    ]),
  ),
})

function stamp(at: number) {
  return "TIMESTAMP '" + new Date(at + 8 * hour).toISOString().slice(0, 23).replace('T', ' ') + "'"
}

// The user table has no point-in-time profile history. Replays join only
// the account mapping and event stream, never today's profile values.
function query(accounts: string[], offset: number, at: number, historical: boolean) {
  const rows = accounts.map((id, i) => '(' + (offset + i) + ", '" + id + "')")
  const profile = historical
    ? 'CAST(NULL AS DOUBLE), CAST(NULL AS DOUBLE), CAST(NULL AS DOUBLE)'
    : 'max(u.order_count), max(u.member_progress), max(u.total_paid_cents)'
  const start = at - lookback
  return `WITH targets (idx, account_key) AS (VALUES ${rows.join(', ')}),
    mapped (idx, matches, uid, orders, progress, paid) AS (
      SELECT t.idx, count(u."#user_id"), min(u."#user_id"), ${profile}
      FROM targets t LEFT JOIN "hive"."ta"."v_user_1772" u ON u."#account_id" = t.account_key
      GROUP BY t.idx
    ), logins AS (
      SELECT "#user_id" AS uid, "#event_time" AS ts FROM "hive"."ta"."v_event_1772"
      WHERE "$part_date" BETWEEN '${dateKey(start)}' AND '${dateKey(at - 1)}'
        AND "$part_event" = 'login' AND "#event_name" = 'login'
        AND "#event_time" >= ${stamp(start)} AND "#event_time" < ${stamp(at)}
    )
    SELECT m.idx, m.matches, m.orders, m.progress, m.paid,
      count(l.ts), count(DISTINCT CAST(l.ts AS DATE)),
      date_diff('millisecond', ${stamp(0)}, max(l.ts))
    FROM mapped m LEFT JOIN logins l ON m.uid = l.uid
    GROUP BY m.idx, m.matches, m.orders, m.progress, m.paid`
}

export async function readTaFeatures(allow: ReadonlySet<string>, call: Command, options: Options = {}) {
  const accounts = [...(options.players ?? allow)]
  check(
    allow.size && accounts.every((id) => player.safeParse(id).success && allow.has(id)),
    'TA_ACCOUNT_DENIED',
  )
  check(new Set(accounts).size === accounts.length, 'TA_FEATURE_DUPLICATE')
  const now = Date.now()
  const historical = options.asOf !== undefined
  const asOf = options.asOf === undefined ? now : options.asOf
  check(Number.isSafeInteger(asOf) && asOf >= lookback && asOf <= now, 'TA_FEATURE_TIME')
  const snapshots = new Map<string, TaFeatureSnapshot>()
  for (let i = 0; i < accounts.length; i += batchSize) {
    const chunk = accounts.slice(i, i + batchSize)
    // A caller may revoke access while an earlier page is in flight.
    check(
      chunk.every((id) => allow.has(id)),
      'TA_ACCOUNT_DENIED',
    )
    const sql = query(chunk, i, asOf, historical)
    const res = result.safeParse(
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
        String(batchSize),
        '--timeout-seconds',
        '120',
      ]),
    )
    check(
      res.success && res.data.returned_rows === chunk.length && res.data.rows.length === chunk.length,
      'TA_FEATURE_INCOMPLETE',
    )
    for (const [idx, matches, orders, progress, paid, logins, active, last] of res.data.rows) {
      const id = accounts[idx]
      check(idx >= i && idx < i + chunk.length && !snapshots.has(id), 'TA_FEATURE_ROW')
      check(matches === 1, 'TA_FEATURE_IDENTITY')
      check(!historical || (orders === null && progress === null && paid === null), 'TA_FEATURE_LEAKAGE')
      check(
        logins === 0
          ? active === 0 && last === null
          : active > 0 &&
              active <= logins &&
              last !== null &&
              last >= asOf - lookback &&
              last < asOf &&
              active <=
                Math.floor((last + 8 * hour) / day) - Math.floor((asOf - lookback + 8 * hour) / day) + 1,
        'TA_FEATURE_WINDOW',
      )
      // Keep real zeroes distinct from absent profile fields or unknown recency.
      const values: TaFeatureSnapshot['values'] = {
        login_count_30d: Math.min(300, logins),
        active_days_30d: active,
      }
      if (orders !== null) values.order_count = orders
      if (progress !== null) values.member_progress = progress
      if (paid !== null) values.total_paid_cents = paid
      if (last !== null) values.days_since_login = Math.floor((asOf - last) / day)
      snapshots.set(id, { asOf, historical, values })
    }
  }
  check(
    accounts.every((id) => allow.has(id)),
    'TA_ACCOUNT_DENIED',
  )
  return snapshots
}

const entry = z.strictObject({
  asOf: integer,
  availableAt: integer,
  historical: z.boolean(),
  values: z.strictObject({
    order_count: integer.max(10000).optional(),
    member_progress: z.number().min(0).max(100).optional(),
    total_paid_cents: integer.max(100000000).optional(),
    login_count_30d: integer.max(300),
    active_days_30d: integer.max(31),
    days_since_login: integer.max(30).optional(),
  }),
})
function cached(s: Store, id: string) {
  const raw = s.get('meta', digest(id), scope)
  if (!raw) return
  try {
    return entry.safeParse(JSON.parse(raw)).data
  } catch {
    return
  }
}

export async function refreshTaFeatures(
  s: Store,
  allow: ReadonlySet<string>,
  call: Command,
  options: Options = {},
) {
  check(options.asOf === undefined || s.env === 'simulation', 'TA_FEATURE_REPLAY_ONLY')
  // Never hold a write transaction during I/O. A partial query or a late
  // completion of an older refresh must not replace a healthy newer snapshot.
  const snapshots = await readTaFeatures(allow, call, options)
  const completed = Date.now()
  s.tx(() => {
    for (const [id, snapshot] of snapshots) {
      check(allow.has(id), 'TA_ACCOUNT_DENIED')
      const prior = cached(s, id)
      if (prior && prior.asOf > snapshot.asOf) continue
      const availableAt = snapshot.historical ? snapshot.asOf : completed
      s.put('meta', digest(id), JSON.stringify({ ...snapshot, availableAt }), scope)
    }
  })
  return snapshots
}

export function cachedTaFeatures(
  s: Store,
  id: string,
  allow: ReadonlySet<string>,
  at = s.now(),
): TaFeatureSnapshot | undefined {
  if (!allow.has(id) || !Number.isSafeInteger(at)) return
  const row = cached(s, id)
  if (!row || row.availableAt > at || row.asOf > at || at - row.asOf >= hour) return
  const { asOf, historical, values } = row
  if (
    historical &&
    (s.env !== 'simulation' ||
      values.order_count != null ||
      values.member_progress != null ||
      values.total_paid_cents != null)
  )
    return
  return { asOf, historical, values }
}
