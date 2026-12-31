import { check, type Binding, type Decision, type ExperimentArm } from './domain'
import { digest, type Store } from './store'
import type { ExperimentReport } from './experiment-report'
import {
  commercialStatistics,
  type CommercialStatistics,
  type CommercialUser,
} from './commercial-statistics'
import { readFinance } from './experiment-finance'
import { assignmentIssues } from './confirmation'
import { armNames } from './confirmation-plan'
import { conversionPlan, reconciliationState } from './increment-validation'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { feedbackTasks } from './feedback-monitor'
import { comparePolicies, incumbentDraw, type ContestRow, type ContestResult } from './competition'
import { sendCost } from './experiment-impact'

type Arm = ExperimentArm
type Balance = {
  arm: Arm
  assigned: number
  settled: number
  grossCents: number | null
  refundCents: number | null
  revenueCents: number | null
  costCents: number | null
  netCents: number | null
}
type Pair = {
  left: Arm
  right: Arm
  n: number
  conversions: number | null
  revenueCents: number | null
  costCents: number | null
  netCents: number | null
  roi: number | null
}
type Status =
  'waiting' | 'blocked' | 'descriptive' | 'insufficient' | 'positive' | 'negative' | 'inconclusive'
export type ConfirmationReport = {
  plan: NonNullable<Binding['confirmationPlan']>
  status: Status
  label: string
  reasons: string[]
  finance: Omit<ReturnType<typeof readFinance>, 'users'>
  arms: Balance[]
  pairs: Pair[]
  statistics?: CommercialStatistics
  contest?: ContestResult
  asOf: number
  snapshot?: string
  previous?: string
}
const archive = (b: Binding) => 'verification-snapshots:' + b.id
export function loadSnapshot(s: Store, b: Binding, id: string): ExperimentReport {
  const data = s.get('meta', id, archive(b))
  check(data, 'SNAPSHOT_NOT_FOUND', 'snapshot', 404)
  return JSON.parse(data)
}

function compare(a: Balance, b: Balance, x: number, y: number, allowed: boolean): Pair {
  const result: Pair = {
    left: a.arm,
    right: b.arm,
    n: a.assigned,
    conversions: null,
    revenueCents: null,
    costCents: null,
    netCents: null,
    roi: null,
  }
  if (!allowed || !a.assigned || !b.assigned) return result
  const scale = (m: number | null, n: number | null) =>
    m === null || n === null
      ? null
      : Number(BigInt(m) * BigInt(b.assigned) - BigInt(n) * BigInt(a.assigned)) / b.assigned
  result.conversions = scale(x, y)
  result.revenueCents = scale(a.revenueCents, b.revenueCents)
  result.costCents = scale(a.costCents, b.costCents)
  result.netCents = scale(a.netCents, b.netCents)
  if (result.netCents != null && result.costCents != null && result.costCents > 0)
    result.roi = result.netCents / result.costCents
  return result
}

