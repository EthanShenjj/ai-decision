import type { Binding, Decision } from './domain'
import type { Store } from './store'
import type { ExperimentReport } from './experiment-report'
import { touches44 } from './sequence44'
import { manualLock } from './baseline41'
import { ladderPlan } from './adaptive41'
import { routeValue } from './paths'
import { isCoffeebarExperiment } from './coffeebar-v310'

// A reviewable local draft. Entry filters, credentials, approved creative
// and scheduling remain the operator's responsibility in Hermes.
export function flowDraft(b: Binding) {
  const p = b.config,
    e = p.experiment!,
    bank = e.optimization!.intelligence!.program!.bank
  const nodes = [
    { id: 'entry', type: 'entry', population: p.population },
    {
      id: 'assign',
      type: 'webhook_push',
      method: 'POST',
      endpoint: '/api/v1/webhooks/hermes/' + b.id + '?env=test',
      params: { run_id: p.run },
      identity: p.identity,
      fields: p.actions.map((a) => a.condition).filter(Boolean),
    },
    { id: 'route', type: 'property_split', property: p.property },
    ...bank.map((v) => ({
      id: 'send_' + v.action,
      name: v.action,
      type: v.channel + '_push',
      content: v.content,
      incentive: v.incentive,
    })),
    { id: 'end', type: 'end' },
  ]
  const edges = [
    { source: 'entry', target: 'assign' },
    { source: 'assign', target: 'route', on: 'success' },
    { source: 'assign', target: 'end', on: 'failure' },
    ...bank.flatMap((v) => [
      { source: 'route', target: 'send_' + v.action, equals: routeValue(p, v.action) },
      { source: 'send_' + v.action, target: 'end' },
    ]),
    { source: 'route', target: 'end', equals: routeValue(p, 'no_action') },
    { source: 'route', target: 'end', on: 'otherwise' },
  ]
  return {
    format: 'looptavi-hermes-plan-v1',
    project: isCoffeebarExperiment(p) ? 1772 : undefined,
    flowName: p.run,
    publish: false,
    ...(p.experiment?.optimization?.intelligence?.program?.autopilot && {
      execution: {
        version: p.experiment.optimization.intelligence.program.autopilot.journey?.sequence
          ? '4.4'
          : p.experiment.optimization.intelligence.program.autopilot.journey
            ? '4.3'
            : '4.2',
        timeZone: 'Asia/Shanghai',
        entry: 'repeat_trigger',
        ...(p.experiment.optimization.intelligence.program.autopilot.journey && {
          ...(p.experiment.optimization.intelligence.program.autopilot.journey.sequence && {
            continuation: 'confirmed_message_only',
            identity: 'decision_id',
            ledger: 'root_decision_id',
          }),
          assignmentAt: 'first_eligible',
          retryAt: 'planned_hour',
          pendingBranch: 'exit_flow',
        }),
        policy: p.experiment.optimization.intelligence.program.autopilot,
        failClosed: true,
        requiresApproval: true,
      },
    }),
    assignment: {
      owner: 'webhook',
      plan: b.confirmationPlan!.version,
      ai: e.ai,
      manual: e.manual,
      holdout: e.holdout,
    },
    nodes,
    edges,
    events: [p.event, 'sent', 'delivered', 'click', 'payment', 'refund', 'unsubscribe', 'complaint'],
  }
}

export function operations41(
  s: Store,
  b: Binding,
  r: ExperimentReport,
  rows: Decision[],
  ready: boolean,
) {
  const p = b.config,
    q = r.confirmation!,
    v = r.autonomy!,
    m = manualLock(s, b)
  const table = new Map<
    string,
    { from: string; to: string; n: number; explored: number; changed: number }
  >()
  const sent = (d: Decision) => !!d.hermes?.sent || d.delivery === 'delivered' || d.delivery === 'sent'
  const arms = r.arms.map((a) => {
    const group = rows.filter((x) => x.eval.arm === a.arm)
    const bill = q.arms.find((x) => x.arm === a.arm)!
    return {
      arm: a.arm,
      n: group.length,
      sent: group.flatMap(touches44).filter(sent).length,
      converted: v.reconciled && r.final ? a.converted : null,
      cost: ready ? bill.costCents : null,
      net: ready ? bill.netCents : null,
      revenue: ready ? bill.revenueCents : null,
    }
  })
  const ai = arms.find((a) => a.arm === 'ai')!,
    manual = arms.find((a) => a.arm === 'manual')!
  const avoided = ready && ai.n && manual.n ? (manual.sent * ai.n) / manual.n - ai.sent : null
  const matched = rows.filter((x) => m?.locked && x.eval.assignment?.manualVersion === m.version).length
  const tiers = [0, 0, 0, 0]
  for (const d of rows) {
    if (d.eval.arm !== 'ai' || !d.eval.assignment) continue
    const from = d.eval.assignment.baseline,
      to = d.eval.action,
      key = from + '>' + to
    const row = table.get(key) ?? { from, to, n: 0, explored: 0, changed: 0 }
    row.n++
    if (d.eval.adaptiveLearning?.probe) row.explored++
    else if (from !== to) row.changed++
    tiers[d.eval.adaptiveLearning?.tier ?? 0]++
    table.set(key, row)
  }
  const layers = Object.values(s.model(b.id).valueModel?.strata ?? {}).map((l) => ({
    candidates: l.candidates,
    passed: l.passed,
    samples: l.samples,
    weights: Object.entries(l.armBlends ?? {}).map(([action, x]) => ({
      action,
      tier: x.tier,
      weights: x.weights,
      error: x.error,
    })),
    local: l.hierarchy?.level ?? 0,
  }))
  const intervals = q.statistics?.comparisons
    .filter((t) => t.left === 'ai')
    .map((t) => ({
      right: t.right,
      low: ready ? t.interval?.low : undefined,
      high: ready ? t.interval?.high : undefined,
    }))
  const recovery = r.reconciliation!
  const observed = s.get('meta', b.id, 'flow-check41')
  const scan = observed
    ? (JSON.parse(observed) as {
        checked: number
        matched: number
        scanned: number
        fingerprint?: string
      })
    : undefined
  return {
    manual: m,
    matched,
    arms,
    avoided,
    tiers,
    layers,
    transitions: [...table.values()].sort((a, b) => b.n - a.n),
    intervals,
    confidence: q.statistics?.confidence,
    status: q.label,
    draft: flowDraft(b),
    scan,
    plan: ladderPlan(
      p,
      undefined,
      undefined,
      v.layers.some((l) => l.cells.length > 0 && l.cells.every((c) => c.prior > 0)),
    ),
    checks: v.checks.filter((x) => x.stage === '入组'),
    ready: v.intake && !!m?.locked,
    missing: recovery.missing,
    unexpected: recovery.unexpected,
    history: s
      .all('meta', 'history41:' + b.id)
      .slice(-12)
      .map(
        (x) =>
          JSON.parse(x) as {
            at: number
            status: string
            model: string
            trained: number
            failures: number
            tier: number
          },
      ),
    // Do not count sends withheld by the policy as incremental conversions.
    qualified: ready,
    modelFrozen: p.experiment!.confirmation!.mode !== 'pilot',
  }
}
