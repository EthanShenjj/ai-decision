import { deferClick44, touches44 } from './sequence44'
import { snapshot44 } from './center44'
import { closeQueue43 } from './journey43'
import { importHistory42 } from './timing42'
import { importManual } from './baseline41'
import { z } from 'zod'
import { check, hour, player, timestamp, type Binding } from './domain'
import { digest, type Store } from './store'
import { cycleScope, cycleState, type CycleState } from './commercial-center'
import { refreshValueModel } from './value-learning'
import { candidateModel, shadowModel } from './parallel-learning'
import { reviewRelease } from './rollout'
import { buildExperimentReport } from './experiment-report'
import { isCoffeebarExperiment, experimentPopulationPrefix } from './coffeebar-v310'
import { importFinance, readFinance } from './experiment-finance'
import { importHermes, feedbackConfigured } from './hermes-reconciliation'
import { ingest, settle } from './feedback'
import { importSafety } from './live-risk'

const clickBatch = z.strictObject({
  run_id: player,
  complete_through: timestamp,
  clicks: z
    .array(
      z.strictObject({
        event_id: player,
        player_key: player,
        decision_id: player,
        message_id: player,
        occurred_at: timestamp,
      }),
    )
    .max(5000),
})
// A click must refer to the original sent message. Ignore these diagnostics in the reward.
export function importClicks(s: Store, b: Binding, raw: unknown) {
  const batch = clickBatch.parse(raw)
  check(
    b.config.experiment?.optimization?.intelligence?.program &&
      batch.run_id === b.config.run &&
      batch.complete_through >= b.start &&
      batch.complete_through <= s.now(),
    'CLICK_SCOPE',
  )
  const ns = 'clicks:' + b.id
  for (const v of batch.clicks) {
    const root = s.get('decision', v.player_key, b.id)
    const d = root?.id === v.decision_id ? root : root?.steps44?.find((t) => t.id === v.decision_id)
    check(
      d?.id === v.decision_id &&
        d.hermes?.message === v.message_id &&
        d.eval.arm &&
        d.eval.action !== 'no_action' &&
        d.executions?.some((e) => ['sent', 'delivered'].includes(e.delivery) && e.at <= v.occurred_at) &&
        v.occurred_at >= d.at &&
        v.occurred_at < d.at + b.config.hours * hour &&
        v.occurred_at <= batch.complete_through,
      'CLICK_MISMATCH',
    )
    const id = digest(v),
      prior = s.get('meta', v.event_id, ns + ':events')
    check(!prior || prior === id, 'CLICK_CONFLICT')
    s.put('meta', v.event_id, id, ns + ':events')
    s.put('meta', d.id, d.id, ns)
    if (
      root &&
      root.steps44?.length &&
      root.steps44.at(-1)?.parent44 &&
      root.steps44.at(-1)?.attempts === 0 &&
      (root.steps44.at(-2) ?? root).id === d.id
    ) {
      deferClick44(b, root.steps44.at(-1)!, v.occurred_at)
      s.put('decision', root.player, root, b.id)
    }
  }
  const through = Math.max(s.get('clock', 'through', ns) ?? 0, batch.complete_through)
  s.put('clock', 'through', through, ns)
  if (b.config.experiment?.optimization?.intelligence?.program?.adaptive)
    s.put('clock', b.id, 1, 'wake41')
  return { unique: s.all('meta', ns).length, through }
}

