import { armNames, planConfirmation } from './confirmation-plan'
import type { Experiment, ExperimentArm } from './domain'

type Split = Record<ExperimentArm, number>
type Plan = NonNullable<ReturnType<typeof planConfirmation>>
export type PlanningLimits = {
  minShare?: number
  maxHoldout?: number
  budgetCents?: number
  validHours?: number
}

function splits(min: number, cap: number) {
  const options: Split[] = []
  for (let h = min; h <= Math.min(cap, 100 - 2 * min); h++)
    for (let a = min; a <= 100 - h - min; a++) options.push({ ai: a, manual: 100 - a - h, holdout: h })
  return options
}

const distance = (a: Split, b: Split) =>
  Math.abs(a.ai - b.ai) + Math.abs(a.manual - b.manual) + Math.abs(a.holdout - b.holdout)

// Compare draft allocations without changing the plan or reading any outcomes.
// Every reported size and price comes from the same planner as publication.
export function smartPlan(e: Experiment, limits: PlanningLimits = {}) {
  const { minShare = 1, maxHoldout = 98, budgetCents, validHours } = limits
  const c = e.confirmation
  if (
    !c ||
    !Number.isInteger(minShare) ||
    minShare < 1 ||
    minShare > 33 ||
    !Number.isInteger(maxHoldout) ||
    maxHoldout < minShare ||
    maxHoldout > 98 ||
    (budgetCents != null && (!Number.isSafeInteger(budgetCents) || budgetCents < 0)) ||
    (validHours != null && (!Number.isSafeInteger(validHours) || validHours < 1)) ||
    (c.dailyUsers != null &&
      (!Number.isSafeInteger(c.dailyUsers) || c.dailyUsers < 1 || c.dailyUsers > 1e8)) ||
    Object.values(e.economics ?? {}).some(
      (n) => n != null && (!Number.isSafeInteger(n) || n < 0 || n > 1e9),
    )
  )
    return null
  const config = c.commercial
  if (
    c.mode === 'commercial' &&
    (!config ||
      [config.manualMarginCents, config.holdoutMarginCents].some(
        (n) => !Number.isFinite(n) || n < 0 || n > 1e9,
      ) ||
      (config.minimum &&
        armNames.some((a) => !Number.isSafeInteger(config.minimum![a]) || config.minimum![a] < 30)))
  )
    return null
  const current = planConfirmation(e)
  if (!current) return null
  const options = splits(minShare, maxHoldout)
  const candidates = c.mode === 'commercial' ? shortlist(e, options, budgetCents) : options
  let best: { split: Split; plan: Plan; over: number } | undefined
  for (const split of candidates) {
    const plan = distance(split, e) === 0 ? current : planConfirmation({ ...e, ...split })
    if (!plan) continue
    const over =
      budgetCents == null ? 0 : Math.max(0, (plan.projectedCostCents ?? Infinity) - budgetCents)
    if (
      !best ||
      over < best.over ||
      (over === best.over &&
        (plan.total < best.plan.total ||
          (plan.total === best.plan.total && distance(split, e) < distance(best.split, e))))
    )
      best = { split, plan, over }
  }
  if (!best) return null
  const { split, plan, over } = best
  const reasons: string[] = []
  if (c.mode === 'commercial' && plan.projectedCostCents == null)
    reasons.push('商业确认需补齐发送和 AI 单价。免费请填 0。')
  else if (over === Infinity) reasons.push('请补齐发送和 AI 单价，核对预算。')
  else if (over > 0) reasons.push('候选方案预计费用超出预算，请调整定价、范围或预算。')
  if (
    validHours != null &&
    ((plan.days && plan.days * 24 > validHours) || (c.mode !== 'pilot' && validHours < 168))
  )
    reasons.push('预计入组时间超过当前期限，请延长入组期或增加合格日流量。')
  const saved = current.total - plan.total
  return {
    split,
    plan,
    current,
    total: plan.total,
    currentTotal: current.total,
    saved,
    savingsRate: saved / current.total,
    reasons,
    feasible: !reasons.length,
    evaluated: candidates.length,
  }
}

// Analytic equal-SD screening only. The shortlisted splits are checked again
// using the joint simulation, with the same AI draws for the two comparisons.
function shortlist(e: Experiment, options: Split[], budgetCents?: number) {
  const c = e.confirmation!.commercial!
  const normalFactor = 2.39397979981851 + 0.8416212335729144 // Bonferroni critical value + 80% power
  const estimates = options.map((split) => {
    const sizes = (control: 'manual' | 'holdout', gap: number) =>
      ((normalFactor * c.sdCents) / gap) ** 2 * (100 / split.ai + 100 / split[control])
    const total = Math.max(
      sizes('manual', c.manualGapCents),
      sizes('holdout', c.holdoutGapCents),
      ...armNames.map((a) => (100 * (c.minimum?.[a] ?? 30)) / split[a]),
    )
    const cost =
      (total *
        ((100 - split.holdout) * (e.economics?.sendCostCents ?? 0) +
          split.ai * (e.economics?.aiCostCents ?? 0))) /
      100
    return { split, total, cost }
  })
  const selected = new Set(options.filter((split) => !distance(split, e)))
  estimates.sort((a, b) => a.total - b.total)
  for (const { split } of estimates.slice(0, 6)) selected.add(split)
  if (budgetCents != null) {
    for (const { split } of estimates.filter((x) => x.cost <= budgetCents).slice(0, 4))
      selected.add(split)
    for (const { split } of estimates.sort((a, b) => a.cost - b.cost).slice(0, 3)) selected.add(split)
  }
  return [...selected]
}
