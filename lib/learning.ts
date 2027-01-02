import {
  check,
  day,
  halfLifeDays,
  hour,
  isEffective,
  usesReceipts,
  attributionStart,
  hasDifferentWindows,
  revenueReward,
  windowHours,
  modelWindow,
  monitorWindow,
  reward,
  schema,
  type Binding,
  type Decision,
  type LearningPreview,
  type Model,
  type Policy,
} from './domain'
import { rebuildCorrection } from './pay-correction'
import { fitModel, type Observation } from './engine'
import { refreshValueModel } from './value-learning'
import { fitConversionUplift } from './conversion-uplift'
import { executionCounts, reliability } from './reliability'
import { compatible, compatibleHistory, skipTraining, trainable } from './history'
import { storeFutureNets, trainingHistory250 } from './history-v250'
import { hourlyProtection } from './hourly-signal-v270'
export { skipTraining, trainable } from './history'
import { isLearningMode } from './paths'
import { isLoginExperiment, isLoginPolicy } from './login-model'
import { forecast, syncAdaptation, updateMonitoring } from './monitoring'
import { decayWeight } from './adaptation'
import { resolvePrior } from './warm-start'
import { digest, type Store } from './store'
import { z } from 'zod'

// Last completed decision-day boundary in UTC+8 after the observation window.
// Already settled intra-day decisions get full weight until the next boundary.
export function matureCutoff(now: number, hours: number) {
  return Math.floor((now - hours * hour + 8 * hour) / day) * day - 8 * hour
}

export function timeWeight(at: number, cutoff: number, days = halfLifeDays) {
  return decayWeight(at, cutoff, [], days)
}

export function fitDecisions(
  p: Policy,
  rows: Decision[],
  weights?: number[],
  prior?: ReturnType<typeof resolvePrior>['prior'],
  lineage?: import('./strategy-memory').Lineage,
  history?: ReturnType<typeof trainingHistory250>,
) {
  const training = history?.donors.length ? rows.concat(history.donors) : rows
  function controls(d: Decision) {
    if (!d.controlCents || !p.revenue?.uplift?.v250?.integrated) return
    const future = history?.future.get(d.id)
    const thirty = history?.thirty.get(d.id)
    const controlDeductions = history?.controlDeductions?.get(d.id)
    const deducted = history?.deductions?.get(d.id) ?? 0
    const controls: Record<string, number> = {}
    const controlFuture: Record<string, number> = {}
    const controlThirty: Record<string, number> = {}
    for (const [id, cents] of Object.entries(d.controlCents)) {
      controls[id] = revenueReward(cents, p.revenue.capCents)
      // The imported label starts at the original control end. Shift that
      // boundary for this comparison so the same purchase is never counted twice.
      const shift = d.rewards.at(-1)!.amountCents! - deducted - cents + (controlDeductions?.[id] ?? 0)
      if (future != null) controlFuture[id] = future + shift
      if (thirty != null && windowHours(p, id) < 30 * 24) controlThirty[id] = thirty + shift
    }
    return { controls, controlFuture, controlThirty, controlDeductions }
  }
  return fitModel(
    p,
    training
      .map<Observation>((d, i) => ({
        ...controls(d),
        ...(i >= rows.length && { donor: true }),
        ...(history?.sourceWeights.has(d.id) && { sourceWeight: history.sourceWeights.get(d.id) }),
        ...(history?.deductions?.has(d.id) && { deductedCents: history.deductions.get(d.id) }),
        ...(history?.thirty.has(d.id) && { thirtyNetCents: history.thirty.get(d.id) }),
        ...(history?.future.has(d.id) && { futureNetCents: history.future.get(d.id) }),
        action: d.eval.action,
        at: d.at,
        uplift: d.eval.uplift,
        weight: weights?.[i],
        features: d.eval.features,
        touch: d.eval.touch,
        value: reward(d)!,
        paidCosts: d.rewards.at(-1)?.paidCosts,
        // Keep repeated visits in one fold. The identifier never enters the feature vector.
        fold: p.algorithm === 'contextual' && digest(d.player)[0] < '8',
      }))
      .concat(prior?.contextual ?? []),
    prior?.global,
    lineage,
  )
}

