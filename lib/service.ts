import { audienceFailures } from './constraints'
import {
  usageReader,
  reserveContact,
  reconcileContact,
  refreshEligibility,
  audienceFacts,
} from './quota'
import { randomInt } from 'node:crypto'
import { z } from 'zod'
import {
  initialWindow,
  usesReceipts,
  check,
  DomainError,
  hour,
  inputFeatures,
  player,
  schema,
  timestamp,
  type Batch,
  type Binding,
  type Decision,
  type Evaluation,
  type Item,
  type Policy,
  type Row,
} from './domain'
import { decisionModel, isLoginPolicy } from './login-model'
import { publicationLearning, refreshLearning } from './learning'
import { freezeDonor } from './history-v250'
import { assignProbe } from './monitoring'
import { attachWarmStart } from './warm-start'
import { routeValue } from './paths'
import { candidates, choose, eligible } from './engine'
import { servingModel } from './competition'
import { permit42 } from './permit42'
import { next44, reservation44 } from './sequence44'
import { schedule43, due43, config43 } from './journey43'
import { history42, timing42 } from './timing42'
import { manualAction } from './baseline41'
import { cycleState } from './commercial-center'
import { guardRisk, reserveRisk, stopRisk } from './live-risk'
import { scoreParallel } from './parallel-learning'
import { admitRelease, releaseBudget, reviewRelease } from './rollout'
import { hasPrices } from './value-routing'
import { lockPlan, checkExperimentConflict } from './confirmation'
import { routeExperiment, suppressRevoked } from './experiment'
import { connection, decideLLM } from './llm'
import { digest, Store, uid } from './store'
import { touchReader } from './multitouch'
import { profileAccounts, profileReceiverReady, usesProfileReceiver, writeProfile } from './ta-profile'
import { experimentPopulationPrefix, isCoffeebarExperiment } from './coffeebar-v310'
import { cachedTaFeatures } from './ta-features'
import { taFeatureNames } from './ta-feature-schema'
import { feedbackConfigured, flowMap, verifiedFlow41 } from './hermes-reconciliation'

