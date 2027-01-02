import {
  attributionStart,
  check,
  failedExecution,
  hour,
  type Binding,
  type Decision,
  type EventRow,
  type ExperimentArm,
  type Policy,
} from './domain'
import { commercialCenter } from './commercial-center'
import { businessReadiness, type Readiness } from './business-readiness'
import { learningReport, type LearningReport } from './value-learning'
import { compareMeans, type Stats } from './evaluation-stats'
import { allocationCheck } from './experiment'
import {
  applyConfirmation,
  confirmCohort,
  snapshotReport,
  type ConfirmationReport,
} from './confirmation-report'
import { impactCollector, type ExperimentImpact } from './experiment-impact'
import { coverageCheck } from './feedback'
import { readEntries } from './ledger-v295'
import { costFor, pricing, reportedCosts, settleCosts, wasSent } from './profit'
import type { Store } from './store'
import { reconciliationReport } from './hermes-reconciliation'
import { conversionPlan, validateIncrement, type IncrementValidation } from './increment-validation'

export type Arm = ExperimentArm
export type ArmReport = {
  arm: Arm
  assigned: number
  ready: number
  observing: number
  missingCoverage: number
  missingAmount: number
  pendingCost: number
  noAction: number
  rejected: number
  uncertain: number
  failed: number
  actions: Record<string, number>
  // Totals cover ready observations. Rates wait for every assigned member.
  converted: number
  revenueCents: number
  costCents: number
  netCents: number
  conversion: number | null
  perUserCents: number | null
}
export type Contrast = {
  left: Arm
  right: Arm
  delta: number | null
  relative: number | null
  interval: ReturnType<typeof compareMeans>
}
type Summary = {
  assigned: number
  ready: number
  allocationP: number | null
  allocationWarning: boolean
  arms: ArmReport[]
  comparisons: Contrast[]
}
type Cohort = Summary & { impact: ExperimentImpact; confirmation?: ConfirmationReport }
export type ExperimentReport = Cohort & {
  reconciliation?: ReturnType<typeof reconciliationReport>
  validation?: IncrementValidation
  project?: ReturnType<typeof import('./coffeebar-sync').projectStatus>
  binding: string
  // Legacy arms and comparisons retain their original measurement scale.
  primary: 'conversion' | 'netCents' | 'stratifiedNetCents'
  comparisonMetric?: 'conversion'
  outcomesComplete?: boolean
  center?: ReturnType<typeof commercialCenter>
  autonomy?: Readiness
  adaptiveLearning?: LearningReport
  final: boolean
  mature?: Cohort & { through: number }
}

function empty(arm: Arm): ArmReport {
  return {
    arm,
    assigned: 0,
    ready: 0,
    observing: 0,
    missingCoverage: 0,
    missingAmount: 0,
    pendingCost: 0,
    noAction: 0,
    rejected: 0,
    uncertain: 0,
    failed: 0,
    actions: {},
    converted: 0,
    revenueCents: 0,
    costCents: 0,
    netCents: 0,
    conversion: null,
    perUserCents: null,
  }
}

function countAssignment(group: ArmReport, d: Decision) {
  const action = d.eval.action
  group.assigned++
  group.actions[action] = (group.actions[action] ?? 0) + 1
  if (action === 'no_action') group.noAction++
  if (d.write === 'rejected') group.rejected++
  if (d.write === 'pending' || d.write === 'unknown') group.uncertain++
  if (failedExecution(d)) group.failed++
}

