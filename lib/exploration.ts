import type { Experiment } from './domain'
import type { ValueLayer, scoreValue } from './value-model'

// Optimistic feasibility floor, not the sample size required for significance.
// No current-window outcomes enter the routing rule.
export function supplyPlan(e: Experiment, actions: number, forecast = e.optimization) {
  if (!forecast || !e.coldStart || !e.uplift || forecast.users == null || forecast.ratePercent == null)
    return
  const { users, ratePercent, layers, coveragePercent } = forecast
  const rate = ratePercent / 100
  const minority = e.adaptiveLearning?.objective === 'conversion' ? Math.min(rate, 1 - rate) : rate
  const floor = minority > 0 ? Math.ceil(5 / minority) : Infinity
  const train = Math.max(e.coldStart.minSamples, actions * e.uplift.minPerAction, floor)
  const target = train + 2 * Math.max(actions * 10, floor)
  const fraction = ((((e.ai / 100) * e.coldStart.explorePercent) / 100) * coveragePercent) / 100 / layers
  const probes = users * fraction
  const minimum = Math.ceil(target / fraction)
  const scarce = probes < target
  return {
    users,
    ratePercent,
    coveragePercent,
    layers,
    probes,
    events: probes * rate,
    scarce,
    minimum: Number.isSafeInteger(minimum) ? minimum : null,
    needed: Number.isSafeInteger(target) ? target : null,
    reason: scarce
      ? '预计探测样本不足，保持人工策略。可延长入组期、扩大合格人群或单独规划转化实验。'
      : '预计可达到基础样本门槛，仍需按批核实有效样本与校准。',
  }
}

// 40% uniform support bounds inverse weights at 2.5 times uniform. Until
// calibration succeeds, only action counts (never unverified outcomes) matter.
export function probeDistribution(
  ids: string[],
  layer?: ValueLayer,
  score?: ReturnType<typeof scoreValue>,
) {
  const k = ids.length
  const uncertainty = ids.map((id) => 1 / Math.sqrt(1 + (layer?.byAction[id]?.ess ?? 0)))
  const residual = ids.map((id) => Math.max(0, layer?.heads[id]?.se ?? 0))
  const values = ids.map((id) => score?.scores.find((a) => a.action === id)?.value ?? 0)
  const normalize = (a: number[]) => {
    const sum = a.reduce((v, n) => v + n, 0)
    return a.map((x) => (sum > 0 ? x / sum : 1 / k))
  }
  const top = Math.max(...values),
    span = top - Math.min(...values)
  const exploitation = normalize(values.map((v) => Math.exp((2 * (v - top)) / (span || 1))))
  const need = normalize(uncertainty),
    risk = normalize(residual)
  return Object.fromEntries(
    ids.map((id, i) => [
      id,
      0.4 / k + (score ? 0.25 * need[i] + 0.1 * risk[i] + 0.25 * exploitation[i] : 0.6 * need[i]),
    ]),
  )
}