type Cohort = NonNullable<ExperimentReport['mature']> | ExperimentReport
export function confirmCohort(
  s: Store,
  b: Binding,
  decisions: Decision[],
  report: ExperimentReport,
  cohort: Cohort,
  receipt: ExperimentReport['reconciliation'],
) {
  const e = b.config.experiment!,
    c = e.confirmation!,
    plan = b.confirmationPlan!
  const rows = decisions.filter((d) => d.eval.arm)
  const { users, ...finance } = readFinance(s, b, rows)
  const price = e.economics
  const missingPrice = price?.sendCostCents == null || price.aiCostCents == null
  const problems = assignmentIssues(s, b, rows)
  if (
    rows.length &&
    s.env === 'test' &&
    isCoffeebarExperiment(b.config) &&
    feedbackTasks(s, b).some((t) => t.alert)
  )
    problems.push('1772 自动反馈任务失败或心跳超时，需完成补查')
  if (report.allocationWarning || cohort.allocationWarning)
    problems.push('实际分流比例异常，请复核完整与成熟人群')
  if (reconciliationState(receipt) === 'blocked') problems.push('消息级回执异常，需完成执行对账')
  if (
    report.reconciliation &&
    reconciliationState(report.reconciliation) === 'blocked' &&
    !problems.length
  )
    problems.push('本轮执行对账异常')
  const settled =
    !!receipt?.passed && !!cohort.assigned && cohort.assigned === cohort.ready && !problems.length
  const closed = report.final && report === cohort
  const inputs: CommercialUser[] = []
  const contestRows: ContestRow[] = []
  const arms = cohort.arms.map(({ arm, assigned }): Balance => {
    let gross = 0,
      refund = 0,
      cost = 0,
      known = true,
      confirmed = 0
    for (const d of rows) {
      if (d.eval.arm !== arm) continue
      const entry = users.get(d.id)
      if (!entry) continue
      confirmed++
      gross += entry.grossCents
      refund += entry.refundCents
      const send =
        arm === 'holdout' ? 0 : price?.sendCostCents == null ? null : sendCost(d, price.sendCostCents)
      const ai = arm === 'ai' ? price?.aiCostCents : 0
      if (send == null || ai == null) {
        known = false
        continue
      }
      const amount = entry.costCents + send + ai
      cost += amount
      inputs.push({
        arm,
        stratum: d.eval.assignment?.stratum ?? '',
        revenueCents: entry.revenueCents,
        costCents: amount,
      })
      if (b.contest)
        contestRows.push({ ...inputs.at(-1)!, incumbent: arm === 'ai' && incumbentDraw(b, d.player) })
    }
    const covered = !!assigned && confirmed === assigned && finance.status !== 'blocked'
    if (![gross, refund, cost].every(Number.isSafeInteger)) problems.push('金额合计超出有效范围')
    const show = covered && [gross, refund, cost].every(Number.isSafeInteger)
    const costsReady = show && known && !!receipt?.passed
    return {
      arm,
      assigned,
      settled: confirmed,
      grossCents: show ? gross : null,
      refundCents: show ? refund : null,
      revenueCents: show ? gross - refund : null,
      costCents: costsReady ? cost : null,
      netCents: costsReady ? gross - refund - cost : null,
    }
  })
  const pairs = cohort.comparisons.map(({ left, right }) => {
    const i = armNames.indexOf(left),
      j = armNames.indexOf(right)
    return compare(
      arms[i],
      arms[j],
      cohort.arms[i].converted,
      cohort.arms[j].converted,
      settled && !problems.length,
    )
  })
  const result: ConfirmationReport = {
    plan,
    arms,
    pairs,
    finance,
    status: 'waiting',
    label: '等待入组与观察',
    reasons: [],
    asOf: s.now(),
  }
  const finish = (status: Status, label: string, reasons: string[] = []) => {
    result.status = status
    result.label = label
    result.reasons = [
      ...new Set([
        ...reasons,
        ...(missingPrice ? ['发送和 AI 成本需分别确认，免费请填 0'] : []),
        ...finance.reasons,
      ]),
    ]
    return result
  }
  if (problems.length) return finish('blocked', '执行或分流需复核', problems)
  if (finance.status === 'blocked' && c.mode !== 'conversion') return finish('blocked', '财务对账异常')
  if (!rows.length) return finish('waiting', '等待三组入组')
  if (!settled)
    return finish('waiting', '等待回执和结果覆盖', ['统一观察窗和消息级完整水位均需覆盖所有入组用户'])
  if (b.rollout) return finish('descriptive', '发布监测，不重复检验')
  if (!closed) return finish('descriptive', '阶段估算，尚未到正式截止')
  if (c.mode === 'pilot')
    return finish('descriptive', '联调与探索仅供观察', ['本轮没有预注册正式检验，不能据此放量'])
  const deficits = arms
    .filter((a) => a.assigned < plan.minimum[a.arm])
    .map(
      (a) =>
        ({ ai: 'AI 组', manual: '人工策略组', holdout: '不触达组' })[a.arm] +
        '还差 ' +
        (plan.minimum[a.arm] - a.assigned) +
        ' 人',
    )
  if (report.allocationP == null) return finish('insufficient', '样本不足以检查分流比例', deficits)
  if (c.mode === 'conversion') {
    const [m, h] = cohort.comparisons
    const v = e.verification!
    const loss = (contrast: typeof m, baseline: number, index: 1 | 2) => {
      const target = conversionPlan(
        e,
        baseline / 100,
        v.targetPercent / 100,
        index === 1 ? 'manual' : 'holdout',
      )!
      return (
        arms[0].assigned >= target.ai &&
        arms[index].assigned >= target.comparison &&
        contrast.interval &&
        contrast.interval.high < 0
      )
    }
    if (loss(m, v.baselinePercent, 1) || loss(h, c.holdoutBaselinePercent, 2))
      return finish('negative', 'AI 相对至少一条基线转化显著降低', deficits)
    if (deficits.length || !m.interval || !h.interval)
      return finish('insufficient', '转化验证证据不足', [
        ...deficits,
        ...(!m.interval || !h.interval ? ['至少一组转化、未转化或可用区间不足'] : []),
      ])
    return m.interval.low > 0 && h.interval.low > 0
      ? finish('positive', 'AI 转化率显著高于人工与不触达组')
      : finish('inconclusive', '未证实 AI 转化率同时超过两组')
  }
  if (finance.status !== 'ready' || missingPrice || inputs.length !== rows.length)
    return finish('waiting', '等待三组财务结算', deficits)
  const { manualMarginCents, holdoutMarginCents } = c.commercial!
  if (b.contest) {
    const key = digest([plan.version, contestRows])
    const cache = 'contest-ci:' + b.id
    const saved = s.get('meta', key, cache)
    const outcome: ContestResult = saved
      ? JSON.parse(saved)
      : comparePolicies(contestRows, { minimum: plan.minimum, manualMarginCents, holdoutMarginCents })
    if (!saved) s.put('meta', key, JSON.stringify(outcome), cache)
    result.contest = outcome
    result.statistics = outcome.againstBaselines
    const label = {
      positive: '挑战者同时胜过原模型、人工与静默',
      negative: '挑战者净收益受损',
      inconclusive: '未证实挑战者胜出',
      insufficient: '新旧模型竞争样本不足',
      blocked: '新旧模型分流异常',
    }[outcome.status]
    return finish(outcome.status, label, [
      ...outcome.againstBaselines.reasons,
      ...(outcome.headToHead?.reasons ?? []).map((x) => x.replace('人工策略组', '原模型组')),
    ])
  }
  const cache = 'commercial-ci:' + b.id
  const key = digest(['V350', plan.version, inputs])
  const stored = s.get('meta', key, cache)
  const stats: CommercialStatistics = stored
    ? JSON.parse(stored)
    : commercialStatistics(inputs, { minimum: plan.minimum, manualMarginCents, holdoutMarginCents })
  if (!stored) s.put('meta', key, JSON.stringify(stats), cache)
  result.statistics = stats
  return finish(stats.status, stats.label, [...deficits, ...stats.reasons])
}

