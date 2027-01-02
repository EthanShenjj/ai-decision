import { cadence44 } from './learning44'
import { touches44 } from './sequence44'
import { localHour42 } from './timing42'
import { fitBandit } from './contextual-sampling'
import { day, hour, type Binding, type Decision, type Model } from './domain'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { feedbackTasks } from './feedback-monitor'
import { assignmentIssues } from './confirmation'
import { allocationCheck } from './experiment'
import { armNames } from './confirmation-plan'
import { readFinance } from './experiment-finance'
import { sendCost } from './experiment-impact'
import { coverageCheck } from './feedback'
import { reconciliationReport } from './hermes-reconciliation'
import { fitValueModel, type ValueSample } from './value-model'
import { hasPrices, learningSchedule } from './value-routing'
import { digest, type Store } from './store'
import { refreshExposure } from './live-risk'
import { knowledge, posterior } from './knowledge'
import { drift, storeShadow, shadowModel } from './parallel-learning'
import { nextModelId } from './learning'

// The observation is the assigned action, including failures and deliberate
// silence. Path attribution on an individual send is not a conversion label.
export function matureSamples(s: Store, b: Binding, decisions: Decision[]) {
  const p = b.config,
    e = p.experiment!,
    net = e.adaptiveLearning!.objective === 'incremental_net_value'
  const rows = decisions.filter((d) => d.eval.arm)
  const reasons = assignmentIssues(s, b, rows)
  const split = allocationCheck(
    e,
    armNames.map((arm) => ({ arm, assigned: rows.filter((d) => d.eval.arm === arm).length })),
  )
  if (split.allocationWarning) reasons.push('分流比例异常')
  if (net && !hasPrices(p)) reasons.push('待确认发送及 AI 单价')
  const probes = rows.filter((d) => d.eval.arm === 'ai' && d.eval.adaptiveLearning?.probe)
  const early: ValueSample[] = []
  const samples: ValueSample[] = [],
    manifest: string[] = []
  const closed = (blocked = false) => ({
    blocked,
    early,
    samples,
    manifest,
    reasons: [...new Set(reasons)],
    pending: probes.length - samples.length,
  })
  if (reasons.length) return closed(true)
  if (!probes.length) return closed()
  if (s.env === 'test' && isCoffeebarExperiment(p) && feedbackTasks(s, b).some((t) => t.alert)) {
    reasons.push('1772 反馈任务异常或超时，待重新核验')
    return closed(true)
  }
  const finance = net ? readFinance(s, b, probes) : undefined
  if (finance?.status === 'blocked') {
    reasons.push(...finance.reasons)
    return closed(true)
  }
  const execution = reconciliationReport(s, b, rows)
  if (execution.issues.length || execution.error || execution.paused) {
    reasons.push('执行对账异常，暂停学习')
    return closed(true)
  }
  const now = s.now(),
    covered = coverageCheck(s, b)
  const events = new Map<string, number[]>()
  for (const event of s.all('event', p.source)) {
    if (event.population !== p.population || event.event_name !== p.event || event.received > now)
      continue
    const times = events.get(event.player_key) ?? []
    times.push(event.occurred_at)
    events.set(event.player_key, times)
  }
  const groups = new Map<string, Decision[]>()
  const batchOf = (at: number) => Math.floor((at + 8 * hour) / day) * day - 8 * hour
  for (const d of probes) {
    const key = batchOf(d.at) + '/' + d.eval.assignment!.stratum
    const batch = groups.get(key) ?? []
    batch.push(d)
    groups.set(key, batch)
  }
  for (const [key, group] of groups) {
    const batch = batchOf(group[0].at)
    if (
      Math.min(b.end, batch + day) > now ||
      group.some(
        (d) =>
          d.at + p.hours * hour > now || !covered(d, d.at + p.hours * hour) || d.conflict || d.ambiguous,
      )
    ) {
      reasons.push('等待完整批次观察与转化核验')
      continue
    }
    if (!reconciliationReport(s, b, group).passed) {
      reasons.push('等待同期消息回执和静默核验')
      continue
    }
    const pendingLedger =
      finance &&
      group.some((d) => !finance.users.has(d.id) || sendCost(d, e.economics!.sendCostCents!) == null)
    const values = group.map((d): ValueSample => {
      const u = d.eval.conversionUplift!,
        money = pendingLedger ? undefined : finance?.users.get(d.id)
      const netCents = money
        ? money.revenueCents - money.costCents - sendCost(d, e.economics!.sendCostCents!)!
        : null
      return {
        batch,
        ...(e.optimization?.intelligence?.program?.autopilot && {
          ...(e.optimization.intelligence.program.autopilot.journey?.sequence && {
            continuations: touches44(d).flatMap((t) => (t.sequence44 ? [t.sequence44] : [])),
          }),
          slot42: d.dispatch43 ? d.dispatch43.hour : localHour42(d.at),
        }),
        candidates: u.candidates,
        baseline: u.baseline,
        action: d.eval.action,
        features: d.eval.features,
        probeRate: u.probeRate,
        ...(e.optimization && { inclusion: d.eval.adaptiveLearning!.inclusion }),
        converted: events.get(d.player)?.some((t) => t >= d.at && t < d.at + p.hours * hour) ?? false,
        netCents,
        grossCents: money?.grossCents,
        ...(e.optimization?.intelligence && money && { revenueCents: money.revenueCents }),
      }
    })
    if (pendingLedger) {
      // Conversion evidence can guide only future probes. Never impute a pending bill as zero.
      if (
        (e.optimization?.intelligence?.loginCents || e.optimization?.intelligence?.program?.autopilot) &&
        e.confirmation?.mode === 'pilot'
      )
        early.push(...values)
      reasons.push('等待同层整批账单及退款核验')
      continue
    }
    if (values.some((v) => v.netCents != null && !Number.isSafeInteger(v.netCents))) {
      reasons.push('净收益超出有效范围')
      continue
    }
    manifest.push(digest([key, group.map((d) => [d.id, d.at]), values]))
    samples.push(...values)
  }
  return closed()
}

