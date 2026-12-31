import { z } from 'zod'
import { check, dateKey, day, hour, player, type Decision } from './domain'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { stamp, type LoginWindow } from './login-query'
import type { Store } from './store'
import type { Command } from './ta'
import { query1772, referenceCohort } from './ta-feature-cohort'

type Payment = { orders: number; cents: number }
type ReadPayments = (windows: LoginWindow[], now: number) => Promise<Map<string, Payment>>
const event = `"$part_event" = 'order_payment_succeeded' AND "#event_name" = 'order_payment_succeeded'`

// Warehouse timestamps are UTC+8. Replayed payment events are one order.
// A conflicting owner, currency or amount invalidates the result, including
// when an order is duplicated with different payloads across a window boundary.
function payments(lo: number, now: number) {
  return `paid AS (
    SELECT "#user_id" AS uid, "#event_time" AS ts, trim(order_id) AS oid,
      IF(currency = 'CNY' AND pay_amount >= 0 AND abs(pay_amount*100 - round(pay_amount*100)) < 0.001,
        try_cast(round(pay_amount*100) AS bigint), NULL) AS cents
    FROM "hive"."ta"."v_event_1772"
    WHERE "$part_date" BETWEEN '${dateKey(lo - day * 3)}' AND '${dateKey(now)}'
      AND ${event} AND "#event_time" < ${stamp(now)}
  ), per_user AS (
    SELECT uid, oid, min(ts) AS ts, max(ts) AS last_ts, min(cents) AS cents,
      count(*) OVER (PARTITION BY oid) AS owners,
      count(*) <> count(cents) OR min(cents) <> max(cents) AS inconsistent
    FROM paid GROUP BY uid, oid
  ), orders AS (
    SELECT uid, ts, last_ts, cents, (oid IS NULL OR length(oid)=0 OR owners<>1 OR inconsistent) AS invalid
    FROM per_user
  ), payment_stream AS (
    SELECT date_diff('millisecond', ${stamp(0)}, max("#event_time")) AS latest
    FROM "hive"."ta"."v_event_1772"
    WHERE "$part_date" BETWEEN '${dateKey(now - 2 * day)}' AND '${dateKey(now)}'
      AND ${event} AND "#event_time" < ${stamp(now)}
  )`
}
const integer = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative())
const output = z.object({
  has_more: z.literal(false),
  returned_rows: integer,
  rows: z.array(z.tuple([z.string(), integer, integer, integer, integer, integer.nullable()])),
})
export function paymentSql(rows: LoginWindow[], now: number) {
  check(rows.length > 0 && rows.length <= 100 && Number.isSafeInteger(now), 'PAYMENT_WINDOW')
  const targets = rows.map((w) => {
    check(
      player.safeParse(w.id).success &&
        player.safeParse(w.player).success &&
        Number.isSafeInteger(w.at) &&
        w.end === w.at + 3 * day &&
        w.end <= now,
      'PAYMENT_WINDOW',
    )
    return `('${w.id}', '${w.player}', ${stamp(w.at)}, ${stamp(w.end)})`
  })
  return `WITH targets(decision_key, aid, lo, hi) AS (VALUES ${targets.join(', ')}),
    identities AS (
      SELECT "#account_id" AS aid, "#user_id" AS uid,
        count(*) OVER (PARTITION BY "#user_id") AS owners
      FROM "hive"."ta"."v_user_1772"
    ), mapping AS (
      SELECT aid, min(uid) AS uid, IF(count(*)=1 AND count(uid)=1 AND max(owners)=1,1,0) AS valid
      FROM identities WHERE aid IN (SELECT aid FROM targets) GROUP BY aid
    ), ${payments(Math.min(...rows.map((w) => w.at)), now)}
    SELECT decision_key, coalesce(max(m.valid),0), count(o.ts), coalesce(sum(o.cents),0),
      count_if(o.invalid), max(latest)
    FROM targets t CROSS JOIN payment_stream
    LEFT JOIN mapping m ON m.aid=t.aid
    LEFT JOIN orders o ON m.uid=o.uid AND o.ts<t.hi AND (o.ts>=t.lo OR (o.invalid AND o.last_ts>=t.lo))
    GROUP BY decision_key`
}
function verify(
  orders: number,
  cents: number,
  invalid: number,
  latest: number | null,
  end: number,
  now: number,
) {
  check(!invalid && (orders > 0 || !cents), 'PAYMENT_INVALID_ORDER')
  check(latest != null && latest >= end && latest < now, 'PAYMENT_STREAM_INCOMPLETE')
}
export function paymentReader(call: Command): ReadPayments {
  return async (windows, now) => {
    const result = new Map<string, Payment>()
    for (let i = 0; i < windows.length; i += 100) {
      const chunk = windows.slice(i, i + 100)
      const raw = output.safeParse(await query1772(call, paymentSql(chunk, now)))
      check(
        raw.success && raw.data.returned_rows === chunk.length && raw.data.rows.length === chunk.length,
        'PAYMENT_QUERY_INCOMPLETE',
      )
      for (const [id, unique, orders, cents, invalid, latest] of raw.data.rows) {
        const w = chunk.find((r) => r.id === id)
        check(w && !result.has(id), 'PAYMENT_ROW_MISMATCH')
        check(unique === 1, 'PAYMENT_IDENTITY_NOT_UNIQUE')
        verify(orders, cents, invalid, latest, w.end, now)
        result.set(id, { orders, cents })
      }
    }
    return result
  }
}

