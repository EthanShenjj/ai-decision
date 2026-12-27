import {
  attributionStart,
  day,
  hour,
  windowHours,
  type Binding,
  type Decision,
  type EventRow,
  type Policy,
} from './domain'
import { compatible, trainable } from './history'
import type { Tables } from './store'

type Audit = NonNullable<Decision['creditAudit']>
type Round = { b: Binding; rows: Decision[] }
type Observation = {
  at: number
  ready: number
  action: string
  candidates: string[]
  weight: number
  amount?: number
  lag: number
}
type Timing = (lag: number, deliveryLag: number, priorLag?: number) => boolean
type Profile = Omit<Audit, 'withheld'> & {
  organic: Set<number>
  timing?: Map<number, Timing>
  sharedPrice?: Map<number, Timing>
}

// A first order with an explicit source is positive evidence. In the
// randomized holdout, only uncontaminated, unlinked orders are evidence of
// spontaneous payment. A rejected inference never trains its own filter.
function observe(d: Decision, events: Map<string, Tables['event']>): Observation | undefined {
  const u = d.eval.uplift
  if (!u || !trainable(d) || d.eval.touch?.count) return
  const control = d.eval.action === 'no_action'
  const latest = d.rewards.at(-1)!
  const id = latest.eventIds?.[0]
  const e = id ? events.get(id) : undefined
  if (id && (!e || !e.amount_cents || e.player_key !== d.player)) return
  if (control ? !!e?.decision_id : e?.decision_id !== d.id) return
  const start = attributionStart(d)!
  if (e && (e.occurred_at < start || e.occurred_at >= d.end)) return
  return {
    at: d.at,
    ready: Math.max(d.end, latest.at, e?.received ?? 0),
    action: d.eval.action,
    candidates: u.candidates,
    weight: 1 / u.probability,
    amount: e?.amount_cents,
    lag: e ? (e.occurred_at - start) / hour : Infinity,
  }
}

const mass = (xs: Observation[]) => xs.reduce((v, r) => v + r.weight, 0)
const ess = (xs: Observation[]) =>
  xs.length ? mass(xs) ** 2 / xs.reduce((v, r) => v + r.weight ** 2, 0) : 0

// A holdout has no delivery timestamp. Keep its delay on the decision
// clock and query the exact interval shifted by the actual delivery lag.
function delayDistribution(rows: Observation[]) {
  rows.sort((a, b) => a.lag - b.lag)
  const weight = [0],
    squares = [0]
  for (const [i, r] of rows.entries()) {
    weight.push(weight[i] + r.weight)
    squares.push(squares[i] + r.weight ** 2)
  }
  function before(t: number) {
    let l = 0,
      r = rows.length
    while (l < r) {
      const mid = (l + r) >>> 1
      if (rows[mid].lag < t) l = mid + 1
      else r = mid
    }
    return l
  }
  return (start: number, end: number) => {
    const l = before(start),
      r = before(end)
    const w = weight[r] - weight[l]
    return {
      mass: w,
      share: w / weight[rows.length],
      n: w ? w ** 2 / (squares[r] - squares[l]) : 0,
    }
  }
}

function group(rows: Observation[]) {
  const byPrice = new Map<number, Observation[]>()
  for (const r of rows) {
    const bucket = byPrice.get(r.amount!) ?? []
    bucket.push(r)
    byPrice.set(r.amount!, bucket)
  }
  return byPrice
}