// Unlike path attribution, the experiment measures organic orders even if
// activation failed. Never infer a redeemed subsidy just from those orders.
function marketingCost(p: Policy, d: Decision, amount: number, events: EventRow[]) {
  if (d.eval.action === 'no_action' || d.eval.blocked || d.write === 'rejected') return 0
  const price = pricing(p, d.eval.action)
  const actual = reportedCosts(events, price)
  const possible = costFor(price, 1, Number(amount > 0), actual)
  if (!possible.totalCents) return 0
  if (d.write !== 'accepted') return null
  const failed = failedExecution(d)
  if (!failed) {
    const fixed = costFor(price, 1, 0).totalCents
    if (fixed && price.billing === 'sent' && !wasSent(d)) return null
    if (attributionStart(d) == null && (price.billing === 'execution' || possible.totalCents > fixed))
      return null
  }
  return settleCosts(p, d, failed ? 0 : amount, actual).costs.totalCents
}

export function buildExperimentReport(s: Store, b: Binding): ExperimentReport {
  const p = b.config
  check(p.experiment, 'EXPERIMENT_NOT_ENABLED', 'binding_id')
  const now = s.now()
  const through = now - p.hours * hour
  const groups = { ai: empty('ai'), manual: empty('manual'), holdout: empty('holdout') }
  const observing: Decision[] = []
  const squares = { ai: 0, manual: 0, holdout: 0 }
  const impact = impactCollector(p, now)
  const covered = coverageCheck(s, b)
  const adjustments = p.revenue && readEntries(s, p.source, now)
  const events = new Map<string, EventRow[]>()
  for (const e of s.all('event', p.source)) {
    if (e.population !== p.population || e.event_name !== p.event || e.received > now) continue
    const list = events.get(e.player_key) ?? []
    list.push(e)
    events.set(e.player_key, list)
  }

  // The decision table is unique by binding and player. Retried requests,
  // precomputed rows and unassigned exclusions must not create observations.
  const decisions = s.all('decision', b.id)
  for (const d of decisions) {
    const { arm } = d.eval
    if (!arm) continue
    if (d.at > through) {
      observing.push(d)
      continue
    }
    const group = groups[arm]
    countAssignment(group, d)
    const end = d.at + p.hours * hour
    if (!covered(d, end)) {
      group.missingCoverage++
      continue
    }
    const orders = (events.get(d.player) ?? []).filter(
      (e) => e.occurred_at >= d.at && e.occurred_at < end,
    )
    let amount = 0
    let cost = 0
    if (p.revenue) {
      if (orders.some((e) => e.amount_cents == null)) {
        group.missingAmount++
        continue
      }
      for (const e of orders) {
        amount += e.amount_cents!
        const entry = adjustments?.get(e.event_id)
        if (entry) cost += entry.refundCents + entry.fulfillmentCents + entry.otherCents
      }
      const expense = marketingCost(p, d, amount, orders)
      if (expense == null) {
        group.pendingCost++
        continue
      }
      cost += expense
    }
    impact.observe(d, orders)
    group.ready++
    const converted = Number(p.revenue ? amount > 0 : orders.length > 0)
    group.converted += converted
    group.revenueCents += amount
    group.costCents += cost
    group.netCents += amount - cost
    squares[arm] += (p.revenue ? amount - cost : converted) ** 2
  }

  // A single enrollment cutoff across all arms, independent of outcome,
  // execution and data availability. Never analyze just the ready subset.
  const mixed = observing.length && Object.values(groups).some((g) => g.assigned)
  const mature = mixed ? { through, ...summarize(p, structuredClone(groups), squares) } : undefined
  for (const d of observing) {
    const group = groups[d.eval.arm!]
    countAssignment(group, d)
    group.observing++
  }
  const all = summarize(p, groups, squares)
  const final = now >= b.end && all.assigned > 0 && all.ready === all.assigned
  const v = p.experiment.verification
  const reconciliation = v && reconciliationReport(s, b, decisions)
  const report: ExperimentReport = {
    binding: b.id,
    primary: p.revenue ? 'netCents' : 'conversion',
    final,
    ...(reconciliation && { reconciliation }),
    ...all,
    impact: impact.summarize(all, final, reconciliation),
  }
  if (mature) {
    // New assignments may still be awaiting receipts. Check the earlier
    // cutoff independently while retaining binding-wide Hermes anomalies.
    const earlier =
      v &&
      reconciliationReport(
        s,
        b,
        decisions.filter((d) => d.at <= through),
      )
    report.mature = { ...mature, impact: impact.summarize(mature, false, earlier) }
    if (p.experiment.confirmation)
      applyConfirmation(
        report.mature,
        confirmCohort(
          s,
          b,
          decisions.filter((d) => d.at <= through),
          report,
          report.mature,
          earlier,
        ),
      )
  }
  if (v && reconciliation && !p.experiment.confirmation) {
    report.validation = validateIncrement(
      report,
      conversionPlan(p.experiment, v.baselinePercent / 100, v.targetPercent / 100),
      reconciliation.passed,
    )
    if (final && report.impact.status === 'provisional') {
      if (report.validation.status === 'blocked') {
        report.impact.label = '未达到验证条件，仅供观察'
        report.impact.reasons.push(...report.validation.reasons)
      } else {
        report.impact.status = 'validated'
        report.impact.label = report.validation.label
        report.impact.reasons.push('仅检验转化率差异，收入、成本和增量 ROI 均为描述性估算')
      }
    }
  }
  if (p.experiment.confirmation) {
    const confirmation = confirmCohort(s, b, decisions, report, report, reconciliation)
    applyConfirmation(report, confirmation)
    const { status, label, reasons } = confirmation
    report.validation = {
      status:
        status === 'negative' || status === 'positive' || status === 'inconclusive' ? status : 'blocked',
      label,
      reasons,
    }
    report.outcomesComplete = final
    report.comparisonMetric = 'conversion'
    if (p.experiment.confirmation.mode === 'commercial') {
      report.primary = 'stratifiedNetCents'
      report.final = final && !!confirmation.statistics
    } else if (status === 'blocked' || status === 'waiting') report.final = false
    if (p.experiment.adaptiveLearning) report.adaptiveLearning = learningReport(s, b, decisions)
    if (p.experiment.optimization?.autonomy) report.autonomy = businessReadiness(s, b, report, decisions)
    if (p.experiment.optimization?.intelligence?.program)
      report.center = commercialCenter(s, b, report, decisions)
    snapshotReport(s, b, report)
  }
  return report
}