// Inbox import is committed per immutable source batch. A retry cannot double-charge.
// Quarantine outcomes from Hermes and finance must survive a failing downstream job.
const file = z.strictObject({
  id: player,
  run: player,
  kind: z.enum(['hermes', 'safety', 'clicks', 'finance', 'conversion', 'manual', 'history']),
  body: z.record(z.string(), z.unknown()),
})
export function applyBatch(s: Store, b: Binding, input: unknown) {
  const job = file.parse(input)
  check(
    b.config.experiment?.optimization?.intelligence?.program && job.run === b.config.run,
    'JOB_SCOPE',
  )
  if (s.env === 'test') check(feedbackConfigured(), 'FEEDBACK_TOKEN_REQUIRED')
  const scope = 'inbox:' + b.id + ':' + job.kind
  const ref = digest(job),
    prior = s.get('meta', job.id, scope)
  check(!prior || prior === ref, 'JOB_CONFLICT')
  if (prior) return 'duplicate'
  const payload = job.body
  if (job.kind === 'history') importHistory42(s, b, payload)
  else if (job.kind === 'manual') importManual(s, b, payload)
  else if (job.kind === 'conversion') {
    check(
      payload.source_id === b.config.source &&
        payload.population_id === b.config.population &&
        payload.event_name === b.config.event,
      'JOB_SCOPE',
    )
    check(!ingest(s, payload).errors.length, 'JOB_EVENTS')
    settle(s, undefined, b.id)
  } else if (job.kind === 'finance') {
    if (importFinance(s, b, payload).status === 'blocked') return 'blocked'
  } else if (job.kind === 'hermes') {
    const result = importHermes(s, b, payload)
    if (result.anomalies || result.coverageError) return 'blocked'
  } else if (job.kind === 'safety') importSafety(s, b, payload)
  else importClicks(s, b, payload)
  s.put('meta', job.id, ref, scope)
  return 'accepted'
}