// V2.8.0: a shared price is not evidence for or against a channel. Only
// learn its timing if both groups have repeated independent observations.
function timings(
  linked: Observation[],
  paid: Observation[],
  duration: number,
  horizon: number,
  balanced: boolean,
) {
  const timing = new Map<number, Timing>()
  const controls = group(paid)
  for (const [amount, tagged] of group(linked)) {
    const natural = controls.get(amount)
    const essTagged = ess(tagged)
    if (!natural || ess(natural) < 20 || essTagged < 30) continue
    const direct = delayDistribution(tagged)
    const background = delayDistribution(natural)
    const width = duration / 12
    const bands = Array.from({ length: 12 }, (_, i) => direct(i * width, (i + 1) * width))
    timing.set(amount, (lag, deliveryLag, priorLag) => {
      const current = Math.min(11, Math.floor(lag / width))
      // Two unanswered, overlapping exposures on the same channel can
      // both explain the untagged order. Never transfer it to the older
      // touch based on timing alone.
      if (priorLag !== undefined && priorLag > lag && priorLag < duration) {
        const prior = bands[Math.min(11, Math.floor(priorLag / width))]
        if (prior.n >= 3 && prior.share >= 0.5 * bands[current].share) return true
      }
      // V2.9.5: two unanswered touches in the last day can confound even
      // an order just outside the older channel's response window. Require
      // observed same-price organic payments *around the order* on the
      // decision clock. Never extend the older window or transfer the bill.
      if (balanced && priorLag !== undefined) {
        const age = priorLag - lag - deliveryLag
        const at = deliveryLag + lag
        if (age > 0 && age <= day / hour && at < horizon) {
          const from = Math.max(0, lag - width)
          const to = Math.min(duration, lag + width, horizon - deliveryLag)
          const nearby = background(deliveryLag + from, deliveryLag + to)
          // Compare the same observable interval on both clocks. A repeated
          // exposure by itself cannot veto a strong direct response peak.
          const response = direct(from, to)
          if (nearby.n >= 4 && nearby.share >= response.share) return true
        }
      }
      // Screen at most one interval, covering <=6% of tagged delay mass.
      // Require local holdout support, not just a weak response interval.
      // Keep the calibrated V2.8.0 test for a single exposure. The
      // repeated-contact check above is independent of this fallback.
      let strongest = 1.75,
        selected = -1
      for (const [i, band] of bands.entries()) {
        if (band.share > 0.06) continue
        const end = deliveryLag + (i + 1) * width
        if (end > horizon) continue
        const organic = background(deliveryLag + i * width, end)
        if (organic.n < 4 || organic.mass < band.mass) continue
        const ratio = organic.share / Math.max(band.share, 1 / essTagged)
        if (ratio > strongest) {
          strongest = ratio
          selected = i
        }
      }
      return current === selected
    })
  }
  return timing
}

// V2.9.8: screen shared prices using the same clocks for the tagged
// responses and the organic reference. Within the learned window at most
// 5% of the historical tagged mass can be screened by interval ranking.
// Repeated touches and the original tail check are separate safeguards.
function sharedPriceTimings(
  linked: Observation[],
  paid: Observation[],
  duration: number,
  horizon: number,
  cutoff: number,
) {
  const timing = new Map<number, Timing>()
  const controls = group(paid)
  for (const [amount, tagged] of group(linked)) {
    const natural = controls.get(amount)
    const support = ess(tagged)
    if (!natural || support < 30 || ess(natural) < 20) continue
    const direct = delayDistribution(tagged)
    const background = delayDistribution(natural)
    const count = Math.max(8, Math.min(24, Math.floor(Math.sqrt(support))))
    const width = duration / count
    const bands = Array.from({ length: count }, (_, i) => direct(i * width, (i + 1) * width))
    timing.set(amount, (lag, deliveryLag, priorLag) => {
      const at = deliveryLag + lag
      if (lag < 0 || lag >= duration || deliveryLag < 0) return false
      // A price shared with organic purchases does not invalidate the
      // earlier learned cutoff. Reopen a late interval only if several
      // independently linked orders support this delay and the matching
      // holdout interval has little background traffic.
      if (lag >= cutoff) {
        const from = Math.max(cutoff, lag - width)
        const to = Math.min(duration, lag + width)
        if (deliveryLag + to > horizon) return true
        const late = direct(from, to)
        const organic = background(deliveryLag + from, deliveryLag + to)
        if (late.n < 3 || organic.n >= 3 || organic.mass >= late.mass) return true
      }
      if (at >= horizon) return false
      // Isolated responses cannot calibrate the effect of a recent
      // unanswered repeat. Check the older touch and the organic clock
      // separately. Neither can extend the contractual window.
      if (priorLag != null && priorLag > at) {
        const from = Math.max(0, lag - width)
        const to = Math.min(lag + width, duration, horizon - deliveryLag)
        const holdout = background(deliveryLag + from, deliveryLag + to)
        const response = direct(from, to)
        if (priorLag < duration) {
          const older = direct(Math.max(0, priorLag - width), Math.min(duration, priorLag + width))
          if (older.n >= 3 && older.share >= 0.5 * response.share) return true
        }
        if (priorLag - at <= day / hour && holdout.n >= 4 && holdout.share >= 0.5 * response.share)
          return true
      }
      const ranked: { index: number; risk: number; ratio: number }[] = []
      for (const [index, band] of bands.entries()) {
        // Empty training bins still consume a one-observation allowance.
        const risk = Math.max(1 / support, band.share)
        if (risk > 0.05) continue
        const end = deliveryLag + (index + 1) * width
        if (end > horizon) continue
        const alternative = background(deliveryLag + index * width, end)
        if (alternative.n < 4 || alternative.mass < band.mass) continue
        const ratio = alternative.share / risk
        if (ratio >= 1.75) ranked.push({ index, risk, ratio })
      }
      ranked.sort((a, b) => b.ratio - a.ratio || a.index - b.index)
      let remaining = 0.05
      for (const r of ranked) {
        if (r.risk > remaining + 1e-12) continue
        if (r.index === Math.floor(lag / width)) return true
        remaining -= r.risk
      }
      return false
    })
  }
  return timing
}