export function sampleKey(d: Decision) {
  const key = d.id + '@' + d.rewards.length + '=' + reward(d)
  return d.controlCents ? key + '/' + digest(d.controlCents) : key
}

export function nextModelId(previous: Model) {
  return 'M' + String(Number(previous.id.slice(1)) + 1).padStart(3, '0')
}

type Round = { b: Binding; rows: Decision[] }

// A reset belongs to a publication, never to a reusable draft. The token
// binds confirmation to the previewed strategy and lineage. Incoming traffic
// can change live counts between preview and publish without changing scope.
const changeSchema = z.strictObject({
  action: z.enum(['reset', 'restore']),
  reason: z.string().trim().min(1).max(160),
  token: z.string().min(1),
})

export function previewMonitor(s: Store, p: Policy) {
  check(p.monitor, 'MONITOR_REQUIRED')
  check(s.env !== 'test' || !isLoginPolicy(p), 'SHARED_LEARNING')
  return forecast(
    s,
    p,
    compatibleHistory(
      p,
      s.all('binding').filter((b) => b.config.id === p.id),
    ),
  )
}

function changeScope(s: Store, p: Policy, older: Binding[]) {
  check(!isLoginExperiment(p) && !p.experiment?.uplift, 'LEARNING_UNAVAILABLE')
  check(isLearningMode(p.algorithm), 'LEARNING_UNAVAILABLE')
  check(s.env !== 'test' || !isLoginPolicy(p), 'SHARED_LEARNING')
  const history = compatibleHistory(p, older)
  check(history.length, 'NO_COMPATIBLE_HISTORY')
  const epoch = history.at(-1)!.learningEpoch ?? history[0].version
  const previous = history.find((b) => b.version === epoch - 1)
  const restore = previous ? (previous.learningEpoch ?? history[0].version) : undefined
  return { history, epoch, restore, token: digest([p, history.at(-1)!.id, epoch, restore]) }
}

export function previewLearning(s: Store, input: Policy): LearningPreview {
  const p = schema.parse(input)
  const { history, epoch, restore, token } = changeScope(
    s,
    p,
    s.all('binding').filter((b) => b.config.id === p.id),
  )
  const now = s.now()
  function count(start: number, end: number) {
    const samples = new Set<string>()
    let observing = 0
    for (const b of history) {
      if (b.version < start || b.version >= end) continue
      for (const d of s.all('decision', b.id)) {
        if (trainable(d)) samples.add(d.id)
        else if (
          isEffective(d) &&
          !skipTraining(d) &&
          (attributionStart(d) === undefined || d.end > now)
        )
          observing++
      }
    }
    return { epoch: start, samples: samples.size, observing }
  }
  return {
    at: now,
    token,
    ...count(epoch, Infinity),
    restore: restore ? count(restore, epoch) : undefined,
  }
}

export function publicationLearning(s: Store, p: Policy, older: Binding[], input?: unknown) {
  if (!isLearningMode(p.algorithm) || (s.env === 'test' && isLoginPolicy(p))) {
    check(!isLearningMode(p.algorithm) || (!p.monitor && p.learning !== 'recent'), 'SHARED_LEARNING')
    check(input === undefined, 'LEARNING_UNAVAILABLE')
    return {}
  }
  const version = older.length + 1
  if (isLoginExperiment(p) || p.experiment?.uplift) {
    check(input === undefined, 'LEARNING_UNAVAILABLE')
    return { learningEpoch: version }
  }
  if (input === undefined) {
    const history = compatibleHistory(p, older)
    return { learningEpoch: history.at(-1)?.learningEpoch ?? history[0]?.version ?? version }
  }
  const { action, reason, token } = changeSchema.parse(input)
  const preview = changeScope(s, p, older)
  check(preview.token === token, 'LEARNING_PREVIEW_STALE', '', 409)
  const learningEpoch = action === 'reset' ? version : preview.restore
  check(learningEpoch, 'NO_COMPATIBLE_HISTORY')
  return { learningEpoch, learningChange: { action, reason } }
}

