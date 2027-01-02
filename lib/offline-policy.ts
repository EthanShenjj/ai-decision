import { estimate } from './value-fit'

export type Outcomes = { conversion: number; payer?: number; revenue?: number; net?: number }
export type ReplayPoint = {
  actual: string
  baseline: string
  target: string
  probe: number
  joint: number
  outcome: Outcomes
  predictions: Record<string, Outcomes>
}
export type OfflineMetric = { difference: number; low: number; high: number }
export type OfflineResult = {
  n: number
  ess: number
  matchEss: number
  minProbability: number
  comparisons: {
    policy: 'candidate' | 'mixed'
    baseline: 'manual' | 'silent'
    metrics: Partial<Record<keyof Outcomes, OfflineMetric>>
  }[]
}

// The target policy is frozen before this slice. The sampling rate standardizes
// the cohort. Conditional action propensity corrects only the observed residual.
// The AI fee is a per-assignment constant and never belongs in that residual.
export function offlinePolicy(
  rows: ReplayPoint[],
  fee: number,
  randomRate: number,
): OfflineResult | undefined {
  if (
    !rows.length ||
    !Number.isFinite(fee) ||
    !Number.isFinite(randomRate) ||
    randomRate < 0 ||
    randomRate > 1
  )
    return
  const data = rows.map((r) => ({ ...r, weight: 1 / r.probe, prob: r.joint / r.probe }))
  if (
    data.some(
      (r) =>
        !(r.probe > 0 && r.probe <= 1 && r.prob > 0 && r.prob <= 1) ||
        !['no_action', r.target, r.actual, r.baseline].every((k) => Object.hasOwn(r.predictions, k)),
    )
  )
    return
  // Do not substitute model predictions for a missing comparison arm.
  const actions = Object.keys(data[0].predictions)
  if (
    data.some(
      (r) =>
        Object.keys(r.predictions).length !== actions.length ||
        !actions.every((id) => Object.hasOwn(r.predictions, id)),
    )
  )
    return
  for (const id of actions) {
    const observed = data.filter((r) => r.actual === id).map((r) => ({ weight: 1 / r.joint }))
    if (estimate(observed, () => 0).ess < 10 - 1e-8) return
  }
  const ess = estimate(data, () => 0).ess
  const matches = data.filter((r) => r.actual === r.target).map((r) => ({ weight: 1 / r.joint }))
  const matchEss = estimate(matches, () => 0).ess
  if (ess < 10 - 1e-8 || matchEss < 10 - 1e-8) return
  const comparisons: OfflineResult['comparisons'] = []
  for (const policy of ['candidate', 'mixed'] as const)
    for (const baseline of ['manual', 'silent'] as const) {
      const mix = policy === 'mixed' ? randomRate : 0
      const metrics: OfflineResult['comparisons'][number]['metrics'] = {}
      for (const metric of ['conversion', 'payer', 'revenue', 'net'] as const) {
        if (
          !data.every(
            (r) =>
              Number.isFinite(r.outcome[metric]) &&
              Object.values(r.predictions).every((x) => Number.isFinite(x[metric])),
          )
        )
          continue
        const result = estimate(data, (r) => {
          const control = baseline === 'manual' ? r.baseline : 'no_action'
          const values = Object.values(r.predictions)
          const q = (key: string) => r.predictions[key][metric]!
          const direct =
            (1 - mix) * q(r.target) +
            (mix * values.reduce((s, x) => s + x[metric]!, 0)) / values.length -
            q(control)
          const contrast =
            (1 - mix) * Number(r.actual === r.target) +
            mix / values.length -
            Number(r.actual === control)
          return (
            direct +
            (contrast * (r.outcome[metric]! - q(r.actual))) / r.prob -
            (metric === 'net' ? fee : 0)
          )
        })
        if (!Number.isFinite(result.mean) || !Number.isFinite(result.se)) return
        // Intersect the interval for a rate difference with its feasible range.
        // A DR point outside that range signals instability. Never report it as a win.
        const bound = metric === 'conversion' || metric === 'payer' ? 1 : Infinity
        if (Math.abs(result.mean) > bound + 1e-10) continue
        metrics[metric] = {
          difference: Math.max(-bound, Math.min(bound, result.mean)),
          low: Math.max(-bound, result.mean - 1.96 * result.se),
          high: Math.min(bound, result.mean + 1.96 * result.se),
        }
      }
      if (!metrics.conversion) return
      comparisons.push({ policy, baseline, metrics })
    }
  return {
    n: rows.length,
    ess,
    matchEss,
    minProbability: data.reduce((v, r) => Math.min(v, r.prob), 1),
    comparisons,
  }
}
