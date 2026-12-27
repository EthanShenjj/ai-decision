import { day, windowHours, type Binding, type Decision, type Interval, type Policy } from './domain'
import { financials } from './profit'
import type { Store, Tables } from './store'
import type { Ledger } from './ledger-v295'

// Future value is assignment-level, not another attribution claim. Subtract
// itemized costs on subsequent purchases only. The original contact, channel
// and short-window payment costs were already charged at settlement.
export function futureReader(s: Store, b: Binding, now: number, horizon = 90, ledger?: Ledger) {
  const p = b.config
  const periods = s
    .all('receipt', p.source)
    .filter(
      (r) =>
        r.population_id === p.population &&
        r.event_name === p.event &&
        r.at <= now &&
        r.is_complete &&
        !r.errors.length,
    )
    .sort((a, b) => a.coverage_start - b.coverage_start)
  const broad: Interval[] = []
  const targeted = new Map<string, Interval[]>()
  for (const r of periods) {
    let spans = broad
    if (r.decisionId) {
      spans = targeted.get(r.decisionId) ?? []
      targeted.set(r.decisionId, spans)
    }
    const last = spans.at(-1)
    if (last && last[1] >= r.coverage_start) last[1] = Math.max(last[1], r.coverage_end)
    else spans.push([r.coverage_start, r.coverage_end])
  }
  const byPlayer = new Map<string, Tables['event'][]>()
  if (periods.length) {
    for (const e of s.all('event', p.source)) {
      if (e.population !== p.population || e.event_name !== p.event || e.received > now) continue
      if (!byPlayer.has(e.player_key)) byPlayer.set(e.player_key, [])
      byPlayer.get(e.player_key)!.push(e)
    }
  }
  return (d: Decision) => {
    const through = d.at + horizon * day
    if (through > now || d.end >= through) return
    let cursor = d.end
    const individual = targeted.get(d.id)
    const spans = individual ? [...broad, ...individual].sort((a, b) => a[0] - b[0]) : broad
    for (const [from, end] of spans) {
      if (from > cursor) break
      cursor = Math.max(cursor, end)
      if (cursor >= through) break
    }
    if (cursor < through) return
    let net = 0
    for (const e of byPlayer.get(d.player) ?? []) {
      if (e.occurred_at < d.end || e.occurred_at >= through) continue
      if (e.amount_cents == null || (e.decision_id && e.decision_id !== d.id)) return
      net +=
        e.amount_cents -
        (e.coupon_cost_cents ?? 0) -
        (e.gift_cost_cents ?? 0) -
        (ledger?.event(e.event_id) ?? 0)
    }
    if (Number.isSafeInteger(net) && Math.abs(net) <= 1_000_000_000) return net
  }
}

// A tentative winner is used only as a transfer veto. Actual predictions
// still come from the regular per-stratum value model. Compare a common
// eligible population with logged propensity weights and effective counts.
export function winner(p: Policy, rows: Decision[], minimum: number, ledger?: Ledger) {
  return signal(p, rows, minimum, ledger)?.id
}
export function signal(p: Policy, rows: Decision[], minimum: number, ledger?: Ledger) {
  const ids = p.actions.map((a) => a.id)
  const none = 'no_action'
  const matched = ids.filter((id) => windowHours(p, id) !== windowHours(p, none))
  const empty = () => ({ w: 0, w2: 0, net: 0, net2: 0 })
  const stats = new Map(ids.map((id) => [id, empty()]))
  const controls = new Map(matched.map((id) => [id, empty()]))
  function record(stat: ReturnType<typeof empty>, net: number, w: number) {
    stat.w += w
    stat.w2 += w * w
    stat.net += w * net
    stat.net2 += w * net * net
  }
  function estimate(x: ReturnType<typeof empty>) {
    const n = x.w ** 2 / x.w2
    if (!(n + 1e-9 >= minimum)) return
    const mean = x.net / x.w
    return { n, mean, variance: Math.max(0, x.net2 / x.w - mean ** 2) / (n - 1) }
  }
  for (const d of rows) {
    const a = d.eval.uplift
    if (!a || !ids.every((id) => a.candidates.includes(id))) continue
    const stat = stats.get(a.action)
    if (!stat) continue
    const w = 1 / a.probability
    if (a.action === none) {
      // A missing matched duration is censored. Do not compare a shorter
      // treatment with an entire longer organic window.
      if (matched.some((id) => d.controlCents?.[id] == null)) continue
      for (const id of matched)
        record(controls.get(id)!, d.controlCents![id] - (ledger?.deduction(d, id) ?? 0), w)
    }
    record(stat, financials(p, d).netCents - (ledger?.deduction(d) ?? 0), w)
  }
  const estimates = []
  const baseline = estimate(stats.get(none)!)
  if (!baseline) return
  for (const [id, x] of stats) {
    const observed = estimate(x)
    if (!observed) return
    const comparison = controls.get(id)
    if (comparison) {
      const control = estimate(comparison)
      if (!control) return
      observed.mean += baseline.mean - control.mean
      observed.variance += baseline.variance + control.variance
    }
    estimates.push({ id, ...observed })
  }
  estimates.sort((a, b) => b.mean - a.mean)
  const [best, ...rest] = estimates
  if (rest.every((x) => best.mean - x.mean > 1.645 * Math.sqrt(best.variance + x.variance)))
    return {
      id: best.id,
      support: Math.min(...estimates.map((e) => e.n)),
      strength: Math.min(
        ...rest.map((x) => (best.mean - x.mean) / Math.sqrt(Math.max(1, best.variance + x.variance))),
      ),
    }
}