const stateKey = 'adaptive-learning'
export function refreshValueModel(s: Store, b: Binding, rows: Decision[]) {
  const p = b.config,
    e = p.experiment!
  if (!e?.adaptiveLearning) return
  if (e.optimization?.intelligence?.program?.adaptive) s.put('clock', b.id, 1, 'wake41')
  if (e.optimization?.autonomy) refreshExposure(s, b, rows)
  const parallel = e.confirmation!.mode !== 'pilot'
  if (parallel && !e.optimization?.autonomy) return
  const { early, samples, manifest, reasons, pending, blocked } = matureSamples(s, b, rows)
  const prior = parallel ? shadowModel(s, b.id) : s.model(b.id)
  if (parallel) {
    const same = prior && digest(prior.manifest) === digest(manifest)
    const model: Model | undefined = same
      ? prior
      : !samples.length
        ? undefined
        : {
            id: prior ? nextModelId(prior) : 'M001',
            parent: prior?.id,
            manifest,
            at: s.now(),
            params: {},
            n: samples.length,
            valueModel: fitValueModel(p, samples),
          }
    storeShadow(s, b, model, { pending, blocked, reasons }, samples)
    return
  }
  if (!prior) return
  const status = JSON.stringify({ reasons, pending, blocked })
  if (s.get('meta', b.id, stateKey) !== status) s.put('meta', b.id, status, stateKey)
  // Store one signature per complete day/stratum. A same-size corrected
  // ledger changes the signature. Duplicate reports never manufacture models.
  const clickScores: Record<string, Record<string, number>> = {}
  if (e.optimization?.intelligence?.program?.adaptive && !blocked) {
    const through = s.get('clock', 'through', 'clicks:' + b.id) ?? 0
    if (through) {
      const counts = new Map<string, Map<string, number[]>>()
      for (const d of rows) {
        if (
          !d.eval.adaptiveLearning?.probe ||
          !d.eval.assignment ||
          d.at + p.hours * hour > through ||
          !d.hermes?.sent ||
          d.eval.action === 'no_action'
        )
          continue
        const key = d.eval.assignment.stratum
        if (!counts.has(key)) counts.set(key, new Map())
        const g = counts.get(key)!,
          id = d.eval.action,
          c = g.get(id) ?? [0, 0]
        c[0]++
        if (s.get('meta', d.id, 'clicks:' + b.id)) c[1]++
        g.set(id, c)
      }
      for (const [key, g] of counts) {
        const ids = (JSON.parse(key) as string[]).filter((id) => id !== 'no_action')
        if (ids.length < 2 || !ids.every((id) => (g.get(id)?.[0] ?? 0) >= 5)) continue
        clickScores[key] = Object.fromEntries(
          ids.map((id) => {
            const [n, hits] = g.get(id)!
            return [id, (hits + 1) / (n + 2)]
          }),
        )
        // Give silence the average score, never assume a negative response.
        clickScores[key].no_action =
          Object.values(clickScores[key]).reduce((a, b) => a + b, 0) / ids.length
      }
    }
  }
  const fingerprint = early.length ? digest(early) : undefined
  if (
    digest(prior.manifest) === digest(manifest) &&
    prior.valueModel?.early?.fingerprint === fingerprint &&
    digest(prior.valueModel?.clicks41 ?? {}) === digest(clickScores)
  )
    return
  const cfg = e.optimization?.intelligence?.program?.autopilot?.journey
  if (cfg) {
    const changes = drift(samples)
    const added = samples.length - prior.n
    const corrected = prior.manifest.some((v, i) => manifest[i] !== v)
    const signal =
      prior.valueModel?.early?.fingerprint !== fingerprint ||
      digest(prior.valueModel?.clicks41 ?? {}) !== digest(clickScores)
    const threshold = cfg.sequence
      ? cadence44(cfg.minBatch, prior.n, samples.filter((x) => x.grossCents! > 0).length)
      : cfg.minBatch
    const waiting =
      !blocked &&
      !signal &&
      !corrected &&
      !changes.length &&
      prior.n > 0 &&
      added > 0 &&
      added < threshold &&
      s.now() < b.end
    const trigger = blocked
      ? '暂停并撤回'
      : corrected
        ? '迟到数据修订'
        : changes.length
          ? '分布漂移'
          : waiting
            ? '等待新样本'
            : signal
              ? '早期反馈'
              : s.now() >= b.end
                ? '结轮复核'
                : '成熟批次'
    s.put(
      'meta',
      b.id,
      JSON.stringify({ trigger, added, changes, at: s.now(), waiting, threshold }),
      'learn43',
    )
    if (waiting) return
  }
  const pool = e.optimization?.autonomy ? posterior(p, knowledge(s, b), samples, b.start) : undefined
  const valueModel = fitValueModel(p, samples, pool)
  if (pool) valueModel.pool = pool
  if (Object.keys(clickScores).length) valueModel.clicks41 = clickScores
  if (fingerprint) {
    const byLayer = new Map<string, ValueSample[]>()
    for (const r of early) {
      const key = JSON.stringify(r.candidates)
      if (!byLayer.has(key)) byLayer.set(key, [])
      byLayer.get(key)!.push(r)
    }
    valueModel.early = {
      fingerprint,
      samples: early.length,
      heads: Object.fromEntries(
        [...byLayer].map(([key, data]) => [
          key,
          fitBandit(p, data[0].candidates, data, undefined, true),
        ]),
      ),
    }
  }
  const id = nextModelId(prior)
  const converted = samples.filter((a) => a.converted).length
  const model: Model = {
    valueModel,
    id,
    parent: prior.id,
    at: s.now(),
    manifest,
    params: {},
    n: samples.length,
    coldStart: { samples: samples.length, converted },
  }
  s.put('model', id, model, b.id)
  s.log(
    (cfg
      ? 'V4.3 · '
      : e.optimization?.intelligence?.program?.adaptive
        ? e.optimization.intelligence.program.autopilot
          ? 'V4.2 · '
          : 'V4.1 · '
        : e.optimization?.intelligence?.program
          ? 'V4.0 · '
          : e.optimization?.intelligence
            ? 'V3.9 · '
            : e.optimization
              ? 'V3.7 · '
              : 'V3.6 · ') +
      id +
      ' · ' +
      samples.length +
      ' 条探测 · ' +
      manifest.length +
      ' 个完整分层批次' +
      (prior.n > samples.length ? ' · 已撤回不完整批次' : ''),
    b.id,
  )
}

