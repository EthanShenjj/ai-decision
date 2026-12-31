import type { Experiment } from './domain'
import type { ExperimentReport } from './experiment-report'

export type ConversionPlan = {
  baseline: number
  target: number
  control: 'manual' | 'holdout'
  ai: number
  comparison: number
  total: number
}

// Fixed-horizon two-proportion normal approximation. Rates are fractions.
// Each control needs its own assumed baseline. The third arm consumes traffic
// but contributes no observations to this particular comparison.
export function conversionPlan(
  split: Pick<Experiment, 'ai' | 'manual' | 'holdout'>,
  baseline: number,
  target: number,
  control: ConversionPlan['control'] = 'manual',
): ConversionPlan | null {
  const shares = [split.ai, split.manual, split.holdout]
  if (
    !shares.every((s) => Number.isInteger(s) && s > 0) ||
    split.ai + split.manual + split.holdout !== 100 ||
    !(0 < baseline && baseline < target && target < 1)
  )
    return null

  // Bonferroni across the same three two-sided contrasts as the report.
  const zAlpha = 2.39397979981851 // Φ⁻¹(1 - 0.05 / (2 * 3))
  const zPower = 0.8416212335729144 // Φ⁻¹(0.80)
  const ratio = split[control] / split.ai
  const pooled = (target + ratio * baseline) / (1 + ratio)
  const variance = (p: number) => p * (1 - p)
  const underNull = Math.sqrt(variance(pooled) * (1 + 1 / ratio))
  const underAlternative = Math.sqrt(variance(target) + variance(baseline) / ratio)
  const n = ((zAlpha * underNull + zPower * underAlternative) / (target - baseline)) ** 2

  // Plan for the report's sparsity checks in expectation. Actual events and
  // actual arm sizes still determine eligibility at the end of the experiment.
  const required = (samples: number, rate: number) =>
    Math.ceil(Math.max(samples, 30, 5 / rate, 5 / (1 - rate)))
  const ai = required(n, target)
  const comparison = required(n * ratio, baseline)
  const allocationMinimum = (5 * 100) / Math.min(...shares) // Pearson expected count per arm ≥ 5
  const total = Math.ceil(
    Math.max((100 * ai) / split.ai, (100 * comparison) / split[control], allocationMinimum),
  )
  return Number.isSafeInteger(total) ? { baseline, target, control, ai, comparison, total } : null
}

// Presentation and validation share the same distinction between missing
// evidence while the window is open and an actual reconciliation exception.
export function reconciliationState(r: ExperimentReport['reconciliation']) {
  if (!r) return 'unavailable'
  if (r.passed) return 'passed'
  return r.paused || r.error || r.issues.length ? 'blocked' : 'pending'
}

export type IncrementValidation = {
  status: 'blocked' | 'positive' | 'negative' | 'inconclusive'
  label: string
  reasons: string[]
}

// Use only the pre-planned AI vs manual contrast and all original assignments
// (ITT). A confirmed failure stays in its arm. Reconciliation must separately
// establish receipt completeness, which outcome coverage alone cannot prove.
export function validateIncrement(
  report: ExperimentReport,
  plan: ConversionPlan | null,
  reconciled: boolean,
): IncrementValidation {
  const reasons: string[] = []
  const ai = report.arms.find((a) => a.arm === 'ai')
  const manual = report.arms.find((a) => a.arm === 'manual')
  const holdout = report.arms.find((a) => a.arm === 'holdout')
  if (report.primary !== 'conversion') reasons.push('仅支持以转化率为主指标的实验')
  if (!report.final || report.ready !== report.assigned) reasons.push('实验尚未结束或结果窗口未全部结算')
  if (!reconciled && reconciliationState(report.reconciliation) === 'pending')
    reasons.push('等待执行回执和完整观察期覆盖')
  else if (!reconciled || report.arms.some((a) => a.uncertain > 0))
    reasons.push('执行回执或自动对账尚未通过')
  if (!ai?.assigned || !manual?.assigned || !holdout?.assigned) reasons.push('三组均需有入组用户')
  else if (holdout.noAction !== holdout.assigned) reasons.push('不触达组存在触达动作')
  if (report.allocationWarning) reasons.push('实际分流比例异常')
  else if (!Number.isFinite(report.allocationP)) reasons.push('样本不足以检查分流比例')

  if (plan?.control !== 'manual') reasons.push('缺少预先设定的 AI 与人工策略转化率计划')
  else {
    if ((ai?.assigned ?? 0) < plan.ai) reasons.push(`AI 组样本不足，需至少 ${plan.ai} 人`)
    if ((manual?.assigned ?? 0) < plan.comparison)
      reasons.push(`人工策略组样本不足，需至少 ${plan.comparison} 人`)
  }
  const interval = report.comparisons.find((c) => c.left === 'ai' && c.right === 'manual')?.interval
  if (
    !interval ||
    ![interval.low, interval.high, interval.adjustedP].every(Number.isFinite) ||
    interval.low >= interval.high
  )
    reasons.push('AI 与人工策略的校正置信区间不可用')
  if (!interval || reasons.length) return { status: 'blocked', label: '暂无法验证增量', reasons }
  if (interval.significant && interval.low > 0)
    return { status: 'positive', label: 'AI 组转化率显著高于人工策略组', reasons }
  if (interval.significant && interval.high < 0)
    return { status: 'negative', label: 'AI 组转化率显著低于人工策略组', reasons }
  return { status: 'inconclusive', label: 'AI 与人工策略的转化率差异未达显著', reasons }
}