export function binding(s: Store, id: string) {
  const b = s.get('binding', id)
  check(b, 'BINDING_NOT_FOUND', 'binding_id', 404)
  return b
}
function validateProject(s: Store, config: Policy) {
  if (
    s.env === 'test' &&
    ((config.experiment && usesProfileReceiver(config)) ||
      config.population.startsWith(experimentPopulationPrefix))
  )
    check(isCoffeebarExperiment(config), 'EXPERIMENT_PROFILE')
}
export function save(s: Store, input: unknown, expected: number) {
  const config = schema.parse(input),
    prev = s.get('draft', config.id)
  validateProject(s, config)
  check(!(config.warmStart || config.multiTouch) || !isLoginPolicy(config), 'SHARED_LEARNING')
  check(s.env !== 'test' || !usesProfileReceiver(config) || !config.revenue, 'SHARED_LEARNING')
  check(s.env !== 'test' || !usesProfileReceiver(config) || !usesReceipts(config), 'LOGIN_WINDOW_FIXED')
  if (
    s.env === 'test' &&
    usesProfileReceiver(config) &&
    config.actions.some((a) => a.attributionHours !== undefined)
  )
    check(
      config.hours === 72 && config.actions.every((a) => (a.attributionHours ?? 72) === 72),
      'LOGIN_WINDOW_FIXED',
    )
  check((prev?.revision ?? 0) === expected, 'REVISION_CONFLICT', 'revision', 409)
  check(
    s.env !== 'test' || (!config.monitor && config.learning !== 'recent') || !isLoginPolicy(config),
    'SHARED_LEARNING',
  )
  const draft = { config, revision: expected + 1 }
  s.put('draft', config.id, draft)
  return draft
}
export function publish(s: Store, id: string, revision: number, sample: Row, learningChange?: unknown) {
  const draft = s.get('draft', id)
  check(draft && draft.revision === revision, 'REVISION_CONFLICT', 'revision', 409)
  const p = draft.config,
    all = s.all('binding'),
    older = all.filter((b) => b.config.id === id)
  validateProject(s, p)
  player.parse(sample[p.identity])
  if (p.algorithm === 'llm') {
    connection(s, p.llm!.connection)
    candidates(p, sample)
  } else choose(p, sample, { id: 'preview', params: {} }, 12)
  check(
    !all.some((b) => b.config.run === p.run && (b.config.property === p.property || b.config.id === id)),
    'RUN_REUSED',
    'run',
  )
  check(
    !all.some((b) => b.config.property === p.property && b.config.id !== id && b.end > s.now()),
    'PROPERTY_CONFLICT',
    'property',
  )
  if (p.experiment?.confirmation)
    check(!all.some((v) => v.config.run === p.run && v.config.source === p.source), 'RUN_REUSED', 'run')
  check(!older.some((b) => b.end > s.now() && b.rollout?.status === 'active'), 'RELEASE_CONFLICT')
  const learning = publicationLearning(s, p, older, learningChange)
  if (isCoffeebarExperiment(p)) {
    check(!all.some((r) => r.config.population === p.population), 'RUN_REUSED', 'run')
    check(
      !s.all('receipt', p.source).some((r) => r.population_id === p.population),
      'RUN_REUSED',
      'population',
    )
  }
  for (const old of older)
    if (old.end > s.now()) {
      old.end = s.now()
      s.put('binding', old.id, old)
      s.log('切换轮次，停止新激活', old.id)
    }
  const b: Binding = {
    id: s.bindingId(),
    config: p,
    version: older.length + 1,
    revision,
    start: s.now(),
    end: s.now() + p.validHours * hour,
    paused: false,
    ...learning,
  }
  if (p.experiment?.confirmation) b.end = b.start + p.validHours * hour
  lockPlan(s, b)
  attachWarmStart(s, b)
  freezeDonor(s, b, older)
  s.put('binding', b.id, b)
  const joint = p.revenue?.uplift?.v250
  if (older.length || p.monitor || b.warmStart || joint?.donorId || joint?.intelligent)
    refreshLearning(s, b)
  s.log('发布 V' + b.version + ' · ' + p.run, b.id)
  if (p.experiment) {
    const { ai, manual, holdout, priority } = p.experiment
    s.log(
      '自动实验 · AI ' +
        ai +
        '% · 人工 ' +
        manual +
        '% · 不触达 ' +
        holdout +
        '% · 人工顺序 ' +
        priority.join(' → '),
      b.id,
    )
  }
  if (b.learningEpoch) {
    const change = b.learningChange
    const message = change
      ? (change.action === 'reset' ? '重新学习' : '恢复历史') + ' · ' + change.reason
      : ''
    s.log(
      [p.learning === 'recent' ? '近期优先' : '累计学习', '学习起点 V' + b.learningEpoch, message]
        .filter(Boolean)
        .join(' · '),
      b.id,
    )
  }
  return b
}
export function pause(s: Store, b: Binding, paused: boolean, reason: string) {
  check(b.end > s.now(), 'RUN_EXPIRED')
  check(!b.rollout || b.rollout.status === 'active', 'RELEASE_STOPPED')
  if (!paused) check(!s.get('meta', b.id, 'risk-stop'), 'SAFETY_STOP')
  b.paused = paused
  s.put('binding', b.id, b)
  if (b.config.monitor?.autoAdapt) refreshLearning(s, b)
  s.log((paused ? '暂停 · ' : '恢复 · ') + reason, b.id)
}
function active(s: Store, b: Binding) {
  check(!b.paused, 'PAUSED')
  check(b.start <= s.now() && b.end > s.now(), 'RUN_EXPIRED')
}
export function precompute(s: Store, b: Binding, rows: Row[], token: string, preview = false) {
  check(b.config.mode === 'batch', 'NOT_BATCH')
  check(b.config.algorithm !== 'llm' || preview, 'LLM_REQUIRED')
  const p = b.config,
    model = s.model(b.id),
    at = s.now(),
    usage = usageReader(s, p, at),
    touches = touchReader(s, p, at),
    seen = new Set<string>()
  const id = 'P' + digest([b.id, token]).slice(0, 16),
    hash = digest(rows),
    prev = s.get('batch', id, b.id)
  if (prev) {
    check(prev.digest === hash, 'IDEMPOTENCY_CONFLICT', 'idempotency_key', 409)
    return prev
  }
  active(s, b)
  check(!b.batch || preview, 'BATCH_LOCKED')
  const result: Batch = {
    id,
    binding: b.id,
    at,
    digest: hash,
    rows: rows.map((row, i) => {
      const value = row[p.identity],
        raw = row.expires_at
      const base = {
        line: i + 2,
        id: id + '-' + (i + 2),
        at,
        player: player.safeParse(value).success ? String(value) : '',
        expires: b.end,
      }
      try {
        check(base.player, 'IDENTITY_INVALID', p.identity)
        check(!seen.has(base.player), 'DUPLICATE_PLAYER', p.identity)
        seen.add(base.player)
        if (raw != null && raw !== '') {
          const expiry = timestamp.safeParse(raw)
          check(expiry.success && Number.isFinite(expiry.data), 'INVALID_TIME', 'expires_at')
          base.expires = Math.min(b.end, expiry.data)
          check(base.expires > at, 'PRECOMPUTE_EXPIRED', 'expires_at')
        }
        if (p.algorithm === 'llm') {
          candidates(p, row)
          return base
        }
        const selected = routeExperiment(
          b.id,
          base.player,
          p,
          row,
          model,
          preview ? i + 1 : randomInt(2 ** 32),
          usage.read(base.player, i / rows.length),
          touches(base.player),
          at,
        )
        const evaluation = preview ? selected : assignProbe(s, b, base.player, at, selected)
        usage.add(evaluation.action)
        return { ...base, eval: evaluation }
      } catch (e) {
        if (!(e instanceof DomainError)) throw e
        return { ...base, error: e.code + ' ' + e.field }
      }
    }),
  }
  if (!preview) s.put('batch', id, result, b.id)
  return result
}
// Never hold a SQLite transaction while waiting for a model response.
function reserve(s: Store, slot: string, ttl: number) {
  const now = Date.now()
  const until = Number(s.get('meta', slot, 'inference') ?? 0)
  check(until < now, 'LLM_IN_PROGRESS')
  const ticket = String(now + ttl)
  s.put('meta', slot, ticket, 'inference')
  return ticket
}
function release(s: Store, slot: string, ticket: string) {
  s.db
    .prepare("DELETE FROM meta WHERE scope='inference' AND id=? AND data=?")
    .run(slot, JSON.stringify(ticket))
}
export async function computeBatch(s: Store, b: Binding, rows: Row[], token: string, preview: boolean) {
  if (b.config.algorithm !== 'llm' || preview) return s.tx(() => precompute(s, b, rows, token, preview))
  const result = s.tx(() => precompute(s, b, rows, token, true))
  if (s.get('batch', result.id, b.id)) return result
  check(!b.batch, 'BATCH_LOCKED')
  check(!result.rows.some((r) => r.error), '请先预检 CSV 并修复错误行')
  const config = connection(s, b.config.llm!.connection)
  const slot = result.id
  const ticket = s.tx(() => reserve(s, slot, (config.timeout + 2) * 1000 * rows.length))
  try {
    const usage = usageReader(s, b.config, result.at)
    let next = 0
    async function worker() {
      while (next < rows.length) {
        const i = next++,
          r = result.rows[i]
        const live = binding(s, b.id)
        active(s, live)
        check(!live.batch, 'BATCH_LOCKED')
        try {
          check(r.expires > s.now(), 'PRECOMPUTE_EXPIRED')
          r.eval = await decideLLM(s, b.config, rows[i], usage.read(r.player))
          usage.add(r.eval.action)
        } catch (e) {
          if (!(e instanceof DomainError)) throw e
          r.error = e.code
        }
      }
    }
    const workers = await Promise.allSettled(
      Array.from({ length: b.config.rules?.budgets.length ? 1 : Math.min(3, rows.length) }, worker),
    )
    for (const w of workers) if (w.status === 'rejected') throw w.reason
    return s.tx(() => {
      const current = binding(s, b.id)
      active(s, current)
      check(!current.batch, 'BATCH_LOCKED')
      check(s.get('meta', slot, 'inference') === ticket, 'LLM_STALE')
      s.put('batch', result.id, result, b.id)
      return result
    })
  } finally {
    release(s, slot, ticket)
  }
}
export function bindBatch(s: Store, b: Binding, id: string, version: number) {
  const current = binding(s, b.id)
  active(s, current)
  check(version === current.version, 'VERSION_CONFLICT')
  check(!current.batch || current.batch === id, 'BATCH_LOCKED')
  if (current.batch === id) return current
  const batch = s.get('batch', id, b.id)
  check(batch && batch.rows.length && batch.rows.every((r) => r.eval), 'BATCH_INVALID')
  const now = s.now()
  check(
    batch.rows.some((r) => r.expires > now),
    'PRECOMPUTE_EXPIRED',
  )
  s.indexBatch(b.id, id)
  current.batch = id
  s.put('binding', b.id, current)
  s.log('绑定批次 ' + id, b.id)
  b.batch = id
  return current
}
export const payload = z
  .array(
    z.object({
      params: z.record(z.string(), z.unknown()).optional(),
      custom_params: z.record(z.string(), z.unknown()).optional(),
    }),
  )
  .min(1)
  .max(1000)