export function learningReport(s: Store, b: Binding, rows: Decision[]) {
  const p = b.config,
    e = p.experiment!,
    m = s.model(b.id)
  const state = s.get('meta', b.id, stateKey)
  const status: { reasons: string[]; pending: number; blocked?: boolean } = state
    ? JSON.parse(state)
    : { reasons: [], pending: 0 }
  const stages = { protected: 0, sampling: 0, shadow: 0, confirmed: 0 }
  const strata = new Set(Object.keys(m.valueModel?.strata ?? {}))
  const filters = {
    no_price: 0,
    no_profile: 0,
    unsupported: 0,
    ...(e.optimization ? { low_supply: 0 } : {}),
  }
  let probes = 0,
    adopted = 0,
    diverged = 0,
    shadowManual = 0,
    shadowSilent = 0,
    shadowSilence = 0
  for (const d of rows) {
    const audit = d.eval.adaptiveLearning
    if (!audit || d.eval.arm !== 'ai') continue
    if (d.eval.assignment) strata.add(d.eval.assignment.stratum)
    stages[audit.stage]++
    if (audit.probe) probes++
    if (audit.stage === 'confirmed' && !audit.probe) adopted++
    if (audit.reason === 'no_price' || audit.reason === 'no_profile' || audit.reason === 'unsupported')
      filters[audit.reason]++
    if (audit.reason === 'low_supply') filters.low_supply = (filters.low_supply ?? 0) + 1
    if (audit.stage === 'shadow' && audit.candidate) {
      if (audit.candidate.recommended !== audit.baseline) diverged++
      if (audit.candidate.recommended === 'no_action') shadowSilence++
      shadowManual += audit.candidate.vsManual
      shadowSilent += audit.candidate.vsHoldout
    }
  }
  if (e.adaptiveLearning!.objective === 'incremental_net_value' && !hasPrices(p))
    status.reasons.push('待确认发送及 AI 单价')
  const layers = [...strata].map((key) => {
    const layer = m.valueModel?.strata[key]
    return {
      actions: JSON.parse(key) as string[],
      ...learningSchedule(
        p,
        layer,
        true,
        JSON.parse(key).length,
        !!m.valueModel?.pool?.[key] &&
          Object.values(m.valueModel.pool[key]).every((cell) => cell.prior > 0),
      ),
      samples: layer?.samples ?? 0,
      ess: layer?.ess ?? 0,
      batches: layer?.batches ?? 0,
      ready: layer?.ready ?? false,
      passed: layer?.passed ?? false,
      calibration: layer?.calibration ?? null,
      validation: layer?.validation,
      reasons: layer?.reasons ?? [],
      training: layer?.training,
      byAction: layer?.byAction,
      weights: layer?.weights,
      payers: layer?.payers,
      converted: layer?.converted,
      calibrationBatch: layer?.calibrationBatch,
      validationBatch: layer?.validationBatch,
    }
  })
  const history = s.all('model', b.id).map((x) => ({
    id: x.id,
    at: x.at,
    n: x.n,
    batches: x.manifest.length,
    passed: Object.values(x.valueModel?.strata ?? {}).filter((v) => v.passed).length,
  }))
  const pilot = e.confirmation!.mode === 'pilot'
  return {
    objective: e.adaptiveLearning!.objective,
    model: m.id,
    pilot,
    training: m.n,
    stages,
    probes,
    filters,
    adopted,
    blocked: !!status.blocked,
    pending: pilot ? Math.max(status.pending, probes - m.n) : 0,
    reasons: [...new Set(status.reasons)],
    layers,
    history,
    shadow: {
      scored: stages.shadow,
      diverged,
      silence: shadowSilence,
      vsManual: stages.shadow ? shadowManual / stages.shadow : null,
      vsHoldout: stages.shadow ? shadowSilent / stages.shadow : null,
    },
  }
}
export type LearningReport = ReturnType<typeof learningReport>
