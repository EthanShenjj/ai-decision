import type { Policy } from './domain'
import type { ValueSample } from './value-model'
import { transform } from './engine'
import type { Posterior } from './knowledge'
import { estimate } from './value-fit'

// Bayesian linear regression for exploration only. The prior is an action-specific
// intercept. Precision is scaled by effective support, never by raw inverse weights.
type Column = { index: number; mean: number; scale: number }
type PosteriorHead = { beta: number[]; lower: number[][]; noise: number; ess: number }
export type Bandit = { columns: Column[]; heads: Record<string, PosteriorHead> }
const vector = (columns: Column[], x: number[]) => [
  1,
  ...columns.map((c) => Math.max(-3, Math.min(3, ((x[c.index] ?? c.mean) - c.mean) / c.scale))),
]
function solve(l: number[][], b: number[], transpose = false) {
  const out = Array<number>(b.length).fill(0)
  for (let k = 0; k < b.length; k++) {
    const i = transpose ? b.length - 1 - k : k
    let v = b[i]
    if (transpose) {
      for (let j = i + 1; j < b.length; j++) v -= l[j][i] * out[j]
    } else for (let j = 0; j < i; j++) v -= l[i][j] * out[j]
    out[i] = v / l[i][i]
  }
  return out
}
function cholesky(matrix: number[][]) {
  for (let i = 0; i < matrix.length; i++)
    for (let j = 0; j <= i; j++) {
      let sum = matrix[i][j]
      for (let k = 0; k < j; k++) sum -= matrix[i][k] * matrix[j][k]
      matrix[i][j] = i === j ? Math.sqrt(Math.max(1e-10, sum)) : sum / matrix[j][j]
    }
  return matrix
}
export function explorationReward(p: Policy, r: ValueSample, conversionOnly = false) {
  const e = p.experiment!
  if (conversionOnly || e.adaptiveLearning!.objective === 'conversion') return Number(r.converted)
  const cfg = e.optimization?.intelligence
  return (
    r.netCents! +
    (cfg?.loginCents ?? 0) * Number(r.converted) +
    (cfg?.payerCents ?? 0) * Number((r.grossCents ?? 0) > 0)
  )
}

export function fitBandit(
  p: Policy,
  ids: string[],
  rows: ValueSample[],
  pool?: Posterior[string],
  conversionOnly = false,
): Bandit {
  const e = p.experiment!
  const conversion = conversionOnly || e.adaptiveLearning!.objective === 'conversion'
  const points = rows.map((r) => ({
    id: r.action,
    x: transform(p, r.features).x,
    weight: 1 / (r.inclusion ?? r.probeRate / ids.length),
    y: explorationReward(p, r, conversionOnly),
  }))
  const all = estimate(points, (r) => r.y)
  const columns: Column[] = []
  // Start with a single intercept and add one variable per 12 effective samples per arm.
  if (points.length) {
    for (let j = 1; j < points[0].x.length; j++) {
      const mean = estimate(points, (r) => r.x[j]).mean
      const scale = Math.sqrt(estimate(points, (r) => (r.x[j] - mean) ** 2).mean)
      if (scale > 1e-8) columns.push({ index: j, mean, scale })
    }
    columns.sort((a, b) => b.scale - a.scale || a.index - b.index)
    columns.splice(Math.min(12, Math.floor(all.ess / (12 * ids.length))))
  }
  const noise = Math.max(
    conversion ? 0.05 : 1,
    Math.sqrt(estimate(points, (r) => (r.y - all.mean) ** 2).mean),
    ...ids.map((id) => (pool?.[id]?.prior ? Math.abs(pool[id].mean) * 0.1 : 0)),
  )
  const k = columns.length + 1
  const heads = Object.fromEntries(
    ids.map((id) => {
      const group = points.filter((r) => r.id === id)
      const { ess, total } = estimate(group, (r) => r.y)
      const prior = pool?.[id]
      const strength = prior?.prior ?? 0
      // posterior.mean contains local evidence. Recover only its historical contribution.
      const precision = Array.from({ length: k }, (_, i) =>
        Array.from({ length: k }, (_, j) => (i !== j ? 0 : i === 0 ? 1 + strength : 8)),
      )
      const rhs = Array<number>(k).fill(0)
      rhs[0] = (conversion ? 0.5 : all.mean) + strength * (prior?.priorMean ?? 0)
      for (const r of group) {
        const x = vector(columns, r.x),
          w = (r.weight * ess) / total
        for (let i = 0; i < k; i++) {
          rhs[i] += w * r.y * x[i]
          for (let j = 0; j <= i; j++) precision[i][j] += w * x[i] * x[j]
        }
      }
      const lower = cholesky(precision)
      return [id, { beta: solve(lower, solve(lower, rhs), true), lower, noise, ess }]
    }),
  )
  return { columns, heads }
}

// Approximate posterior winner probabilities with fixed normal draws. Actual action
// assignment uses a separate uniform draw from this exact logged distribution.
export function thompsonDistribution(
  ids: string[],
  x: number[],
  model?: Bandit,
  early?: Bandit,
): Record<string, number> {
  if (early) {
    const primary = thompsonDistribution(ids, x, model)
    const aux = thompsonDistribution(ids, x, early)
    return Object.fromEntries(ids.map((id) => [id, 0.8 * primary[id] + 0.2 * aux[id]]))
  }
  if (!model || ids.some((id) => !model.heads[id]))
    return Object.fromEntries(ids.map((id) => [id, 1 / ids.length]))
  const v = vector(model.columns, x)
  const forecasts = ids.map((id) => {
    const h = model.heads[id]
    return {
      mean: h.beta.reduce((sum, w, i) => sum + w * v[i], 0),
      sd: h.noise * Math.hypot(...solve(h.lower, v)),
    }
  })
  let seed = 0x39ae04bf
  const uniform = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) + 0.5) / 4294967296
  const count = ids.map(() => 0)
  const runs = 96
  for (let i = 0; i < runs; i++) {
    let best = -Infinity,
      index = 0
    for (let j = 0; j < ids.length; j++) {
      const z = Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
      const draw = forecasts[j].mean + forecasts[j].sd * z
      if (draw > best) {
        index = j
        best = draw
      }
    }
    count[index]++
  }
  return Object.fromEntries(ids.map((id, i) => [id, 0.4 / ids.length + (0.6 * count[i]) / runs]))
}
