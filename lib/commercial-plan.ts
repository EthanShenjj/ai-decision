import type { Policy } from './domain'
import { learningCapacity } from './intelligent-plan'
import { planConfirmation } from './confirmation-plan'

export function businessPlan(p: Policy, users?: number, rate?: number, borrowed = false) {
  const e = p.experiment!,
    o = e.optimization!,
    a = o.autonomy!,
    c = e.confirmation!
  const plan = learningCapacity(p, users, rate, borrowed)
  const pilot = c.mode === 'pilot'
  const fraction =
    ((((e.ai / 100) * e.coldStart!.explorePercent) / 100) * o.coveragePercent) / 100 / o.layers
  const minimum = pilot
    ? plan.needed == null
      ? null
      : Math.ceil(plan.needed / fraction)
    : (planConfirmation(e)?.total ?? null)
  const target = minimum && minimum > 0 && Number.isSafeInteger(minimum) ? minimum : null
  const cycles = Math.max(1, Math.ceil(p.validHours / plan.wait))
  const parallel = target ? Math.ceil(target / cycles) : null
  const ceiling = parallel ? parallel * a.unitCents : null
  const budget = ceiling != null && Number.isSafeInteger(ceiling) ? ceiling : null
  const gap = target != null ? Math.max(0, target - plan.enrolled) : null
  const advice =
    target == null
      ? pilot
        ? fraction > 0
          ? '补充有效历史目标率与合格流量，先验证数据接入'
          : '当前无探测流量，无法安排学习'
        : '补充确认轮的基线、最小收益差和波动估计'
      : gap
        ? '扩大合格人群或延长入组期，复核人数及风险上限'
        : !plan.priced
          ? '确认两项单价'
          : '核对授权、回执和风险后启动'
  return {
    target,
    gap,
    parallel,
    budget,
    wait: plan.wait,
    max: plan.enrolled,
    mature: plan.mature,
    days:
      target && plan.available > 0
        ? Math.ceil((Math.ceil(target / plan.available) * plan.wait) / 24)
        : null,
    advice,
    probes: plan.activePercent ? plan.probes : 0,
  }
}