function mayBorrow(s: Store, target: Binding, source: Policy) {
  const v = target.config.revenue?.uplift?.v250
  if (v?.donorId) return v.donorId === source.id
  if (!v?.intelligent || target.config.id === source.id) return false
  // A new version can make a previously compatible source incompatible.
  // Invalidate based on the frozen relationship, not today's task match.
  const status = s.model(target.id).history250
  return status?.autoSources?.includes(source.id) || status?.rejectedSources?.includes(source.id)
}

// Dropping only failed sends would preferentially retain reachable users.
// Predefine cohorts by eligibility and enrollment time, and admit all probes
// in a cohort together, including silent ones, or none. A short-window cohort
// closes before its first label can mature. Recompute on late corrections.
function* completeConversionProbes(s: Store, b: Binding, rows: Decision[]) {
  if (s.all('meta', 'hermes-issues:' + b.id).length) return
  const p = b.config
  const experiment = p.experiment!
  const rate = experiment.coldStart!.explorePercent / 100
  const cutoff =
    (s.get('clock', 'coverage', 'hermes:' + b.id) ?? 0) -
    Math.max(p.hours * hour, experiment.verification!.graceMinutes * 60_000)
  const cohorts = new Map<string, Decision[] | null>()
  for (const d of rows) {
    const audit = d.eval.conversionUplift
    if (d.eval.arm !== 'ai' || audit?.mode !== 'probe') continue
    const local = d.at + 8 * hour
    const key = JSON.stringify([
      Math.floor(local / day),
      Math.floor((local % day) / (p.hours * hour)),
      audit.candidates,
    ])
    const members = cohorts.get(key)
    if (members === null) continue
    if (d.at > cutoff || audit.probeRate !== rate || !trainable(d)) cohorts.set(key, null)
    else if (members) members.push(d)
    else cohorts.set(key, [d])
  }
  for (const members of cohorts.values()) if (members) yield* members
}

