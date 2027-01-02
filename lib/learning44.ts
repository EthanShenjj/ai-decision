import { estimate, fitValueHead, predictValue, type ValueHead } from './value-fit'
import { transform } from './engine'
import type { Policy } from './domain'
import type { ValueSample } from './value-model'
import type { Posterior } from './knowledge'
import type { Trace44 } from './sequence44'

type Point = ValueSample & { weight: number; y: number }
export type Hurdle44 = {
  paid: ValueHead
  amount: ValueHead
  cost: ValueHead
  weight: number
  error: number
  support: number
}
// Zero-inflated revenue. Separately model the probability of paying,
// refunded revenue among payers and costs among ALL assigned users.
export function hurdleValue(h: Hurdle44, x: number[]) {
  return predictValue(h.paid, x) * predictValue(h.amount, x) - predictValue(h.cost, x)
}
export function fitHurdle44(p: Policy, train: Point[], cal: Point[], raw: (r: Point) => number) {
  const pay = train.filter((x) => x.grossCents! > 0)
  if (
    estimate(pay, (x) => x.y).ess < 5 ||
    estimate(cal, (x) => x.y).ess < 10 ||
    !cal.some((x) => x.grossCents! > 0)
  )
    return
  const fit = (xs: Point[], fn: (x: Point) => number, binary = false) =>
    fitValueHead(
      xs.map((r) => ({ x: transform(p, r.features).x, y: fn(r), weight: r.weight })),
      binary,
    )
  const h: Hurdle44 = {
    paid: fit(train, (r) => Number(r.grossCents! > 0), true),
    amount: fit(pay, (r) => r.revenueCents!),
    cost: fit(train, (r) => r.revenueCents! - r.y),
    weight: 0,
    error: 0,
    support: pay.length,
  }
  // Tune on the intermediate slice only. The final time slice is still unseen.
  const points = cal.map((r) => ({
    ...r,
    base: raw(r),
    target: hurdleValue(h, transform(p, r.features).x),
  }))
  const loss = (w: number) => estimate(points, (t) => (t.y - t.base - w * (t.target - t.base)) ** 2).mean
  let best = loss(0)
  for (const w of [0.125, 0.25, 0.5, 0.75]) {
    const mse = loss(w)
    if (mse < best - 1e-9) {
      best = mse
      h.weight = w
    }
  }
  h.error = estimate(points, (t) => t.target - t.y).se
  return h
}

export type RepeatModel = Record<string, { send: number; stop: number; delta: number; lower: number }>
export function continuation44(rows: ValueSample[]) {
  const groups = new Map<string, { weight: number; net: number; selected: boolean }[]>()
  for (const r of rows) {
    if (r.netCents == null) continue
    for (const t of r.continuations ?? []) {
      if (
        t.mode !== 'probe' ||
        t.probability !== 0.5 ||
        t.reason === 'failed' ||
        t.reason === 'converted' ||
        t.reason === 'window'
      )
        continue
      for (const g of new Set([t.group, 'all'])) {
        const key = t.index + '/' + g
        const list = groups.get(key) ?? []
        list.push({
          weight: 1 / (r.inclusion ?? r.probeRate / r.candidates.length),
          net: r.netCents,
          selected: t.selected,
        })
        groups.set(key, list)
      }
    }
  }
  const model: RepeatModel = {}
  for (const [key, list] of groups) {
    const a = estimate(
        list.filter((x) => x.selected),
        (x) => x.net,
      ),
      b = estimate(
        list.filter((x) => !x.selected),
        (x) => x.net,
      )
    if (Math.min(a.ess, b.ess) + 1e-8 < 20) continue
    const delta = a.mean - b.mean
    model[key] = { send: a.ess, stop: b.ess, delta, lower: delta - 2.58 * Math.hypot(a.se, b.se) }
  }
  return model
}
export type Opportunity44 = Trace44
// Compare exploration arms on the same scale. Monetary observations and
// compatible randomized prior mass take precedence over response proxies.
export function cold44(
  ids: string[],
  base: Record<string, number>,
  pool: Posterior[string] | undefined,
  local: number,
  clicks?: Record<string, number>,
  history?: Record<string, number>,
) {
  const stats = ids.map((id) => pool?.[id])
  const supported = stats.every((x) => x && !x.rejected && x.prior + x.local > 0)
  const hint = supported
    ? stats.map((x) => x!.mean)
    : ids.map((id) => clicks?.[id] ?? history?.[id] ?? 0)
  const mu = hint.reduce((a, b) => a + b, 0) / hint.length
  const scale = Math.sqrt(hint.reduce((a, b) => a + (b - mu) ** 2, 0) / hint.length)
  const mass = supported ? Math.min(...stats.map((x) => x!.prior + x!.local)) : 0
  const mix = ((supported ? (0.4 * mass) / (mass + 8) : clicks ? 0.12 : 0.06) * 30) / (30 + local)
  if (!(scale > 1e-9)) return base
  const scores = hint.map((x) => Math.exp(Math.max(-2, Math.min(2, (x - mu) / scale))))
  const total = scores.reduce((a, b) => a + b, 0)
  return Object.fromEntries(
    ids.map((id, i) => [
      id,
      base[id] * (1 - mix) + mix * (0.1 / ids.length + (0.9 * scores[i]) / total),
    ]),
  )
}
// Count novel mature observations more frequently while the signal is sparse.
export function cadence44(min: number, n: number, payers: number) {
  return n < min * 4 || payers < 5
    ? Math.max(1, Math.ceil(min / 4))
    : payers < 15
      ? Math.ceil(min / 2)
      : min
}
