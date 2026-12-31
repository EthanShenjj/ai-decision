import type { Experiment, ExperimentArm } from './domain'
import { conversionPlan } from './increment-validation'
import { commercialPlan } from './commercial-statistics'

export const confirmationModes = { pilot: '联调与探索', conversion: '转化确认', commercial: '商业确认' }
export const armNames = ['ai', 'manual', 'holdout'] as const

// Shared by editor and publication. No downstream action may re-size the
// experiment from observed outcomes after the initial plan was locked.
export function planConfirmation(e: Experiment) {
  const c = e.confirmation,
    v = e.verification
  if (!c || !v) return null
  const manual = conversionPlan(e, v.baselinePercent / 100, v.targetPercent / 100)
  const holdout = conversionPlan(e, c.holdoutBaselinePercent / 100, v.targetPercent / 100, 'holdout')
  if (!manual || !holdout) return null
  const config = c.commercial
  const commercial =
    c.mode === 'commercial' && config
      ? commercialPlan(e, config.sdCents, config.manualGapCents, config.holdoutGapCents)
      : null
  if (c.mode === 'commercial' && !commercial) return null
  const minimum: Record<ExperimentArm, number> = commercial
    ? { ...commercial.minimum }
    : {
        ai: Math.max(manual.ai, holdout.ai),
        manual: manual.comparison,
        holdout: holdout.comparison,
      }
  // A separately simulated heavier-tailed distribution can require more
  // observations than the equal-SD planning approximation.
  if (commercial && config?.minimum)
    for (const a of armNames) minimum[a] = Math.max(minimum[a], config.minimum[a])
  const total = Math.max(...armNames.map((a) => Math.ceil((minimum[a] * 100) / e[a])))
  if (!Number.isSafeInteger(total) || total <= 0) return null
  const prices = e.economics
  const projectedCost =
    prices?.sendCostCents != null && prices.aiCostCents != null
      ? Math.ceil((total * (e.ai + e.manual)) / 100) * prices.sendCostCents +
        Math.ceil((total * e.ai) / 100) * prices.aiCostCents
      : undefined
  return {
    minimum,
    total,
    manual,
    holdout,
    commercial,
    projectedCostCents: Number.isSafeInteger(projectedCost) ? projectedCost : undefined,
    days: c.dailyUsers ? Math.max(7, Math.ceil(total / c.dailyUsers)) : undefined,
  }
}