type Incoming = z.infer<typeof payload>[number]
// Never trust externally supplied numeric features for an authenticated TA
// experiment. Missing or stale snapshots activate the cold-start fallback.
export function taSignals(s: Store, p: Policy, subject: string, input: Row, at: number) {
  if (s.env !== 'test' || !isCoffeebarExperiment(p)) return input
  const accounts = profileAccounts()
  check(accounts.has(subject), 'TA_ACCOUNT_DENIED')
  const row = { ...input }
  for (const key of taFeatureNames) delete row[key]
  return { ...row, ...cachedTaFeatures(s, subject, accounts, at)?.values }
}

export function prepare(
  s: Store,
  id: string,
  row: Incoming,
  index: number,
  request: string,
  preview = false,
  options: { outcome?: Evaluation | DomainError; startedAt?: number; simulationSeed?: number } = {},
) {
  const { outcome, startedAt, simulationSeed } = options
  const b = binding(s, id),
    p = b.config,
    at = startedAt ?? s.now(),
    input = row.custom_params ?? {},
    value = input[p.identity],
    run = row.params?.run_id
  const signals = Object.fromEntries(
    inputFeatures(p)
      .filter((f) => ['string', 'number', 'boolean'].includes(typeof input[f.name]))
      .map((f) => [f.name, input[f.name]]),
  )
  const item: Item = {
    id: uid('I'),
    request,
    index,
    player: player.safeParse(value).success ? String(value) : '',
    at,
    run: typeof run === 'string' ? run.slice(0, 48) : '',
    signals,
  }
  let d: Decision | undefined
  try {
    active(s, b)
    check(run === p.run, 'RUN_MISMATCH')
    check(item.player, 'IDENTITY_INVALID')
    if (s.env === 'test' && isCoffeebarExperiment(p)) {
      for (const field of taFeatureNames) delete signals[field]
      Object.assign(signals, taSignals(s, p, item.player, signals, at))
    }
    const existing = s.get('decision', item.player, b.id)
    const repeat = !preview && existing?.write === 'accepted' && !!config43(p)?.sequence
    if (!preview && s.env === 'test' && p.experiment?.optimization?.intelligence?.program?.autopilot) {
      check(permit42(s, b).active, 'V420_NOT_ARMED')
      check(repeat || existing?.write !== 'accepted', 'V420_ALREADY_ROUTED')
      if (existing && !existing.dispatch43) {
        // A previously interrupted write must not resume in another slot.
        const { window } = timing42(s, b, item.player, signals, at, true)
        check(
          window.hour === existing.eval.usage?.window42?.hour && window.due <= at,
          'V420_WAIT_FOR_SLOT',
        )
      }
    }
    if (b.rollout && (repeat || existing?.write !== 'accepted'))
      admitRelease(s, b, item.player, preview, !!existing)
    if (!preview && (repeat || existing?.write !== 'accepted')) {
      if (s.env === 'test' && p.experiment?.optimization?.intelligence?.program) {
        const cycle = cycleState(s, b)
        if (p.experiment.optimization.intelligence.program.adaptive && isCoffeebarExperiment(p)) {
          check(verifiedFlow41(s, b), 'V410_FLOW_REQUIRED')
        }
        check(
          cycle && !cycle.pending && !cycle.error && cycle.next + 60000 > s.now(),
          'V400_WORKER_STALE',
        )
      }
      guardRisk(s, b, item.player, !!existing)
    }
    if (existing) {
      d = existing
      item.decision = d.id
      if (repeat) d = next44(s, b, existing, at)
      item.decision = d.id
      const action = p.actions.find((a) => a.id === d!.eval.action)
      check(action && eligible(action.condition, signals), 'ACTION_INELIGIBLE')
      if (d.write !== 'accepted') {
        check(
          !d.attempts || d.write !== 'pending' || at - (s.get('clock', d.id) ?? at) > 10000,
          'WRITE_IN_PROGRESS',
        )
        check(d.attempts < 3, 'WRITE_LIMIT')
        check(at < d.end, 'WINDOW_CLOSED')
      }
    } else {
      checkExperimentConflict(s, b, item.player, at)
      // Do this before assigning either arm. If overlapping purchases alone
      // were rejected at settlement, nonbuyers would be overrepresented.
      // Population names can change per run, so match on the policy ID too.
      if (p.revenue?.uplift || b.version > 1) {
        const activeWindow = s.db
          .prepare(
            `SELECT 1 FROM decision d JOIN binding b ON b.scope='' AND b.id=d.scope
            WHERE d.id=?
              AND json_extract(b.data,'$.config.id')=?
              AND json_extract(b.data,'$.config.identityType')=?
              AND json_extract(b.data,'$.config.event')=?
              AND (
                (json_extract(d.data,'$.eval.arm') IS NOT NULL
                 AND json_extract(d.data,'$.at') + json_extract(b.data,'$.config.hours') * ? > ?)
                OR (json_extract(d.data,'$.end')>?
                 AND json_extract(d.data,'$.write')!='rejected'
                 AND (? OR json_extract(b.data,'$.config.revenue.uplift') IS NOT NULL))
              )
            LIMIT 1`,
          )
          .get(
            item.player,
            p.id,
            p.identityType,
            p.event,
            hour,
            at,
            at,
            Number(!!(p.revenue?.uplift || p.experiment)),
          )
        check(!activeWindow, 'UPLIFT_WINDOW_OPEN')
      }
      if (b.rollout) releaseBudget(s, b, preview)
      const usage: import('./constraints').Usage = usageReader(s, p).read(item.player)
      const bank = p.experiment?.optimization?.intelligence?.program?.bank
      if (bank)
        usage.depleted = [
          ...new Set(
            bank
              .filter(
                (v) => v.stock != null && (s.get('clock', v.incentive, 'stock:' + id) ?? 0) >= v.stock,
              )
              .map((v) => v.incentive),
          ),
        ]
      if (p.experiment?.optimization?.intelligence?.program?.adaptive) {
        const locked = manualAction(s, b, item.player)
        check(locked || preview, 'MANUAL_REQUIRED')
        if (locked) usage.manual41 = locked
        if (config43(p)) {
          const prior = history42(s, b)
          if (prior) usage.response42 = { actions: prior.actions, decay: prior.decay }
        } else if (p.experiment.optimization.intelligence.program.autopilot) {
          const { window, prior } = timing42(s, b, item.player, signals, at, preview)
          usage.window42 = window
          if (prior) usage.response42 = { actions: prior.actions, decay: prior.decay }
          if (!preview) check(window.due <= at, 'V420_WAIT_FOR_SLOT')
        }
      }
      let evaluation, prediction
      if (p.mode === 'batch') {
        const pred = b.batch ? s.prediction(b.id, b.batch, item.player) : undefined
        check(pred?.eval, 'PRECOMPUTE_MISSING')
        check(pred.expires > at, 'PRECOMPUTE_EXPIRED')
        // Recheck the same permissions for controls and contacts. Checking
        // only the chosen contact would preferentially retain controls.
        const assigned = pred.eval.uplift
        if (assigned && !pred.eval.arm)
          check(
            p.actions.every(
              (a) => !assigned.candidates.includes(a.id) || eligible(a.condition, signals),
            ),
            'ACTION_INELIGIBLE',
          )
        const current = suppressRevoked(p, pred.eval, signals)
        const a = p.actions.find((a) => a.id === current.action)!
        check(eligible(a.condition, signals), 'ACTION_INELIGIBLE')
        evaluation = refreshEligibility(p, current, input, usage)
        prediction = pred.id
      } else if (p.algorithm === 'llm') {
        if (outcome instanceof DomainError) throw outcome
        if (!outcome) {
          candidates(p, signals)
          const config = connection(s, p.llm!.connection)
          const slot = id + '|' + item.player
          const ticket = preview ? '' : reserve(s, slot, (config.timeout + 5) * 1000)
          return { b, item, d, inference: { slot, ticket } }
        }
        connection(s, p.llm!.connection)
        evaluation = refreshEligibility(p, outcome, input, usage)
      } else {
        const seed = s.env === 'simulation' ? simulationSeed : undefined
        evaluation = routeExperiment(
          b.id,
          item.player,
          p,
          signals,
          servingModel(s, b, item.player, decisionModel(s, b)),
          preview ? 42 : (seed ?? randomInt(2 ** 32)),
          usage,
          touchReader(s, p, at)(item.player),
          at,
        )
        if (!preview) evaluation = assignProbe(s, b, item.player, at, evaluation)
      }
      if (p.experiment?.confirmation && evaluation.arm) {
        const candidates = p.actions.filter((a) => !evaluation.excluded[a.id]).map((a) => a.id)
        check(b.confirmationPlan, 'CONFIRMATION_PLAN')
        evaluation.assignment = {
          stratum: JSON.stringify(candidates),
          baseline:
            usage.manual41?.action ??
            p.experiment.priority.find((a) => candidates.includes(a)) ??
            'no_action',
          ...(usage.manual41 && { manualVersion: usage.manual41.version }),
          planVersion: b.confirmationPlan.version,
        }
      }
      d = {
        id: uid('D'),
        binding: id,
        player: item.player,
        at,
        ...initialWindow(p, evaluation.action, at),
        ...(p.experiment?.verification &&
          evaluation.arm &&
          !evaluation.blocked &&
          evaluation.action !== 'no_action' && { requiresExecution: true }),
        ...(p.experiment?.verification &&
          evaluation.arm === 'ai' &&
          evaluation.action === 'no_action' && { awaitingSilenceCheck: true }),
        eval: evaluation,
        prediction,
        write: 'pending',
        attempts: 0,
        route: routeValue(p, evaluation.action),
        rewards: [],
      }
      item.decision = d.id
    }
    if (!existing && d.eval.arm && config43(p)) schedule43(s, b, d)
    const deferred = !preview && !!d.dispatch43 && !due43(s, b, d, at)
    if (d.write !== 'accepted' || deferred) {
      if (!deferred && existing && d.eval.action !== 'no_action' && p.rules?.audience.length) {
        const facts = audienceFacts(p, d.eval, input)
        check(!audienceFailures(p.rules.audience, facts).length, 'CONSTRAINT_CHANGED')
      }
      if (!deferred && repeat) {
        const offer = p.experiment!.optimization!.intelligence!.program!.bank.find(
          (v) => v.action === d!.eval.action,
        )
        check(
          offer &&
            (offer.stock == null || (s.get('clock', offer.incentive, 'stock:' + id) ?? 0) < offer.stock),
          'V440_STOCK',
        )
        if (b.rollout) releaseBudget(s, b, false, undefined, true)
      }
      if (!deferred)
        reserveContact(s, repeat ? { ...b, id: reservation44(b, d) } : b, item.player, d.eval, preview)
      if (!deferred && repeat && b.rollout) releaseBudget(s, b, false, d.eval, true)
      if (b.rollout && !existing) releaseBudget(s, b, preview, d.eval)
      if (!deferred) {
        if (!preview && existing && d.write === 'pending' && d.attempts > 0)
          reconcileContact(s, id, item.player, 'unknown')
        d.write = 'pending'
        if (d.dispatch43) d.dispatch43.at = at
        d.attempts++
      }
      if (!preview) {
        if ((!existing || (repeat && !deferred)) && p.experiment?.optimization?.autonomy && d.eval.arm) {
          const offer = p.experiment.optimization.intelligence?.program?.bank.find(
            (v) => v.action === d!.eval.action,
          )
          if (offer?.stock != null) {
            const used = s.get('clock', offer.incentive, 'stock:' + id) ?? 0
            s.put('clock', offer.incentive, used + 1, 'stock:' + id)
          }
          if (!repeat) {
            reserveRisk(s, b)
            scoreParallel(s, b, d)
          }
        }
        if (!deferred) s.put('clock', d.id, at)
        s.put('decision', d.player, repeat ? existing! : d, id)
        if (deferred) item.error = d.dispatch43?.exit ? 'V430_WITHHELD' : 'V430_SCHEDULED'
      }
    }
    item.write = d.write
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    item.error = e.code
  }
  if (!preview) s.put('request_item', item.id, item, id)
  return { b, d, item }
}
type Prepared = ReturnType<typeof prepare>
type WriteResult = 'accepted' | 'unknown' | 'rejected'
export function finish(s: Store, job: Prepared, result: WriteResult) {
  const { item, b, d } = job
  if (d && !item.error && d.write === 'pending') {
    const root = s.get('decision', d.player, b.id)!
    const current = d.parent44 ? root.steps44?.find((t) => t.id === d.id) : root
    if (
      !current ||
      current.id !== d.id ||
      current.attempts !== d.attempts ||
      current.write !== 'pending'
    )
      item.error = 'STALE_ATTEMPT'
    else {
      reconcileContact(s, reservation44(b, d), d.player, result)
      current.write = item.write = result
      if (result === 'accepted') current.accepted = s.now()
      else item.error = result === 'unknown' ? 'WRITE_TIMEOUT' : 'WRITE_REJECTED'
      s.put('decision', d.player, root, b.id)
      const live = binding(s, b.id)
      if (live.paused || live.end <= s.now()) item.error = 'RUN_STOPPED'
      if (live.config.experiment?.optimization?.autonomy && result !== 'accepted')
        stopRisk(s, live, '回写失败或结果未知')
      else if (live.rollout && result !== 'accepted') reviewRelease(s, live)
    }
    s.put('request_item', item.id, item, b.id)
  }
  return item
}
async function write(s: Store, b: Binding, d: Decision): Promise<WriteResult> {
  if (s.env === 'simulation') return 'accepted'
  if (usesProfileReceiver(b.config)) return writeProfile(b.config, d)
  const { TA_TEST_GATEWAY: url, TA_TEST_TOKEN: token, TA_TEST_ENABLED: enabled } = process.env
  if (enabled !== 'yes' || !url?.startsWith('https://') || !token) return 'rejected'
  try {
    const p = b.config
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        decision_id: d.id,
        identity_type: p.identityType,
        player_key: d.player,
        property: p.property,
        value: d.route,
      }),
    })
    if (!res.ok) return res.status >= 500 || res.status === 408 ? 'unknown' : 'rejected'
    const accepted = (await res.json())?.accepted
    return accepted === true ? 'accepted' : accepted === false ? 'rejected' : 'unknown'
  } catch {
    return 'unknown'
  }
}
export async function webhook(s: Store, id: string, data: unknown, preview = false) {
  const p = binding(s, id).config
  check(!p.audienceSync, 'TA_BATCH_ONLY')
  if (!preview && s.env === 'test' && p.experiment?.confirmation) {
    check(feedbackConfigured(), 'FEEDBACK_TOKEN_REQUIRED')
    if (p.experiment.adaptiveLearning?.objective === 'incremental_net_value')
      check(hasPrices(p), 'LEARNING_PRICE_REQUIRED')
  }
  if (!preview && s.env === 'test' && isCoffeebarExperiment(p))
    check(profileReceiverReady(p), 'TA_PROFILE_INACTIVE')
  if (!preview && s.env === 'test' && p.experiment?.verification) s.tx(() => flowMap(s, binding(s, id)))
  const rows = payload.parse(data),
    request = uid('Q'),
    fail_list: { index: number; message: string }[] = []
  if (!preview && p.experiment?.optimization?.autonomy)
    check(rows.length <= p.experiment.optimization.autonomy.batchCap, 'RISK_BATCH_LIMIT')
  for (let i = 0; i < rows.length; i++) {
    let job = s.tx(() => prepare(s, id, rows[i], i + 1, request, preview))
    if (!preview && job.inference) {
      const { slot, ticket } = job.inference
      try {
        const evaluation = await decideLLM(
          s,
          job.b.config,
          job.item.signals,
          usageReader(s, job.b.config).read(job.item.player),
        ).catch((e) => (e instanceof DomainError ? e : new DomainError('LLM_NETWORK')))
        job = s.tx(() =>
          prepare(s, id, rows[i], i + 1, request, false, {
            outcome:
              s.get('meta', slot, 'inference') === ticket ? evaluation : new DomainError('LLM_STALE'),
            startedAt: job.item.at,
          }),
        )
      } finally {
        release(s, slot, ticket)
      }
    }
    if (!preview && job.d && !job.item.error && job.d.write === 'pending') {
      const outcome = await write(s, job.b, job.d)
      s.tx(() => finish(s, job, outcome))
    }
    if (job.item.error) fail_list.push({ index: i + 1, message: job.item.error })
  }
  return { return_code: 0, return_message: '', data: { fail_list } }
}