// Compare price distributions conditional on payment. Repeated fixed
// prices can identify a recurring purchase. Unique amounts cannot.
function prices(rows: Observation[]) {
  const counts = new Map<number, number>()
  for (const r of rows) counts.set(r.amount!, (counts.get(r.amount!) ?? 0) + r.weight)
  const n = ess(rows)
  const total = mass(rows)
  return {
    counts,
    bound(amount: number, sign: number) {
      const p = (counts.get(amount) ?? 0) / total
      const z = 1.96
      const k = (z * z) / n
      return (p + k / 2 + sign * z * Math.sqrt((p * (1 - p) + k / 4) / n)) / (1 + k)
    },
  }
}

type Batch = { version: number; observations: Observation[]; previous?: Batch }
type History = { epoch: number; latest: Batch }

function fit(p: Policy, action: string, cutoff: number, history: History): Profile | undefined {
  const cap = windowHours(p, action)
  const linked: Observation[] = []
  const controls: Observation[] = []
  let batch: Batch | undefined = history.latest
  while (batch && batch.version >= history.epoch) {
    for (const r of batch.observations) {
      if (r.at < cutoff - 90 * day || r.ready > cutoff) continue
      if (r.action === action) linked.push(r)
      if (r.action === 'no_action' && r.candidates.includes(action)) controls.push(r)
    }
    batch = batch.previous
  }
  const minimum = Math.max(60, p.revenue!.uplift!.minSamples)
  if (ess(controls) < minimum || ess(linked) < minimum / 2) return
  const paid = controls.filter((r) => r.amount)
  const organic = new Set<number>()
  if (ess(paid) >= 20) {
    const natural = prices(paid)
    const direct = prices(linked)
    for (const amount of natural.counts.keys()) {
      if (natural.bound(amount, -1) > 2 * direct.bound(amount, 1)) organic.add(amount)
    }
  }
  // With little background payment, retain the configured horizon. Even
  // at high organic rates, cover >=95% of historical linked delay mass.
  // Round up to the next quarter hour, never beyond the contractual end.
  const background = mass(paid.filter((r) => r.lag < cap)) / mass(controls)
  let duration = cap
  if (background > 0 && windowHours(p, 'no_action') >= cap) {
    const required = mass(linked) * (1 - Math.min(0.05, background))
    let seen = 0
    for (const r of linked.sort((a, b) => a.lag - b.lag)) {
      seen += r.weight
      if (seen >= required) {
        const boundary = Math.min(cap, Math.max(1, (Math.floor(r.lag * 4) + 1) / 4))
        // A high organic rate early in the window is not evidence that
        // later unlinked orders are organic. Require repeated independent
        // control payments inside the exact interval we would suppress.
        const tail = paid.filter((c) => c.lag >= boundary && c.lag < cap)
        if (ess(tail) >= 3) duration = boundary
        break
      }
    }
  }
  const joint = p.revenue!.uplift!.v250
  const timing = joint?.intelligent
    ? timings(linked, paid, duration, windowHours(p, 'no_action'), !!joint.balanced)
    : undefined
  const sharedPrice = joint?.preciseCredit
    ? sharedPriceTimings(linked, paid, cap, windowHours(p, 'no_action'), duration)
    : undefined
  return {
    organic,
    timing,
    sharedPrice,
    windowHours: duration,
    linked: linked.length,
    controls: controls.length,
  }
}

