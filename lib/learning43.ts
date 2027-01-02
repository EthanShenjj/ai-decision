import type { Policy, Evaluation } from './domain'
import type { ValueSample } from './value-model'
import { estimate, predictValue, type ValueHead } from './value-fit'
import { transform } from './engine'
import { bucket, type TimingTable } from './timing42'

type Effect = { lift: number; se: number; n: number }
export type Effects43 = Record<string, Record<string, Effect>>
type Observation = ValueSample & { y: number }
// Evaluate the contrast with silence on a strictly later calibration slice.
// Both nuisance heads are from training only. Weight probe-entry and conditional
// action selection separately. The final out-of-time validation slice is untouched.
export function fitEffects43(
  p: Policy,
  heads: Record<string, ValueHead>,
  rows: Observation[],
): Effects43 {
  const result: Effects43 = {}
  const ids = Object.keys(heads)
  for (const id of ids) {
    if (id === 'no_action') continue
    const points = rows.flatMap((r) => {
      const pi = r.inclusion == null ? 1 / ids.length : r.inclusion / r.probeRate
      if (!(r.probeRate > 0 && r.probeRate <= 1 && pi > 0 && pi <= 1)) return []
      const x = transform(p, r.features).x
      const pseudo = (a: string) => {
        const m = predictValue(heads[a], x)
        return m + (a === r.action ? (r.y - m) / pi : 0)
      }
      return [
        {
          group: bucket(p, r.features),
          action: r.action,
          weight: 1 / r.probeRate,
          armWeight: 1 / (pi * r.probeRate),
          y: pseudo(id) - pseudo('no_action'),
        },
      ]
    })
    for (const g of ['all', 'high', 'low']) {
      const set = g === 'all' ? points : points.filter((x) => x.group === g)
      const support = (a: string) =>
        estimate(
          set.filter((x) => x.action === a).map((x) => ({ weight: x.armWeight })),
          () => 0,
        ).ess
      const n = Math.min(support(id), support('no_action'))
      if (n + 1e-8 < 5) continue
      const { mean, se } = estimate(set, (x) => x.y)
      if (!Number.isFinite(mean + se)) continue
      const parent = result.all?.[id]
      const w = parent
        ? n / (n + p.experiment!.optimization!.intelligence!.program!.autopilot!.journey!.priorSamples)
        : 1
      ;(result[g] ??= {})[id] = { lift: w * mean + (1 - w) * (parent?.lift ?? 0), se, n }
    }
  }
  return result
}
export function adjust43(
  p: Policy,
  dr: Effects43 | undefined,
  x: Evaluation['features'],
  id: string,
  raw: number,
  control: number,
  head: ValueHead,
) {
  const stat = dr?.[bucket(p, x)]?.[id] ?? dr?.all?.[id]
  if (!stat) return { value: raw, penalty: 0 }
  const rel =
    stat.n /
    (stat.n + p.experiment!.optimization!.intelligence!.program!.autopilot!.journey!.priorSamples)
  const w = (0.35 * rel) / (1 + stat.se / (Math.abs(stat.lift) + 1e-6))
  const value = Math.min(head.high, Math.max(head.low, raw + w * (control + stat.lift - raw)))
  return { value, penalty: w * stat.se }
}
// Observational priors only nudge the randomized draw. Disable them if a
// complete local sample shows strong disagreement with the historical rate.
export function shrink43(
  ids: string[],
  responses: TimingTable,
  decay: number,
  limit: number,
  local?: TimingTable,
) {
  const contacts = ids.filter((id) => id !== 'no_action')
  const total = contacts.reduce((s, id) => s + (responses[id]?.n ?? 0), 0)
  if (!total || !contacts.length) return
  const center = (0.5 + contacts.reduce((s, id) => s + (responses[id]?.hits ?? 0), 0)) / (total + 1)
  let rejected = 0,
    used = 0
  const scores = contacts.map((id) => {
    const h = responses[id],
      current = local?.[id]
    if (!h) return center
    const rate = (h.hits + 0.5) / (h.n + 1)
    if (current && current.n >= 10) {
      const observed = (current.hits + 0.5) / (current.n + 1)
      const se = Math.sqrt(
        (observed * (1 - observed)) / (current.n + 1) + (rate * (1 - rate)) / (h.n + 1),
      )
      if (Math.abs(observed - rate) > 3.29 * se) {
        rejected++
        return center
      }
    }
    used++
    const weight = (decay * Math.min(h.n, limit)) / (limit + (current?.n ?? 0) + Math.min(h.n, limit))
    return center + weight * (rate - center)
  })
  return {
    rejected,
    used,
    values: Object.fromEntries([...contacts.map((id, i) => [id, scores[i]]), ['no_action', center]]),
  }
}
export function responseCells43(rows: ValueSample[]) {
  const cells: TimingTable = {}
  for (const r of rows) {
    const c = (cells[r.action] ??= { n: 0, hits: 0 })
    c.n++
    c.hits += Number(r.converted)
  }
  return cells
}
// Preserve a nonzero logging probability and focus the remaining mass on
// user-specific posterior winners. Probabilities are replayable, including OPE.
export function blend43(
  ids: string[],
  base: Record<string, number>,
  posterior: Record<string, number>,
  n: number,
) {
  const w = (0.5 * n) / (n + 30)
  return Object.fromEntries(
    ids.map((id) => [id, 0.1 / ids.length + 0.9 * ((1 - w) * base[id] + w * posterior[id])]),
  )
}
