import type { Evaluation, Policy } from './domain'
import type { ValueSample } from './value-model'
import { estimate } from './value-fit'
import { supplyPlan } from './exploration'
import { learningCapacity } from './intelligent-plan'
import type { Posterior } from './knowledge'

type Features = Evaluation['features']
type Point = ValueSample & { weight: number; y: number }
type Cell = { mean: number; ess: number; se: number }
type Group = { global: Cell; low: Cell; high: Cell }
export type Hierarchy = {
  cells: Record<string, Group>
  feature?: string
  cut: number
  level: 0 | 1 | 2
  min: number
  signal: number
}
type Components = [number, number, number, number]
export type Blend = { tier: 1 | 2 | 3; weights: Components; loss: Components; error: number }
function summary(rows: Point[], parent?: Cell, strength = 0): Cell {
  const local = estimate(rows, (r) => r.y)
  if (!parent || !strength) return { mean: local.mean, se: local.se, ess: local.ess }
  // Shrink thin segments to the containing action. Prior precision never
  // counts toward the effective support of the local experiment.
  const w = local.ess / (local.ess + strength)
  return {
    mean: w * local.mean + (1 - w) * parent.mean,
    ess: local.ess,
    se: Math.hypot(w * local.se, (1 - w) * parent.se),
  }
}
export function hierarchy(
  p: Policy,
  ids: string[],
  rows: ValueSample[],
  prior?: Posterior[string],
): Hierarchy {
  const e = p.experiment!,
    name = e.optimization!.intelligence!.program!.segment
  const f = p.features.find((x) => x.name === name)
  const cut = f ? f.max / 2 : 0
  const conv = e.adaptiveLearning!.objective === 'conversion'
  const points: Point[] = rows
    .map((r) => ({
      ...r,
      weight: 1 / (r.inclusion ?? r.probeRate / ids.length),
      y: conv ? Number(r.converted) : r.netCents!,
    }))
    .filter((r) => Number.isFinite(r.weight) && r.weight > 0 && Number.isFinite(r.y))
  const cells = Object.fromEntries(
    ids.map((id) => {
      const arm = points.filter((r) => r.action === id)
      const past = prior?.[id]
      const global = summary(
        arm,
        past?.prior && past.priorMean != null ? { mean: past.priorMean, ess: 0, se: 0 } : undefined,
        past?.prior,
      )
      const segment = (high: boolean) =>
        summary(
          arm.filter((r) => {
            const v = name && r.features[name]
            return typeof v === 'number' && v >= cut === high
          }),
          global,
          12,
        )
      return [id, { global, low: segment(false), high: segment(true) }]
    }),
  )
  const groups = Object.values(cells)
  const min = Math.min(...groups.map((g) => g.global.ess))
  const signal = estimate(
    points.filter((r) => (conv ? r.converted : (r.grossCents ?? 0) > 0)),
    () => 1,
  ).ess
  const level =
    min + 1e-8 < 5 || signal < 1
      ? 0
      : groups.every((g) => Math.min(g.low.ess, g.high.ess) + 1e-8 >= 8) && signal >= 5
        ? 2
        : 1
  return { cells, cut, level, feature: name, min, signal }
}
export function cellAt(m: Hierarchy, id: string, features: Features) {
  const g = m.cells[id],
    v = m.feature && features[m.feature]
  return m.level < 2 || typeof v !== 'number' ? g.global : v >= m.cut ? g.high : g.low
}
// The blend is selected only on calibration batches, separately from
// training and the later doubly robust policy evaluation.
export function chooseBlend(m: Hierarchy, rows: Point[], predict: (r: Point) => Components): Blend {
  const values = rows.map((r) => ({ ...r, pred: predict(r) }))
  const loss = [0, 1, 2, 3].map(
    (i) => estimate(values, (r) => (r.pred[i] - r.y) ** 2).mean,
  ) as Components
  const margin = Math.min(0.2, 1 / Math.sqrt(Math.max(1, estimate(rows, (r) => r.y).ess)))
  const segment = m.level >= 2 && loss[1] < loss[0] * (1 - margin)
  const basic = segment ? 1 : 0
  const individual = Math.min(loss[2], loss[3]) < loss[basic] * (1 - margin)
  const tier = individual ? 3 : segment ? 2 : 1
  const selected = individual ? [2, 3] : [basic]
  const raw = loss.map((v, i) => (selected.includes(i) ? 1 / Math.max(1e-10, v) : 0))
  const sum = raw.reduce((a, b) => a + b, 0)
  const weights = raw.map((v) => v / sum) as Components
  const error = Math.sqrt(estimate(values, (r) => (combine(weights, r.pred) - r.y) ** 2).mean)
  return { tier, weights, loss, error }
}
export function combine(weights: Components, values: Components) {
  return values.reduce((n, v, i) => n + weights[i] * v, 0)
}
export function adaptiveDraw(
  ids: string[],
  features: Features,
  base: Record<string, number>,
  manual: string,
  m?: Hierarchy,
  clicks?: Record<string, number>,
) {
  const tier = m?.level ?? 0
  const estimates = ids.map((id) => (m && tier ? cellAt(m, id, features) : undefined))
  const scale = Math.max(...estimates.map((v) => v?.se ?? 0), 1e-6)
  const score = estimates.map((v, i) => (v ? v.mean + v.se : Number(ids[i] === manual)))
  const best = Math.max(...score)
  const values = score.map((v) => Math.exp((v - best) / scale))
  const sum = values.reduce((a, b) => a + b, 0)
  const weight = tier === 0 ? 0.2 : tier === 1 ? 0.45 : 0.3
  // A bounded exploration-only signal. No click, prior, or model score is
  // a conversion, financial outcome, or release certificate.
  const hint = clicks?.[manual] != null || ids.some((id) => clicks?.[id] != null)
  const clickTotal = ids.reduce((n, id) => n + (clicks?.[id] ?? 0), 0)
  return Object.fromEntries(
    ids.map((id, i) => {
      const aux = hint && clickTotal > 0 ? 0.08 : 0
      const residual = (weight * values[i]) / sum + (aux * (clicks?.[id] ?? 0)) / (clickTotal || 1)
      return [id, (1 - weight - aux) * base[id] + (0.4 * (weight + aux)) / ids.length + 0.6 * residual]
    }),
  )
}
export function ladderPlan(p: Policy, users?: number, rate?: number, borrowed = false) {
  const cap = learningCapacity(p, users, rate, borrowed)
  const e = p.experiment!,
    o = e.optimization!
  const k = cap.limited ? Math.min(3, p.actions.length) : p.actions.length
  const fraction = ((((e.ai / 100) * cap.activePercent) / 100) * o.coveragePercent) / 100 / o.layers
  const r = (rate ?? o.ratePercent ?? 0) / 100
  const target = supplyPlan(e, k, {
    ...o,
    users: cap.enrolled,
    ratePercent: rate ?? o.ratePercent,
  })?.needed
  const safe = (v: number) => (Number.isSafeInteger(v) && v > 0 ? v : null)
  const forecast = (level: number, min: number, events: number) => {
    const need = r > 0 && r <= 1 ? safe(Math.max(min, Math.ceil(events / r))) : null
    const people = need && fraction > 0 ? safe(Math.ceil(need / fraction)) : null
    const days =
      people && cap.available
        ? safe(Math.ceil((Math.ceil(people / cap.available) * cap.wait) / 24))
        : null
    return { level, need, people, days, possible: people != null && people <= cap.enrolled }
  }
  return {
    k,
    active: cap.activePercent,
    steps: [forecast(1, k * 5, 1), forecast(2, k * 16, 5), forecast(3, target ?? Infinity, 0)],
  }
}