// Snapshot before settlement mutates any rows. A batch cannot calibrate
// against its own labels, regardless of binding order or receipt order.
export function creditFilter(
  rounds: Round[],
  load: (source: string) => Tables['event'][],
  onlyBinding?: string,
) {
  const targets = rounds.filter(
    ({ b }) => b.config.revenue?.uplift?.v250?.adaptive && (!onlyBinding || onlyBinding === b.id),
  )
  if (!targets.length) return
  const selected = new Set(targets.map(({ b }) => b.config.id))
  const sources = new Map<string, Map<string, Tables['event']>>()
  const histories = new Map<string, History>()
  const latest = new Map<string, { p: Policy; batch: Batch }>()
  // Share immutable evidence between publication snapshots. A reset
  // limits traversal to its own epoch, without erasing restorable history.
  const relevant = rounds.filter(({ b }) => selected.has(b.config.id))
  for (const { b, rows } of relevant.sort((a, b) => a.b.version - b.b.version)) {
    const p = b.config
    const older = latest.get(p.id)
    const batch: Batch = { version: b.version, observations: [] }
    if (older && compatible(older.p, p)) batch.previous = older.batch
    let events = sources.get(p.source)
    for (const d of rows) {
      if (!d.rewards.length) continue
      if (!events) {
        events = new Map(load(p.source).map((e) => [e.event_id, e]))
        sources.set(p.source, events)
      }
      const value = observe(d, events)
      if (value) batch.observations.push(value)
    }
    latest.set(p.id, { p, batch })
    histories.set(b.id, { epoch: b.learningEpoch ?? 1, latest: batch })
  }
  const cache = new Map<string, Profile | undefined>()
  return (d: Decision, p: Policy, payments: EventRow[]): Audit | undefined => {
    const history = histories.get(d.binding)
    if (!history || d.eval.action === 'no_action' || !payments.length) return
    // Pin a settled audit across retries and later corrections to the
    // calibration set. New orders reopen the original coverage review.
    const previous = d.rewards.at(-1)
    if (
      previous?.eventIds?.length === payments.length &&
      payments.every((e, i) => e.event_id === previous.eventIds![i])
    )
      return d.creditAudit
    const cutoff = Math.floor((d.at + 8 * hour) / day) * day - 8 * hour
    const key = [d.binding, d.eval.action, cutoff].join('|')
    if (!cache.has(key)) cache.set(key, fit(p, d.eval.action, cutoff, history))
    const profile = cache.get(key)
    if (!profile) return
    const { organic, timing, sharedPrice, ...summary } = profile
    const withheld: Audit['withheld'] = []
    const start = attributionStart(d)!
    const end = start + profile.windowHours * hour
    const touch = d.eval.touch
    const channel = p.actions.find((a) => a.id === d.eval.action)?.channel ?? d.eval.action
    const prior = touch && touch.asOf <= d.at ? touch.channels[channel] : undefined
    const previousAt = prior && !prior.responses && prior.lastAt < d.at ? prior.lastAt : undefined
    for (const e of payments) {
      if (e.decision_id || !e.amount_cents) continue
      const calibrated = sharedPrice?.get(e.amount_cents)
      if (organic.has(e.amount_cents)) withheld.push({ event: e.event_id, reason: 'organic' })
      else if (!calibrated && e.occurred_at >= end) withheld.push({ event: e.event_id, reason: 'late' })
      else if (
        e.occurred_at >= start &&
        (calibrated ?? timing?.get(e.amount_cents))?.(
          (e.occurred_at - start) / hour,
          (start - d.at) / hour,
          previousAt === undefined ? undefined : (e.occurred_at - previousAt) / hour,
        )
      ) {
        withheld.push({ event: e.event_id, reason: 'organic' })
        summary.ambiguousTiming = (summary.ambiguousTiming ?? 0) + 1
      }
      if (calibrated) summary.windowHours = windowHours(p, d.eval.action)
    }
    return { ...summary, withheld }
  }
}
