import { failedExecution, hour, type Decision, type EventRow, type Policy } from './domain'
import type { ExperimentReport } from './experiment-report'
import { reconciliationState } from './increment-validation'
import { wasSent } from './profit'

export type ExperimentImpact = {
  ai: number
  manual: number
  // AI totals minus the manual per-assignment outcome at the AI arm's size.
  // Estimates can be negative or fractional. Round only for display.
  conversions: number | null
  revenueCents: number | null
  costCents: number | null
  netCents: number | null
  roi: number | null
  status: 'pending' | 'blocked' | 'provisional' | 'validated'
  label: string
  reasons: string[]
  revenueSource: 'payments' | 'events' | 'orders' | 'finance'
}

type Cohort = Pick<ExperimentReport, 'arms' | 'comparisons' | 'allocationWarning' | 'ready' | 'assigned'>

// A sent receipt followed by a failure is still one billable send. An
// accepted decision or a Hermes attempt alone does not establish a send.
export function sendCost(d: Decision, price: number): number | null {
  let cost = unitCost(d, price)
  for (const step of d.steps44 ?? []) {
    const n = unitCost(step, price)
    if (cost == null || n == null) return null
    cost += n
  }
  return cost
}
function unitCost(d: Decision, price: number) {
  if (d.hermes?.sent || d.delivery === 'sent' || d.delivery === 'delivered' || wasSent(d)) return price
  if (d.eval.action === 'no_action' || d.eval.blocked || d.write === 'rejected' || failedExecution(d))
    return 0
  return price === 0 ? 0 : null
}

// Accumulate alongside the existing ITT outcomes so monetary metrics use
// exactly the same users, event windows, deduplication and coverage checks.
export function impactCollector(p: Policy, now: number) {
  const economics = p.experiment?.economics
  const revenueSource = p.revenue
    ? 'orders'
    : p.source === 'coffeebar_1772' && p.event === 'login'
      ? 'payments'
      : 'events'
  const amounts = { ai: 0, manual: 0 }
  const costs = { ai: 0, manual: 0 }
  let missingRevenue = false
  let missingCost = false
  let hasEvents = false

  function observe(d: Decision, events: EventRow[]) {
    const { arm, action } = d.eval
    if (arm !== 'ai' && arm !== 'manual') return
    if (p.revenue) {
      // Existing net-reward accounting includes itemized subsidies and all
      // ledger adjustments. An unpriced action must not imply a free send.
      if (
        action !== 'no_action' &&
        !d.eval.blocked &&
        d.write !== 'rejected' &&
        !p.revenue.costs?.some((rule) => rule.action === action) &&
        !p.rules?.budgets.some((rule) => rule.action === action && rule.unitCents != null)
      )
        missingCost = true
      return
    }
    if (revenueSource === 'payments') {
      const r = d.experimentRevenue
      if (
        r &&
        r.checked >= d.at + p.hours * hour &&
        r.checked <= now &&
        Number.isSafeInteger(r.cents) &&
        r.cents >= 0
      )
        amounts[arm] += r.cents
      else missingRevenue = true
    } else {
      for (const e of events) {
        hasEvents = true
        if (e.amount_cents == null) missingRevenue = true
        else amounts[arm] += e.amount_cents
      }
    }
    const price = economics?.sendCostCents
    const cost = price == null ? null : sendCost(d, price)
    if (cost == null) missingCost = true
    else costs[arm] += cost + (arm === 'ai' ? (economics?.aiCostCents ?? 0) : 0)
  }

  function summarize(
    cohort: Cohort,
    final: boolean,
    reconciliation: ExperimentReport['reconciliation'],
  ): ExperimentImpact {
    const [ai, manual, holdout] = cohort.arms
    const result: ExperimentImpact = {
      ai: ai.assigned,
      manual: manual.assigned,
      revenueSource,
      conversions: null,
      revenueCents: null,
      costCents: null,
      netCents: null,
      roi: null,
      status: 'pending',
      label: '等待入组或结算',
      reasons: [],
    }
    const { reasons } = result
    if (cohort.allocationWarning) reasons.push('分流比例异常，需先核实分组')
    if (holdout.assigned !== holdout.noAction) reasons.push('不触达组存在触达动作')
    // A fresh assignment cannot have complete execution coverage yet. Reserve
    // a block for an actual exception, including overdue and failed writes.
    const awaitingExecution = cohort.assigned > 0 && reconciliation && !reconciliation.passed
    if (awaitingExecution && reconciliationState(reconciliation) === 'blocked')
      reasons.push('执行回执或自动对账尚未通过')
    if (reasons.length) return { ...result, status: 'blocked', label: '暂不可估算' }
    if (awaitingExecution) {
      if (reconciliation.pending) reasons.push('回执仍在宽限期内，等待执行结果')
      else if ((reconciliation.requiredThrough ?? 0) <= now)
        reasons.push('等待完整执行覆盖，确认未触达用户的状态')
      else reasons.push('等待执行观察期结束')
    }
    if (!ai.assigned || !manual.assigned) reasons.push('AI 组和人工策略组都需要入组用户')
    if (!awaitingExecution && cohort.ready !== cohort.assigned)
      reasons.push('需等待同一批入组用户的观察窗口和数据全部结算')
    if (reasons.length) return result

    result.status = 'provisional'
    result.label = final ? '描述性估算' : '阶段估算'
    if (!cohort.comparisons[0].interval) reasons.push('样本或转化事件不足，仅供观察')
    if (!reconciliation) reasons.push('未启用执行对账与增量验证')

    // Cross-multiply before dividing so identical unit costs stay exactly
    // equal even for unequal group sizes. Never use a rounded ROI divisor.
    const delta = (a: number, m: number) =>
      Number(BigInt(a) * BigInt(manual.assigned) - BigInt(m) * BigInt(ai.assigned)) / manual.assigned
    result.conversions = delta(ai.converted, manual.converted)
    const revenueA = p.revenue ? ai.revenueCents : amounts.ai
    const revenueM = p.revenue ? manual.revenueCents : amounts.manual
    if (missingRevenue || (revenueSource === 'events' && !hasEvents)) {
      reasons.push(
        revenueSource === 'payments'
          ? '尚未核全入组用户的支付金额，登录不计为收入'
          : '缺少转化金额，请为每条转化事件回传 amount_cents（整数分）',
      )
    } else if (![revenueA, revenueM].every(Number.isSafeInteger)) reasons.push('收入合计超出有效范围')
    else result.revenueCents = delta(revenueA, revenueM)

    const costA = p.revenue ? ai.costCents : costs.ai
    const costM = p.revenue ? manual.costCents : costs.manual
    if (p.revenue) reasons.push('收入按订单原额，退款、履约及其他账本调整计入成本')
    if (missingCost)
      reasons.push(
        p.revenue
          ? '部分触达路径未配置成本'
          : economics?.sendCostCents == null
            ? '未配置单次发送成本'
            : '实际发送状态尚未确认',
      )
    else if (![costA, costM].every(Number.isSafeInteger)) reasons.push('成本合计超出有效范围')
    else {
      result.costCents = delta(costA, costM)
      if (result.costCents <= 0)
        reasons.push(
          result.costCents < 0 ? 'AI 节省成本，增量 ROI 不适用' : '两组折算成本相同，增量 ROI 不适用',
        )
      if (result.revenueCents != null) {
        result.netCents = result.revenueCents - result.costCents
        if (result.costCents > 0) result.roi = result.netCents / result.costCents
      }
    }
    return result
  }
  return { observe, summarize }
}
