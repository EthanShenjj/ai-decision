import { attributionStart, day, hour, isEffective, type Decision, type Policy } from './domain'
import type { HourlyProtection } from './hourly-v270'
import { validAssignment } from './uplift'

type EventReader = (
  id: string,
) => { occurred_at: number; received: number; amount_cents?: number } | undefined
type Cohort = {
  end: number
  n: number
  failed: number
  delivered: number
  observed: number
  paid: number
  opening?: boolean
}

// V2.9.9. Only inspect closed, adjacent cohorts. One start per local
// business day (the first nonempty bucket) gets the opening threshold as
// evidence accumulates for up to six hours. Other rolling starts require
// stronger evidence. Neither threshold is a bound on the false alarm rate.
function earlySignal(
  recent: Cohort[],
  index: number,
  consumed: number,
  n: number,
  baseline: number,
  now: number,
): HourlyProtection[string] | undefined {
  const last = recent[index]
  if (last.n >= 60) return
  const expires = last.end + day
  // Discount uncertainty in the historical rate before testing a collapse
  // to one eighth of it. The numerator only uses first-hour receipts.
  const healthy = Math.min(0.99, baseline - Math.sqrt((baseline * (1 - baseline)) / Math.max(n, 1)))
  const collapsed = healthy / 8
  let size = 0,
    paid = 0,
    failed = 0,
    covered = true
  for (const hours of [1, 2, 3, 4, 5, 6] as const) {
    const c = recent[index + 1 - hours]
    if (!c || c.end <= consumed || last.end - c.end !== (hours - 1) * hour) break
    size += c.n
    paid += c.paid
    failed += c.failed
    covered &&= c.observed === c.n
    const details = { from: now, expires, n: size, hours, early: true as const }
    if (size >= 8 && failed / size >= 0.65) {
      // Invert the one-sided Wilson score test at the 65% failure limit.
      // All pending receipts count as successes in this worst case.
      const excess = failed - 0.65 * size
      if (excess >= 1.645 * Math.sqrt(size * 0.65 * 0.35))
        return { ...details, reason: 'execution', rate: failed / size }
    }
    if (!covered || n < 240 || baseline < 0.08 || size < 12 || paid >= size * baseline * 0.35) continue
    const evidence =
      paid * Math.log(collapsed / healthy) + (size - paid) * Math.log((1 - collapsed) / (1 - healthy))
    if (evidence >= Math.log(c.opening ? 20 : 1000))
      return { ...details, reason: 'payment', rate: paid / size, baseline }
  }
}

// The release decision and the window selection must use disjoint cohorts.
// Only volume selects the horizon; the outcome of the test does not. Never
// bridge a missing cohort, combine arms, or promote a coverage gap to zero.
function volumeWindow(rows: Cohort[], index: number, minEnd: number) {
  const current = rows[index]
  if (current.n >= 60) return { span: 1 as const, value: current }
  const pooled = { ...current }
  for (let i = 1; i < 6; i++) {
    const prior = rows[index - i]
    if (!prior || prior.end <= minEnd || current.end - prior.end !== i * hour) break
    pooled.n += prior.n
    pooled.failed += prior.failed
    pooled.delivered += prior.delivered
    pooled.observed += prior.observed
    pooled.paid += prior.paid
    if ((i === 2 || i === 5) && pooled.n >= 60)
      return { span: i === 2 ? (3 as const) : (6 as const), value: pooled }
  }
}

// Credit can be withheld for an organic purchase. Watch actual payments on
// the assigned arm, never the credit decision, final revenue or future label.
function paidEarly(d: Decision, start: number, now: number, read?: EventReader) {
  const end = start + hour
  if (
    now < end ||
    end > d.end ||
    !d.revenue ||
    d.revenue.missing ||
    d.ambiguous ||
    d.conflict ||
    d.attribution?.method === 'assisted' ||
    d.gaps.some(([from, to]) => from < end && to > start)
  )
    return
  if (d.revenue.amountCents === 0) return 0
  if (d.revenue.eventIds.length === 1 && d.eventAt != null && d.eventReceived != null) {
    if (d.eventReceived > now || d.eventAt < start) return
    return Number(d.eventAt < end)
  }
  if (!d.revenue.eventIds.length) return
  for (const id of d.revenue.eventIds) {
    const e = read?.(id)
    if (!e || e.received > now || e.amount_cents == null) return
    if (e.amount_cents > 0 && start <= e.occurred_at && e.occurred_at < end) return 1
  }
  return 0
}

