import { hour, type Binding, type Decision } from './domain'
import { type Store } from './store'
import { permit42 } from './permit42'
import { history42 } from './timing42'
import { plan42 } from './policy42'
import type { ExperimentReport } from './experiment-report'
import { manualLock } from './baseline41'
import { shadowModel } from './parallel-learning'
import type { CycleState } from './commercial-center'

export function center42(
  s: Store,
  b: Binding,
  r: ExperimentReport,
  rows: Decision[],
  facts: { net: number | null }[],
  ready: boolean,
  state?: CycleState,
) {
  const p = b.config,
    a = r.adaptiveLearning!,
    v = r.autonomy!,
    q = r.confirmation!
  const config = p.experiment!.optimization!.intelligence!.program!.autopilot!
  const sim = s.env === 'simulation'
  const permit = permit42(s, b)
  const history = history42(s, b),
    lock = manualLock(s, b)
  const model = s.model(b.id),
    shadow = shadowModel(s, b.id)
  const criteria = v.checks.filter((x) => x.stage === '入组')
  const table = config.hours.map((slot) => {
    const subset = rows.flatMap((d, i) =>
      d.eval.usage?.window42?.hour === slot ? [{ d, net: facts[i].net }] : [],
    )
    const mean = (arm: string) => {
      const list = subset.filter((x) => x.d.eval.arm === arm)
      return !ready || list.length < 30 || list.some((x) => x.net == null)
        ? null
        : list.reduce((n, x) => n + x.net!, 0) / list.length
    }
    const ai = mean('ai'),
      manual = mean('manual'),
      silent = mean('holdout')
    const sent = subset.filter(
      ({ d }) => d.hermes?.sent || d.delivery === 'sent' || d.delivery === 'delivered',
    ).length
    return {
      hour: slot,
      assigned: subset.length,
      sent,
      learned: subset.filter(({ d }) => d.eval.usage!.window42!.learned).length,
      vsManual: ai != null && manual != null ? ai - manual : null,
      vsSilent: ai != null && silent != null ? ai - silent : null,
    }
  })
  const counts = { switch: 0, retain: 0, suppress: 0, probe: 0, protected: 0 }
  for (const d of rows) {
    const x = d.eval.adaptiveLearning
    if (!x) continue
    if (x.probe) counts.probe++
    else if (x.stage !== 'confirmed' || !x.candidate?.guard) counts.protected++
    else if (x.candidate.guard.reason === 'switch') counts.switch++
    else if (x.candidate.guard.reason === 'suppress') counts.suppress++
    else counts.retain++
  }
  // The meta store encodes strings as JSON strings.
  const waiting = config.journey
    ? rows
        .flatMap((d) => [d, ...(d.steps44 ?? [])])
        .flatMap((d) =>
          d.dispatch43 && !d.attempts && !d.dispatch43.exit && d.write === 'pending'
            ? [d.dispatch43.planned]
            : [],
        )
    : s
        .all('meta', 'schedule42:' + b.id)
        .map((x) => JSON.parse(x).due as number)
        .filter((t) => t > s.now() && t < b.end)
  const stages = [
    { name: '人工基线', n: lock?.locked ? lock.count : 0 },
    { name: '消息反馈', n: r.reconciliation?.confirmed ?? 0 },
    { name: '行为探测', n: (model.valueModel?.early?.samples ?? 0) + a.training },
    { name: '付费探测', n: a.layers.reduce((n, l) => n + (l.payers ?? 0), 0) },
    { name: '验证通过的模型层', n: a.layers.filter((l) => l.passed).length },
  ]
  const stage = a.blocked ? 0 : stages.reduce((max, x, i) => (x.n ? i : max), 0)
  const timeline = s
    .all('meta', 'health42:' + b.id)
    .map(
      (x) =>
        JSON.parse(x) as {
          at: number
          model: string
          alert: string
          n: number
          failures: number
          waiting: number
          status: string
        },
    )
    .sort((x, y) => y.at - x.at)
    .slice(0, 12)
  const source = v.layers.some((l) => l.cells.length > 0 && l.cells.every((c) => c.prior > 0))
  const plan = plan42(p, undefined, undefined, undefined, source)
  const alerts = s.get('meta', b.id, 'alert42') || state?.error || null
  const missing = criteria.filter((x) => !x.ok)
  const reason = sim
    ? '合成演练，不允许真实放量'
    : v.risk.stop || b.paused
      ? '已停止入组，请复核安全信号'
      : alerts
        ? '先处理后台告警和积压'
        : !r.final && missing.length
          ? '先处理' + missing[0].name + '，再重新检查入组条件'
          : !rows.length
            ? '等待首批合格用户'
            : !v.reconciled
              ? '核对回执、静默、退款和零订单账单'
              : a.pilot
                ? state?.candidate
                  ? '用新用户验证冻结候选'
                  : plan.advice
                : q.status === 'negative'
                  ? '停止扩大流量并复核损失'
                  : q.statistics?.status === 'positive'
                    ? '检查授权和预算，按档位复核净收益'
                    : '证据不足，保持冻结'
  return {
    plan,
    reason,
    stage,
    stages,
    table,
    counts,
    waiting: waiting.length,
    next: waiting.reduce<number | null>((x, t) => (x == null ? t : Math.min(x, t)), null),
    source: history?.version.slice(0, 12),
    priorProbes: rows.filter(
      (d) => d.eval.adaptiveLearning?.probe && d.eval.adaptiveLearning.historyHint,
    ).length,
    online: permit.online,
    active: permit.active,
    expires: permit.until,
    platform: permit.status,
    heartbeat: permit.heartbeat,
    total: criteria.length,
    passed: criteria.length - missing.length,
    alerts,
    timeline,
    feed: s.get('clock', b.id, 'cursor42') ?? 0,
    received: s.get('clock', b.id, 'pulled42') ?? null,
    trained: model.n,
    model: model.id,
    shadow: shadow ? { id: shadow.id, n: shadow.n } : undefined,
    candidate: state?.candidate?.run,
    observed: rows.filter((d) => d.at + p.hours * hour <= s.now()).length,
    routed: rows.filter((d) => d.write === 'accepted').length,
    matched: r.reconciliation?.confirmed ?? 0,
    expected: r.reconciliation?.expected ?? 0,
    booked: q.finance.summary.settled,
    models: a.history.slice(-8),
    confirmed: ready && !a.pilot && q.statistics?.status === 'positive',
  }
}