export function runCycle(s: Store, id: string, pending = 0, error?: string) {
  const b = s.get('binding', id)
  const cfg = b?.config.experiment?.optimization?.intelligence?.program
  check(b && cfg, 'V400_REQUIRED')
  const rows = s.all('decision', id)
  closeQueue43(s, b, rows)
  const pilot = b.config.experiment!.confirmation!.mode === 'pilot'
  const now = s.now()
  if (!pending && !error) {
    refreshValueModel(s, b, rows)
    if (b.rollout?.status === 'active') reviewRelease(s, s.get('binding', id)!)
  }
  const live = s.get('binding', id)!
  const report = buildExperimentReport(s, live)
  const model = pilot ? s.model(id) : shadowModel(s, id)
  const q = report.confirmation!
  const eligible =
    !live.rollout &&
    !live.paused &&
    !pending &&
    !error &&
    now >= live.end &&
    report.final &&
    report.autonomy!.reconciled &&
    !report.adaptiveLearning?.blocked &&
    !['blocked', 'waiting'].includes(q.status) &&
    !s.get('meta', id, 'risk-stop') &&
    (b.config.experiment!.adaptiveLearning!.objective === 'conversion' ||
      q.finance.status === 'ready') &&
    Object.values(model?.valueModel?.strata ?? {}).some((l) => l.ready && l.passed && l.offline) &&
    !!candidateModel(s, id)
  const version = model && digest(model)
  const prev = cycleState(s, b)
  const failures = error || pending ? (prev?.failures ?? 0) + 1 : 0
  const tier = Math.max(
    0,
    ...Object.values(model?.valueModel?.strata ?? {}).flatMap((l) =>
      l.passed
        ? Object.values(l.armBlends ?? {}).map((v) => v.tier)
        : [model?.valueModel?.probes41?.[JSON.stringify(l.candidates)]?.level ?? 0],
    ),
  )
  const recovery = report.reconciliation?.issues.filter((x) => x.code === 'missing') ?? []
  const refundHours = Math.max(
    b.config.experiment!.confirmation!.refundHours,
    s.env === 'test' && isCoffeebarExperiment(b.config) ? 168 : 0,
  )
  const mature =
    cfg.adaptive && q.finance.status !== 'ready'
      ? rows.filter((d) => d.eval.arm && now >= d.at + (b.config.hours + refundHours) * hour)
      : []
  const settled = mature.length ? readFinance(s, b, mature).users : undefined
  const finance = mature.filter((d) => !settled?.has(d.id)).map((d) => d.id)
  const state: CycleState = {
    ...(cfg.adaptive && { failures, tier, recovery: recovery.length + finance.length }),
    at: now,
    next:
      now +
      (error || pending
        ? cfg.adaptive
          ? Math.min(15, 2 ** Math.min(4, failures - 1))
          : 5
        : s.env === 'test'
          ? Math.min(cfg.autopilot ? 5 : 20, cfg.cadenceMinutes)
          : cfg.cadenceMinutes) *
        60000,
    model: model?.id ?? '未训练',
    trained: model?.n ?? 0,
    pending,
    error,
    status:
      error || pending
        ? '等待补偿'
        : live.paused
          ? '已暂停'
          : eligible
            ? '候选已生成'
            : live.rollout?.status === 'active'
              ? '放量监控'
              : report.center!.action,
    candidate:
      eligible && version ? { version, run: 'NEXT_' + digest([id, version]).slice(0, 16) } : undefined,
  }
  if (cfg.adaptive) {
    s.put(
      'meta',
      id,
      JSON.stringify({
        run: b.config.run,
        binding: id,
        asOf: now,
        // Local reconciliation index, never a send request. Match only on
        // unique keys. Neither day-level reports nor a route imply delivery.
        ...(cfg.autopilot?.journey?.sequence && {
          assignments: rows
            .filter((d) => d.eval.arm)
            .map((d) => ({
              account_ref: digest([b.config.run, d.player]),
              root_decision_id: d.id,
              assigned_at: d.at,
              messages: touches44(d).flatMap((t, i) =>
                t.write === 'accepted' && t.eval.action !== 'no_action' && t.dispatch43?.at
                  ? [
                      {
                        step: i + 1,
                        decision_id: t.id,
                        route: t.route,
                        action_id: t.eval.action,
                        requested_at: t.dispatch43.at,
                        message_id: t.hermes?.message,
                      },
                    ]
                  : [],
              ),
            })),
        }),
        hermes: recovery.map((x) => x.decisionId),
        finance,
      }),
      'backfill41',
    )
    if (
      !prev ||
      prev.model !== state.model ||
      prev.status !== state.status ||
      prev.failures !== failures ||
      prev.tier !== tier
    )
      s.put(
        'meta',
        digest([now, state]),
        JSON.stringify({
          at: now,
          model: state.model,
          status: state.status,
          trained: state.trained,
          tier,
          failures,
        }),
        'history41:' + id,
      )
  }
  if (prev?.status !== state.status || prev.model !== state.model || prev.error !== state.error)
    s.log(
      (cfg.autopilot?.journey?.sequence
        ? 'V4.4 · '
        : cfg.autopilot?.journey
          ? 'V4.3 · '
          : cfg.autopilot
            ? 'V4.2 · '
            : cfg.adaptive
              ? 'V4.1 · '
              : 'V4.0 · ') +
        state.status +
        ' · ' +
        state.model,
      id,
    )
  if (cfg.autopilot?.journey)
    s.put(
      'meta',
      id,
      JSON.stringify(state.candidate ? makeDraft(live, state.candidate) : null),
      'draft43',
    )
  if (cfg.autopilot?.journey?.sequence) snapshot44(s, live, state.status)
  s.put('meta', id, JSON.stringify(state), cycleScope)
  return state
}
export function candidateDraft(s: Store, b: Binding, version: string) {
  const last = cycleState(s, b)
  check(last?.candidate?.version === version && !last.error && !last.pending, 'CANDIDATE_CHANGED')
  check(s.env !== 'test' || last.next + 60000 > s.now(), 'V400_WORKER_STALE')
  const next = runCycle(s, b.id).candidate
  check(next?.version === version, 'CANDIDATE_CHANGED')
  return makeDraft(b, next)
}
function makeDraft(b: Binding, next: NonNullable<CycleState['candidate']>) {
  const version = next.version
  const p = structuredClone(b.config)
  p.run = next.run
  p.population = (isCoffeebarExperiment(b.config) ? experimentPopulationPrefix : 'parallel_') + p.run
  const e = p.experiment!,
    o = e.optimization!,
    c = e.confirmation!
  c.mode = e.adaptiveLearning!.objective === 'conversion' ? 'conversion' : 'commercial'
  if (c.mode === 'commercial' && !c.commercial)
    c.commercial = {
      sdCents: 0,
      manualGapCents: 0,
      holdoutGapCents: 0,
      manualMarginCents: 0,
      holdoutMarginCents: 0,
    }
  c.candidateBinding = b.id
  c.candidateDigest = version
  // The operator must specify the business margin and variance before publishing.
  o.autonomy!.riskAccepted = false
  o.intelligence!.seedAccepted = false
  return p
}