// Transient overlay derived from the local learning epoch on each settlement.
// Never synthesize a reward or modify a decision, even when a signal expires.
export function hourlyProtection(
  p: Policy,
  rounds: { rows: Decision[] }[],
  now: number,
  previous?: HourlyProtection,
  read?: EventReader,
) {
  if (!p.revenue?.uplift?.v250?.responsive) return
  const adaptive = !!p.revenue.uplift.v250.balanced
  const earlyGuard = !!p.revenue.uplift.v250.earlyGuard
  const actions = new Map<string, Map<number, Cohort>>()
  const boundary = Math.floor(now / hour) * hour
  for (const { rows } of rounds) {
    for (const d of rows) {
      if (d.at >= boundary || d.at < boundary - 15 * day || !isEffective(d)) continue
      const { action, blocked, uplift } = d.eval
      if (blocked || action === 'no_action' || !uplift || !validAssignment(uplift, action)) continue
      if (!actions.has(action)) actions.set(action, new Map())
      const groups = actions.get(action)!
      const end = (Math.floor(d.at / hour) + 1) * hour
      if (!groups.has(end)) groups.set(end, { end, n: 0, failed: 0, delivered: 0, observed: 0, paid: 0 })
      const c = groups.get(end)!
      c.n++
      // Pending receipts remain in the denominator. Even if every pending
      // assignment succeeds, the explicit terminal failures still stand.
      const terminal = d.executions?.find(
        (e) => e.delivery !== 'sent' && e.at <= now && e.received <= now,
      )
      if (terminal?.delivery === 'delivered') c.delivered++
      else if (terminal) c.failed++
      const start = attributionStart(d)
      if (start == null) continue
      const early = paidEarly(d, start, now, read)
      if (early != null) {
        c.observed++
        c.paid += early
      }
    }
  }
  const result: HourlyProtection = {}
  for (const [action, groups] of actions) {
    let n = 0,
      paid = 0
    const recent: Cohort[] = []
    const opening = new Map<number, number>()
    for (const c of groups.values()) {
      if (earlyGuard) {
        const date = Math.floor((c.end - 1 + 8 * hour) / day)
        opening.set(date, Math.min(opening.get(date) ?? Infinity, c.end))
      }
      // Preserve all six buckets until the last eligible trigger expires.
      if (c.end > boundary - day - (adaptive ? 5 * hour : 0)) recent.push(c)
      else if (c.observed === c.n) {
        n += c.n
        paid += c.paid
      }
    }
    // Compare like-for-like first-hour payments against the preceding 14
    // days. Do not mix the last 24 hours into the reference during an outage.
    const baseline = n ? paid / n : 0
    let alert: HourlyProtection[string] | undefined
    let probes = 0,
      good = 0
    let consumed = -Infinity
    recent.sort((a, b) => a.end - b.end)
    if (earlyGuard)
      for (const c of recent) c.opening = c.end === opening.get(Math.floor((c.end - 1 + 8 * hour) / day))
    for (const [index, single] of recent.entries()) {
      if (single.end <= boundary - day) continue
      const window = adaptive ? volumeWindow(recent, index, consumed) : undefined
      const c = window?.value ?? single
      const failure = c.failed / c.n
      const rate = c.paid / c.n
      const complete = c.observed === c.n
      const se = Math.sqrt(baseline * (1 - baseline) * (1 / c.n + 1 / Math.max(n, 1)))
      const early =
        earlyGuard && !alert ? earlySignal(recent, index, consumed, n, baseline, now) : undefined
      if (c.n >= 60 && failure >= 0.65) {
        alert = { reason: 'execution', from: now, expires: c.end + day, n: c.n, rate: failure }
      } else if (
        complete &&
        c.n >= 60 &&
        n >= 240 &&
        baseline >= 0.08 &&
        rate < baseline * 0.35 &&
        baseline - rate >= 4 * se
      ) {
        alert = { reason: 'payment', from: now, expires: c.end + day, n: c.n, rate, baseline }
      } else if (early) {
        alert = early
        consumed = single.end
      } else if (alert) {
        // Small random probes can clear a stop before its hard expiry.
        const delivery = alert.reason === 'execution'
        if (!delivery && single.observed !== single.n) continue
        probes += single.n
        good += delivery ? single.delivered : single.paid
        if (probes >= 16 && good >= probes * (delivery ? 0.85 : baseline * 0.75)) {
          alert = undefined
          consumed = single.end
        }
        continue
      }
      if (alert && window && !alert.early) {
        alert.hours = window.span
        consumed = single.end
      }
      probes = good = 0
    }
    if (alert) {
      const old = previous?.[action]
      if (old?.reason === alert.reason && old.expires === alert.expires) alert.from = old.from
      result[action] = alert
    }
  }
  return Object.keys(result).length ? result : undefined
}
