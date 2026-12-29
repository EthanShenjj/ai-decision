import type { Evaluation, Experiment, Model, Policy, Row } from './domain'

type ModelView = Pick<Model, 'params' | 'coldStart'>
type Audit = NonNullable<NonNullable<Evaluation['coldStart']>['adaptive']>

// Qualification is always evaluated first. A consent flag is never evidence
// that contextual learning can tell two otherwise identical people apart.
export function featureCoverage(p: Policy, features: Row) {
  if (p.algorithm === 'thompson') return 1
  let total = 0,
    present = 0
  for (const f of p.features) {
    if (f.eligibilityOnly || p.actions.some((a) => a.condition === f.name)) continue
    total++
    const value = features[f.name]
    if (value == null) continue
    if (
      p.source === 'coffeebar_1772' &&
      value === 0 &&
      (f.name === 'login_count_30d' || f.name === 'active_days_30d')
    )
      continue
    present++
  }
  return total ? present / total : 0
}

// Use the deterministic means, never the order of the sampled scores. A
// comparison needs local evidence for BOTH paths, even with a mature prior.
function evidence(p: Policy, model: ModelView, e: Evaluation, baseline: string) {
  const local = model.coldStart
  const support = local?.byAction
  if (!local || !support || e.windowBalance) return { confidence: 0 }
  const estimates = e.scores
    .flatMap(({ id, mean }) => {
      const n = support[id]?.samples
      const m = model.params[id]
      if (!(n > 0) || !m || mean == null || !Number.isFinite(mean)) return []
      const mu = Math.max(1e-9, Math.min(1 - 1e-9, mean))
      // Diagonal Laplace approximation on the logit scale. For Thompson,
      // use the beta variance with a conservative cap on borrowed support.
      const beta = p.algorithm === 'thompson'
      const variance = beta
        ? (mu * (1 - mu)) / (Math.min(n, m.s + m.f) + 3)
        : e.x.reduce((v, x, i) => v + (x * m.sd[i]) ** 2, 0)
      if (!Number.isFinite(variance) || variance <= 0) return []
      return [{ id, n, variance, estimate: beta ? mu : Math.log(mu / (1 - mu)) }]
    })
    .sort((a, b) => b.estimate - a.estimate || a.id.localeCompare(b.id))
  const best = estimates[0]
  const other = best?.id === baseline ? estimates[1] : estimates.find((v) => v.id === baseline)
  if (!other || estimates.length < 2 || best.estimate <= estimates[1].estimate) return { confidence: 0 }
  // This is a bounded evidence score, not a statistical significance test.
  // Shrink a large fitted gap if either path is scarcely observed or the
  // entire round has few positive outcomes. One login cannot release >5%.
  const gap2 = (best.estimate - other.estimate) ** 2
  // With rare login events the untrained prior can outrank the baseline
  // even for an action with zero successes. Keep it in exploration only.
  const balance = Math.min(
    1,
    best.n / 20,
    other.n / 20,
    local.converted / 20,
    support[best.id].converted / 3,
  )
  if (!(balance > 0)) return { confidence: 0 }
  return { candidate: best.id, confidence: (balance * gap2) / (gap2 + best.variance + other.variance) }
}

export function adaptivePlan(
  p: Policy,
  guard: NonNullable<Experiment['coldStart']>,
  model: ModelView,
  e: Evaluation,
  baseline: string,
  coverage: number,
  ready: boolean,
  hasAlternative: boolean,
): Audit {
  const { samples, converted } = model.coldStart ?? { samples: 0, converted: 0 }
  const { confidence, candidate } =
    ready && coverage && hasAlternative
      ? evidence(p, model, e, baseline)
      : { confidence: 0, candidate: undefined }
  // No evidence of conversion after the target sample size: progressively
  // reduce the cost of further probes without releasing the model.
  const noHitPenalty = converted ? 1 : guard.minSamples / Math.max(guard.minSamples, samples)
  const explorePercent = hasAlternative
    ? guard.explorePercent * coverage * (1 - confidence / 2) * noHitPenalty
    : 0
  return {
    coverage,
    confidence,
    releasePercent: confidence * 100,
    explorePercent,
    ...(candidate && { candidate }),
  }
}