// Preserve the legacy A-M contract, without ever falling back to gross
// payments, free AI or a positive exploratory result for V3.5.
export function applyConfirmation(cohort: Cohort, review: ConfirmationReport) {
  cohort.confirmation = review
  const first = review.pairs[0]
  const { conversions, revenueCents, costCents, netCents, roi } = first
  const validated =
    !review.statistics && ['negative', 'positive', 'inconclusive'].includes(review.status)
  cohort.impact = {
    ...cohort.impact,
    revenueSource: 'finance',
    conversions,
    revenueCents,
    costCents,
    netCents,
    roi,
    status:
      review.status === 'blocked'
        ? 'blocked'
        : conversions == null
          ? 'pending'
          : validated
            ? 'validated'
            : 'provisional',
    label: review.label,
    reasons: review.reasons,
  }
}

export function snapshotReport(s: Store, b: Binding, r: ExperimentReport) {
  const review = r.confirmation!
  const scope = archive(b)
  const latest = s.get('meta', b.id, 'verification-latest')
  review.previous = latest
  if (!r.final || ['waiting', 'blocked'].includes(review.status)) return
  // Only effective evidence matters. Poll timestamps and idempotent retries
  // must not manufacture additional statistical looks.
  const id = digest([
    review.plan.version,
    review.finance.version,
    review.arms,
    r.arms,
    r.comparisons,
    review.statistics,
    ...(review.contest ? [review.contest] : []),
    r.reconciliation?.confirmed,
    r.reconciliation?.manifest?.checksum,
    ...(r.adaptiveLearning ? [r.adaptiveLearning] : []),
    review.status,
    review.reasons,
  ])
  const prior = s.get('meta', id, scope)
  if (prior) {
    const original: ExperimentReport = JSON.parse(prior)
    review.asOf = original.confirmation!.asOf
    review.previous = original.confirmation!.previous
    review.snapshot = id
    return
  }
  review.snapshot = id
  s.put('meta', id, JSON.stringify(r), scope)
  s.put('meta', b.id, id, 'verification-latest')
  s.log('实验结算快照 ' + id.slice(0, 12) + ' · ' + review.label, b.id)
}
