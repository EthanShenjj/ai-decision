import { z } from 'zod'
import { check, hour, player, timestamp, type Binding } from './domain'
import { digest, type Store } from './store'
import { cycleScope, cycleState, type CycleState } from './commercial-center'
import { refreshValueModel } from './value-learning'
import { candidateModel, shadowModel } from './parallel-learning'
import { reviewRelease } from './rollout'
import { buildExperimentReport } from './experiment-report'
import { isCoffeebarExperiment, experimentPopulationPrefix } from './coffeebar-v310'
import { importFinance } from './experiment-finance'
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
    const d = s.get('decision', v.player_key, b.id)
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
  }
  const through = Math.max(s.get('clock', 'through', ns) ?? 0, batch.complete_through)
  s.put('clock', 'through', through, ns)
  return { unique: s.all('meta', ns).length, through }
}

// Inbox import is committed per immutable source batch. A retry cannot double-charge.
// Quarantine outcomes from Hermes and finance must survive a failing downstream job.
const file = z.strictObject({
  id: player,
  run: player,
  kind: z.enum(['hermes', 'safety', 'clicks', 'finance', 'conversion']),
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
  if (job.kind === 'conversion') {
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
  const state: CycleState = {
    at: now,
    next:
      now +
      (error || pending ? 5 : s.env === 'test' ? Math.min(20, cfg.cadenceMinutes) : cfg.cadenceMinutes) *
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
  const prev = cycleState(s, b)
  if (prev?.status !== state.status || prev.model !== state.model || prev.error !== state.error)
    s.log('V4.0 · ' + state.status + ' · ' + state.model, id)
  s.put('meta', id, JSON.stringify(state), cycleScope)
  return state
}
export function candidateDraft(s: Store, b: Binding, version: string) {
  const last = cycleState(s, b)
  check(last?.candidate?.version === version && !last.error && !last.pending, 'CANDIDATE_CHANGED')
  check(s.env !== 'test' || last.next + 60000 > s.now(), 'V400_WORKER_STALE')
  const next = runCycle(s, b.id).candidate
  check(next?.version === version, 'CANDIDATE_CHANGED')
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