// Walk forward in publication order. Each snapshot sees only that binding
// and its compatible predecessors, never future decisions. Late corrections
// flow to descendants even if the latest run has no settled sample yet.
export function rebuildModels(s: Store, rounds: Round[], changed?: string) {
  const histories = new Map<string, Round[]>()
  const byBinding = new Map(rounds.map((r) => [r.b.id, r.rows]))
  const source = changed && s.get('binding', changed)?.config
  const now = s.now()
  for (const { b, rows } of rounds) {
    const p = b.config
    if (!isLearningMode(p.algorithm)) {
      histories.delete(p.id)
      continue
    }
    if (p.experiment?.confirmation && p.experiment.confirmation.mode !== 'pilot') {
      if (p.experiment.optimization?.autonomy && (!changed || changed === b.id))
        refreshValueModel(s, b, rows)
      histories.delete(p.id)
      continue
    }
    if (p.experiment?.adaptiveLearning) {
      histories.delete(p.id)
      if (!changed || changed === b.id) refreshValueModel(s, b, rows)
      continue
    }
    let history = histories.get(p.id) ?? []
    if (history.length && !compatible(history.at(-1)!.b.config, p)) history = []
    // Reliability, pay correction and hourly protection also read failed or
    // unsettled decisions, so trainable() alone cannot isolate those signals.
    history.push({ b, rows: p.experiment ? rows.filter((d) => d.eval.arm === 'ai') : rows })
    histories.set(p.id, history)
    const epoch = b.learningEpoch ?? history[0].b.version
    const included = history.filter((r) => r.b.version >= epoch)
    if (
      changed &&
      !included.some((r) => r.b.id === changed) &&
      !b.warmStart?.bindings.includes(changed) &&
      !(source && mayBorrow(s, b, source))
    )
      continue
    // A common clock keeps decay comparable. Settled short paths enter immediately.
    const hours = modelWindow(p)
    const cutoff = matureCutoff(now, hours)
    const report =
      p.monitor && updateMonitoring(s, included, matureCutoff(now, monitorWindow(p)), trainable)
    const recent = p.learning === 'recent'
    const adaptive = recent ? syncAdaptation(s, included, cutoff, report) : undefined
    const tracked = usesReceipts(p)
    if (adaptive?.unhealthy && p.monitor?.autoAdapt && !adaptive.disabled && !tracked) continue
    const periods = adaptive?.periods ?? []
    const weight = (at: number) => (recent ? decayWeight(at, cutoff, periods) : 1)
    const rates = tracked ? reliability(executionCounts(included), now, weight) : undefined
    const sendRates = p.revenue?.costs?.some((c) => c.billing === 'sent')
      ? reliability(executionCounts(included, 'sent'), now, weight)
      : undefined
    const eligible = new Map<string, Decision>()
    // Compare the same enrollment cohorts. Early settlements remain visible
    // in accounting but cannot give short paths a training head start.
    const ready = new Map<number, number>()
    const cohort = (d: Decision) => Math.floor((d.at + 8 * hour) / day)
    if (p.revenue?.uplift?.v250?.integrated && (tracked || hasDifferentWindows(p))) {
      for (const round of included)
        for (const d of round.rows) {
          if (!isEffective(d) || skipTraining(d)) continue
          const k = cohort(d)
          ready.set(k, Math.max(ready.get(k) ?? 0, d.at + hours * hour, d.end))
        }
    }
    let inherited = 0
    const uplift = p.experiment?.uplift
    if (uplift) {
      for (const d of completeConversionProbes(s, b, rows)) eligible.set(d.id, d)
    } else {
      for (const round of included) {
        if (round.b.id === b.id) inherited = eligible.size
        for (const d of round.rows)
          if (trainable(d) && (ready.get(cohort(d)) ?? 0) <= now) eligible.set(d.id, d)
      }
    }
    const previous = s.model(b.id)
    const hourly = hourlyProtection(p, included, now, previous.hourly, (id) =>
      s.get('event', id, p.source),
    )
    const payCorrection = rebuildCorrection(p, included, now)
    const transfer = b.warmStart
      ? resolvePrior(s, b, eligible.size, now < b.end ? cutoff : matureCutoff(b.end, hours), byBinding)
      : undefined
    const warm = transfer?.status
    const samples = [...eligible.values()]
    const extra = p.revenue?.uplift?.v250
      ? trainingHistory250(
          s,
          included.map((r) => r.b),
          samples,
          byBinding,
          now,
        )
      : undefined
    if (
      !eligible.size &&
      !previous.n &&
      !extra?.donors.length &&
      !previous.history250?.donorN &&
      !extra?.status.rejectedSources?.length &&
      !previous.history250?.rejectedSources?.length &&
      !hourly &&
      !previous.hourly &&
      !warm &&
      !rates &&
      !previous.reliability &&
      !sendRates &&
      !previous.sendRates &&
      !payCorrection &&
      !previous.payCorrection
    )
      continue
    const manifest = samples.map(sampleKey)
    const due =
      recent &&
      now < b.end &&
      (previous.decay?.cutoff !== cutoff ||
        previous.decay.halfLifeDays !== halfLifeDays ||
        digest(previous.decay.periods ?? []) !== digest(periods))
    if (
      !due &&
      digest(rates ?? {}) === digest(previous.reliability ?? {}) &&
      digest(sendRates ?? {}) === digest(previous.sendRates ?? {}) &&
      digest(payCorrection ?? null) === digest(previous.payCorrection ?? null) &&
      warm?.signature === previous.warm?.signature &&
      extra?.status.signature === previous.history250?.signature &&
      previous.encoding &&
      digest(manifest) === digest(previous.manifest)
    ) {
      // Changing a short-lived hold should not retrain the long-term model
      // or advance its strategy memory with the identical sample manifest.
      if (digest(hourly ?? {}) !== digest(previous.hourly ?? {})) {
        const id = nextModelId(previous)
        s.put('model', id, { ...previous, id, parent: previous.id, at: now, hourly }, b.id)
      }
      continue
    }
    if (warm && warm.stage !== previous.warm?.stage)
      s.log(
        '智能冷启动 · ' +
          {
            prior: '历史预热',
            blend: '与本地反馈联合学习',
            local: '仅用本地反馈',
            withdrawn: '历史有效样本不足，停止借用',
          }[warm.stage] +
          ' · 等效权重 ' +
          warm.weight.toFixed(2),
        b.id,
      )
    const weights = recent ? samples.map((d) => decayWeight(d.at, cutoff, periods)) : undefined
    const sum = (a: number, b: number) => a + b
    const id = nextModelId(previous)
    let lineage: import('./strategy-memory').Lineage | undefined
    if (p.revenue?.uplift?.memory) {
      // Only share memory within this task, publication history and learning epoch.
      // A late correction, removal or reset revokes any affected snapshot.
      const last = included.at(-2)
      const inheritedPolicy = last?.b.config.revenue?.uplift
      const source = previous.n
        ? previous
        : last && inheritedPolicy?.memory && inheritedPolicy.minSamples === p.revenue.uplift.minSamples
          ? s.model(last.b.id)
          : undefined
      const keys = new Set(manifest)
      const reusable =
        source && source.learningEpoch === epoch && source.manifest.every((k) => keys.has(k))
      lineage = { version: b.id + '/' + id, previous: reusable ? source?.uplift : undefined }
    }
    const guard = p.experiment?.coldStart
    const local = guard ? samples.slice(inherited) : []
    // An inherited or warm model can score a path before this experiment has
    // tried it. Only the current binding's trainable AI rows count as support.
    const counts = new Map<string, { samples: number; converted: number }>()
    if (guard?.adaptive)
      for (const d of local) {
        const cell = counts.get(d.eval.action) ?? { samples: 0, converted: 0 }
        cell.samples++
        if (reward(d)! > 0) cell.converted++
        counts.set(d.eval.action, cell)
      }
    s.put(
      'model',
      id,
      {
        id,
        at: now,
        parent: previous.id,
        manifest,
        n: samples.length,
        inherited,
        ...(guard && {
          coldStart: {
            samples: local.length,
            converted: local.filter((d) => reward(d)! > 0).length,
            ...(guard.adaptive && { byAction: Object.fromEntries(counts) }),
          },
        }),
        reliability: rates,
        hourly,
        payCorrection,
        sendRates,
        warm,
        history250: extra?.status,
        learningEpoch: epoch,
        decay: weights && {
          cutoff,
          halfLifeDays,
          ...(periods.length ? { periods } : {}),
          weight: weights.reduce(sum, 0),
          inheritedWeight: weights.slice(0, inherited).reduce(sum, 0),
        },
        ...(uplift
          ? fitConversionUplift(p, local)
          : fitDecisions(p, samples, weights, transfer?.prior, lineage, extra)),
      },
      b.id,
    )
  }
}

