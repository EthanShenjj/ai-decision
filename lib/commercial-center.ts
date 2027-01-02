import { center44 } from './center44'
import { touches44 } from './sequence44'
import { center43 } from './center43'
import { center42 } from './center42'
import { operations41 } from './operations41'
import { hour, type Binding, type Decision } from './domain'
import { readFinance } from './experiment-finance'
import { sendCost } from './experiment-impact'
import type { ExperimentReport } from './experiment-report'
import { businessPlan } from './commercial-plan'
import type { Store } from './store'

export type CycleState = {
  at: number
  next: number
  model: string
  trained: number
  status: string
  error?: string
  candidate?: { run: string; version: string }
  failures?: number
  tier?: number
  recovery?: number
  pending: number
}
export const cycleScope = 'commercial-cycles'
export function cycleState(s: Store, b: Binding): CycleState | undefined {
  const value = s.get('meta', b.id, cycleScope)
  return value ? JSON.parse(value) : undefined
}
export function commercialCenter(s: Store, b: Binding, r: ExperimentReport, decisions: Decision[]) {
  const p = b.config,
    e = p.experiment!,
    program = e.optimization!.intelligence!.program!,
    q = r.confirmation!,
    v = r.autonomy!
  const rows = decisions.filter((d) => d.eval.arm)
  const ledger = readFinance(s, b, rows)
  const usable = !!(
    v.reconciled &&
    ledger.status === 'ready' &&
    q.pairs[0]?.netCents != null &&
    !v.risk.stop &&
    !b.paused &&
    !r.allocationWarning &&
    q.status !== 'blocked'
  )
  const segment = p.features.find((f) => f.name === program.segment)
  const clicks = new Set(s.all('meta', 'clicks:' + b.id))
  const facts = rows.map((d) => {
    const price = e.economics,
      bill = ledger.users.get(d.id)
    const send = price?.sendCostCents == null ? null : sendCost(d, price.sendCostCents)
    const net =
      usable && price?.aiCostCents != null && bill && send != null
        ? bill.revenueCents - bill.costCents - send - (d.eval.arm === 'ai' ? price.aiCostCents : 0)
        : null
    const x = segment && d.eval.features[segment.name]
    return {
      arm: d.eval.arm!,
      action: d.eval.action,
      net,
      clicked: touches44(d).some((t) => clicks.has(t.id)),
      group: !segment
        ? '全部'
        : typeof x !== 'number'
          ? '缺失'
          : x >= segment.max / 2
            ? '≥ ' + segment.max / 2
            : '< ' + segment.max / 2,
    }
  })
  const sum = (xs: typeof facts) =>
    xs.length && xs.every((x) => x.net != null) ? xs.reduce((a, x) => a + x.net!, 0) : null
  const segments = [...new Set(facts.map((d) => d.group))].map((name) => {
    const group = facts.filter((x) => x.group === name)
    const ai = group.filter((d) => d.arm === 'ai'),
      manual = group.filter((d) => d.arm === 'manual')
    const left = sum(ai),
      right = sum(manual)
    return {
      name,
      ai: ai.length,
      manual: manual.length,
      delta:
        left != null && right != null && Math.min(ai.length, manual.length) >= 30
          ? left / ai.length - right / manual.length
          : null,
    }
  })
  const bank = program.bank.map((a) => {
    const xs = facts.filter((d) => d.action === a.action && d.arm === 'ai')
    const used = s.get('clock', a.incentive, 'stock:' + b.id) ?? 0
    return {
      ...a,
      remaining: a.stock == null ? null : Math.max(0, a.stock - used),
      assigned: xs.length,
      clicked: xs.filter((x) => x.clicked).length,
      net: sum(xs),
    }
  })
  const capture = s.get('clock', 'through', 'clicks:' + b.id) ?? 0
  const state = cycleState(s, b)
  const approved =
    e.confirmation!.mode === 'commercial' &&
    v.commercial &&
    !!state &&
    !state.error &&
    !state.pending &&
    (!program.autopilot || !state.recovery) &&
    state.next + 60000 > s.now() &&
    s.env === 'test' &&
    q.statistics?.status === 'positive' &&
    (!b.contest || q.contest?.status === 'positive')
  const plan = businessPlan(
    p,
    undefined,
    undefined,
    v.layers.some((l) => l.cells.every((c) => c.prior > 0)),
  )
  const issues = v.checks
    .filter((c) => !c.ok && !(s.now() >= b.end && c.stage === '入组' && c.name !== '学习任务'))
    .map((c) => c.name + ' · ' + c.detail)
  const pairs = q.pairs
    .filter((pair) => pair.left === 'ai')
    .map((pair) => {
      const stats = q.statistics?.comparisons.find((t) => t.left === pair.left && t.right === pair.right)
      const allowed = usable && r.final && !b.contest
      return {
        against: pair.right,
        conversions:
          allowed || (r.final && !b.contest && v.reconciled && q.status !== 'blocked')
            ? pair.conversions
            : null,
        revenue: allowed ? pair.revenueCents : null,
        cost: allowed ? pair.costCents : null,
        net: allowed ? pair.netCents : null,
        roi: allowed && !stats?.roiUnstable ? pair.roi : null,
        interval: allowed ? stats?.interval : null,
      }
    })
  const strategicSilence = rows.filter(
    (d) =>
      d.eval.arm === 'ai' &&
      d.eval.action === 'no_action' &&
      d.eval.assignment?.baseline !== 'no_action' &&
      d.eval.adaptiveLearning?.releaseRate &&
      !d.eval.adaptiveLearning.probe,
  ).length
  const counts = {
    assigned: rows.length,
    sent: rows
      .flatMap(touches44)
      .filter((d) => d.hermes?.sent || d.delivery === 'sent' || d.delivery === 'delivered').length,
    delivered: r.reconciliation?.delivered ?? 0,
    clicked: capture ? facts.filter((v) => v.clicked).length : null,
    converted:
      r.reconciliation?.passed && r.ready === r.assigned && rows.length
        ? r.arms.reduce((acc, a) => acc + a.converted, 0)
        : null,
    ledger: q.finance.summary.settled,
    strategicSilence,
  }
  const action =
    v.risk.stop || b.paused || q.status === 'negative'
      ? '停止入组并核查'
      : approved
        ? '已通过商业验证，按授权放量'
        : !rows.length
          ? s.env === 'simulation'
            ? '等待模拟入组'
            : v.intake
              ? '等待真实入组'
              : '补齐入组配置'
          : !v.reconciled
            ? '补齐执行与财务证据'
            : e.confirmation!.mode === 'pilot'
              ? '评估候选，独立验证'
              : '保持冻结，复查统计结论'
  return {
    ...(program.autopilot?.journey?.sequence && {
      sequence: center44(
        s,
        b,
        r,
        rows,
        facts,
        usable && r.final && !b.contest && r.ready === r.assigned,
      ),
    }),
    ...(program.autopilot?.journey && {
      journey: center43(s, b, r, rows, facts, usable && r.final && !b.contest),
    }),
    ...(program.autopilot && {
      autonomous: center42(s, b, r, rows, facts, usable && r.final && !b.contest, state),
    }),
    operations: program.adaptive
      ? operations41(s, b, r, rows, usable && r.final && !b.contest)
      : undefined,
    simulation: s.env === 'simulation',
    contest: !!b.contest,
    approved: !!approved,
    action,
    plan,
    counts,
    bank,
    issues,
    pairs,
    segments,
    segment: segment?.name,
    cycle: state,
    clickThrough: capture,
    window: p.hours * hour,
    qualified: usable,
  }
}