function summarize(p: Policy, groups: Record<Arm, ArmReport>, squares: Record<Arm, number>): Summary {
  const arms = Object.values(groups)
  for (const group of arms) {
    if (!group.assigned || group.assigned !== group.ready) continue
    group.conversion = group.converted / group.assigned
    if (p.revenue) group.perUserCents = group.netCents / group.assigned
  }
  const stats = (g: ArmReport): Stats => ({
    n: g.assigned,
    sum: p.revenue ? g.netCents : g.converted,
    sumSquares: squares[g.arm],
  })
  // Avoid presenting a normal approximation on very sparse outcomes.
  // These guards do not replace advance power and sample-size planning.
  const enough = (g: ArmReport) =>
    g.assigned >= 30 && g.converted >= 5 && (!!p.revenue || g.assigned - g.converted >= 5)
  function contrast(left: Arm, right: Arm): Contrast {
    const a = groups[left],
      b = groups[right]
    const field = p.revenue ? 'perUserCents' : 'conversion'
    const x = a[field],
      y = b[field]
    const delta = x == null || y == null ? null : x - y
    const interval =
      delta != null && enough(a) && enough(b) ? compareMeans(stats(a), stats(b), 0.95, 3) : null
    return {
      left,
      right,
      delta,
      relative: delta != null && y != null && y > 0 ? delta / y : null,
      interval,
    }
  }
  const assigned = arms.reduce((n, g) => n + g.assigned, 0)
  const ready = arms.reduce((n, g) => n + g.ready, 0)
  return {
    assigned,
    ready,
    ...allocationCheck(p.experiment!, arms),
    arms,
    comparisons: [contrast('ai', 'manual'), contrast('ai', 'holdout'), contrast('manual', 'holdout')],
  }
}