// No re-settlement, network requests, or changes to earlier assignments.
export function refreshLearning(s: Store, binding: Binding) {
  const all = s.all('binding')
  const policies = new Set([binding.config.id])
  for (const b of all)
    if (b.warmStart?.bindings.includes(binding.id) || mayBorrow(s, b, binding.config))
      policies.add(b.config.id)
  const rounds = all
    .filter((b) => policies.has(b.config.id))
    .map((b) => ({ b, rows: s.all('decision', b.id) }))
  rebuildModels(s, rounds, binding.id)
}

// One atomic, local import. Never re-settle the original activation or resend
// anything to Hermes. Refresh each affected strategy only once per batch.
export function importFutureNets(s: Store, input: unknown) {
  return s.tx(() => {
    const changed = storeFutureNets(s, input)
    const policies = new Set([...changed.keys()].map((b) => b.config.id))
    let updated = 0
    for (const [b, n] of changed) {
      updated += n
      s.log('更新 90 天后续净收益 · ' + n + ' 条', b.id)
    }
    if (updated) {
      const all = s.all('binding')
      for (const b of all)
        if ([...changed.keys()].some((source) => mayBorrow(s, b, source.config)))
          policies.add(b.config.id)
      const rounds = all
        .filter((b) => policies.has(b.config.id))
        .map((b) => ({ b, rows: s.all('decision', b.id) }))
      rebuildModels(s, rounds)
    }
    return { updated, bindings: changed.size }
  })
}