// Historical totals are never assigned to synthetic users or split by replay arm.
export async function referencePayments(call: Command, expected: number, now: number) {
  const at = Date.parse('2026-12-25T17:00:00+08:00'),
    end = at + 3 * day
  const sql = `${referenceCohort}, ${payments(at, now)},
    totals AS (
      SELECT count(DISTINCT e.uid) AS members, count(DISTINCT o.uid) AS payers,
        count(o.ts) AS purchases, coalesce(sum(o.cents),0) AS amount, count_if(o.invalid) AS invalid
      FROM eligible e LEFT JOIN orders o ON e.uid=o.uid AND o.ts<${stamp(end)} AND (o.ts>=${stamp(at)} OR (o.invalid AND o.last_ts>=${stamp(at)}))
    )
    SELECT members, payers, purchases, amount, invalid, latest FROM totals CROSS JOIN payment_stream`
  const raw = output
    .extend({
      rows: z
        .array(z.tuple([integer, integer, integer, integer, integer, integer.nullable()]))
        .length(1),
    })
    .safeParse(await query1772(call, sql))
  check(raw.success && raw.data.returned_rows === 1, 'PAYMENT_QUERY_INCOMPLETE')
  const [members, payers, orders, revenueCents, invalid, latest] = raw.data.rows[0]
  check(
    members === expected && payers <= members && payers <= orders && !!payers === !!orders,
    'PAYMENT_COHORT_MISMATCH',
  )
  verify(orders, revenueCents, invalid, latest, end, now)
  return { payers, orders, revenueCents }
}

export async function syncExperimentRevenue(s: Store, read: ReadPayments, recheckBinding?: string) {
  check(s.env === 'test', 'PAYMENT_TEST_ONLY')
  const now = s.now()
  const due: Decision[] = []
  const confirmed = new Set<string>()
  for (const b of s.all('binding')) {
    if (
      b.demoExperiment ||
      !isCoffeebarExperiment(b.config) ||
      !(b.config.experiment?.uplift || b.config.experiment?.economics)
    )
      continue
    if (b.config.experiment?.confirmation) confirmed.add(b.id)
    for (const d of s.all('decision', b.id)) {
      const prior = d.experimentRevenue
      if (
        !d.eval.arm ||
        now < d.end + hour / 4 ||
        (prior &&
          prior.checked >= d.end + 7 * day &&
          (!confirmed.has(b.id) ||
            (b.id !== recheckBinding &&
              prior.orders != null &&
              Number.isSafeInteger(prior.orders) &&
              prior.orders >= 0)))
      )
        continue
      check(d.binding === b.id && d.end === d.at + 72 * hour, 'PAYMENT_WINDOW')
      due.push(d)
    }
  }
  // Re-read even positive windows for delayed orders. Preserve concurrent
  // feedback writes, and never show stale revenue after a failed refresh.
  try {
    const result = due.length
      ? await read(
          due.map(({ id, player, at, end }) => ({ id, player, at, end })),
          now,
        )
      : new Map<string, Payment>()
    check(result.size === due.length, 'PAYMENT_QUERY_INCOMPLETE')
    s.tx(() => {
      for (const d of due) {
        const current = s.get('decision', d.player, d.binding)
        check(
          current?.id === d.id &&
            current.at === d.at &&
            current.end === d.end &&
            current.eval.arm === d.eval.arm &&
            current.player === d.player &&
            (current.experimentRevenue?.checked ?? 0) <= now,
          'PAYMENT_STATE_CHANGED',
        )
        const payment = result.get(d.id)
        check(
          payment &&
            Number.isSafeInteger(payment.cents) &&
            payment.cents >= 0 &&
            Number.isSafeInteger(payment.orders) &&
            payment.orders >= 0 &&
            (payment.orders > 0 || payment.cents === 0),
          'PAYMENT_QUERY_INCOMPLETE',
        )
        current.experimentRevenue = {
          cents: payment.cents,
          checked: now,
          ...(confirmed.has(d.binding) && { orders: payment.orders }),
        }
        s.put('decision', d.player, current, d.binding)
      }
    })
    return { queried: due.length, checked: now }
  } catch (e) {
    s.tx(() => {
      for (const d of due) {
        const current = s.get('decision', d.player, d.binding)
        if (
          current?.id === d.id &&
          current.experimentRevenue &&
          current.experimentRevenue.checked <= now
        ) {
          delete current.experimentRevenue
          s.put('decision', d.player, current, d.binding)
        }
      }
    })
    throw e
  }
}
