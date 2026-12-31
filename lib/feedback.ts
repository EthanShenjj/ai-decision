import { reviewReleases } from './rollout'
import { pricing, reportedCosts, settleCosts } from './profit'
import { z } from 'zod'
import {
  check,
  hour,
  attributionEnd,
  attributionStart,
  type WindowDecision,
  type Decision,
  isEffective,
  failedExecution,
  player,
  timestamp,
  key,
  revenueReward,
  type Binding,
  type Interval,
  type Receipt,
  type EventRow,
} from './domain'
import { digest, Store, type Tables } from './store'
import { resolveTouch, type Candidate, type Ownership } from './multitouch'
import { nextModelId, rebuildModels, skipTraining } from './learning'
import { creditFilter } from './credit-v265'
import { experimentPopulationPrefix } from './coffeebar-v310'

export function inWindow(d: WindowDecision, occurredAt: number) {
  const start = attributionStart(d)
  return start !== undefined && start <= occurredAt && occurredAt < d.end
}

const envelope = z.object({
  binding_id: player.optional(),
  source_id: key,
  population_id: key,
  batch_id: player,
  event_name: key,
  coverage_start: timestamp,
  coverage_end: timestamp,
  is_complete: z.boolean(),
  events: z.array(z.unknown()).max(5000),
})
const moneyField = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative().max(1_000_000_000))
const expense = z.preprocess((v) => (v === '' ? undefined : v), moneyField.optional())
const eventSchema = z.object({
  event_id: player,
  amount_cents: moneyField.optional(),
  coupon_cost_cents: expense,
  gift_cost_cents: expense,
  decision_id: z.preprocess((v) => (v === '' ? undefined : v), player.optional()),
  player_key: player,
  event_name: key,
  occurred_at: timestamp,
})
export function gaps(start: number, end: number, periods: Interval[]) {
  const result: Interval[] = []
  for (const [l, r] of periods) {
    if (l >= end) break
    if (l > start) result.push([start, l])
    start = Math.max(start, r)
    if (start >= end) break
  }
  if (start < end) result.push([start, end])
  return result
}
export function validReceipts(s: Store, b: Binding) {
  const p = b.config
  return s
    .all('receipt', p.source)
    .filter(
      (r) =>
        r.population_id === p.population &&
        r.event_name === p.event &&
        r.is_complete &&
        !r.errors.length,
    )
}
export function mergeCoverage(receipts: Receipt[]) {
  const periods: Interval[] = []
  for (const r of receipts.sort((a, b) => a.coverage_start - b.coverage_start)) {
    const last = periods.at(-1)
    if (last && last[1] >= r.coverage_start) last[1] = Math.max(last[1], r.coverage_end)
    else periods.push([r.coverage_start, r.coverage_end])
  }
  return periods
}
// Common outcome horizon from first assignment. Neither the action-specific
// attribution window nor lack of a delivery receipt shortens it for controls.
export function coverageCheck(s: Store, b: Binding) {
  const broad: Receipt[] = []
  const targeted = new Map<string, Receipt[]>()
  for (const receipt of validReceipts(s, b)) {
    if (!receipt.decisionId) broad.push(receipt)
    else {
      const list = targeted.get(receipt.decisionId) ?? []
      list.push(receipt)
      targeted.set(receipt.decisionId, list)
    }
  }
  const periods = mergeCoverage(broad)
  return (d: Decision, end: number) => {
    const individual = targeted.get(d.id)
    const span = individual ? mergeCoverage([...broad, ...individual]) : periods
    return !gaps(d.at, end, span).length
  }
}

export function coverage(s: Store, b: Binding, decisionId?: string) {
  return mergeCoverage(validReceipts(s, b).filter((r) => !r.decisionId || r.decisionId === decisionId))
}
export function ingest(s: Store, body: unknown, decisionId?: string) {
  const data = envelope.parse(body),
    { events, binding_id, ...meta } = data,
    // The workbench binding is a view selector, outside the legacy batch digest.
    payload = { ...meta, events },
    hash = digest(decisionId ? { data: payload, decisionId } : payload),
    at = s.now()
  // Dedicated TA populations use per-decision warehouse receipts only. This
  // also protects a new round from a CSV imported before it is published.
  if (s.env === 'test' && meta.population_id.startsWith(experimentPopulationPrefix))
    check(decisionId && meta.batch_id.startsWith('ta72_'), 'LOGIN_FEEDBACK_MANAGED')
  check(meta.coverage_start < meta.coverage_end && meta.coverage_end <= at, 'COVERAGE_INVALID')
  const prev = s.get('receipt', data.batch_id, data.source_id)
  if (prev) {
    check(prev.digest === hash, 'IDEMPOTENCY_CONFLICT', 'batch_id', 409)
    return prev
  }
  const receipt: Receipt = { ...meta, accepted: 0, duplicate: 0, errors: [], digest: hash, at }
  if (decisionId) receipt.decisionId = decisionId
  const monetary = s
    .all('binding')
    .filter(
      ({ config: p }) =>
        p.revenue &&
        p.source === meta.source_id &&
        p.population === meta.population_id &&
        p.event === meta.event_name,
    )
  events.forEach((raw, i) => {
    const result = eventSchema.safeParse(raw)
    if (!result.success) {
      receipt.errors.push(
        '行 ' + (i + 2) + ' · ' + result.error.issues.map((v) => v.path.join('.')).join(', '),
      )
      return
    }
    const e = result.data
    if (
      e.amount_cents === undefined &&
      monetary.some((b) => {
        if (binding_id === b.id) return true
        const d = s.get('decision', e.player_key, b.id)
        if (
          b.config.experiment &&
          d?.eval.arm &&
          d.at <= e.occurred_at &&
          e.occurred_at < d.at + b.config.hours * hour
        )
          return true
        return (
          d &&
          !failedExecution(d) &&
          d.write !== 'rejected' &&
          d.at <= e.occurred_at &&
          (attributionStart(d) === undefined || inWindow(d, e.occurred_at))
        )
      })
    ) {
      receipt.errors.push('行 ' + (i + 2) + ' · 金额奖励需要 amount_cents（整数分）')
      return
    }
    if (
      e.event_name !== meta.event_name ||
      e.occurred_at < meta.coverage_start ||
      e.occurred_at >= meta.coverage_end
    ) {
      receipt.errors.push('行 ' + (i + 2) + ' · 事件名或发生时间不属于声明范围')
      return
    }
    const found = s.get('event', e.event_id, meta.source_id)
    if (found) {
      const { received, ...original } = found
      if (digest(original) !== digest({ ...e, population: meta.population_id }))
        receipt.errors.push('行 ' + (i + 2) + ' · EVENT_ID_CONFLICT')
      else receipt.duplicate++
    } else {
      s.put('event', e.event_id, { ...e, population: meta.population_id, received: at }, meta.source_id)
      receipt.accepted++
    }
  })
  s.put('receipt', data.batch_id, receipt, meta.source_id)
  return receipt
}
export function settle(s: Store, correct?: string, onlyBinding?: string, taHits?: ReadonlySet<string>) {
  const now = s.now(),
    all = s.all('binding').map((b) => ({ b, rows: s.all('decision', b.id) }))
  const calibration = new Map<string, Tables['event'][]>()
  const credit = creditFilter(
    all,
    (source) => {
      const events = s.all('event', source)
      calibration.set(source, events)
      return events
    },
    onlyBinding,
  )
  const windows = new Map<string, Candidate[]>()
  const resolved = new Map<string, Ownership>()
  const scope = (b: Binding, subject: string) =>
    [b.config.source, b.config.population, b.config.event, subject].join('|')
  for (const { b, rows } of all)
    for (const d of rows) {
      const k = scope(b, d.player)
      if (!windows.has(k)) windows.set(k, [])
      windows.get(k)!.push({ d, p: b.config, action: d.eval.action })
    }
  let settled = 0,
    corrected = false
  for (const { b, rows } of all) {
    if (!rows.length || (onlyBinding && b.id !== onlyBinding)) continue
    const p = b.config,
      receipts = validReceipts(s, b),
      broad = receipts.filter((r) => !r.decisionId),
      periods = mergeCoverage(broad),
      targeted = new Map<string, Receipt[]>(),
      events = new Map<string, (EventRow & { received: number })[]>()
    for (const r of receipts) {
      if (!r.decisionId) continue
      const group = targeted.get(r.decisionId) ?? []
      group.push(r)
      targeted.set(r.decisionId, group)
    }
    for (const e of calibration.get(p.source) ?? s.all('event', p.source)) {
      if (e.population !== p.population || e.event_name !== p.event) continue
      if (!events.has(e.player_key)) events.set(e.player_key, [])
      events.get(e.player_key)!.push(e)
    }
    const model = nextModelId(s.model(b.id))
    for (const d of rows) {
      const before = JSON.stringify(d)
      delete d.attribution
      delete d.revenue
      const start = attributionStart(d)
      if (start === undefined) {
        // Preserve the revision log for audit. There is no active attribution.
        d.gaps = []
        delete d.event
        delete d.eventAt
        delete d.eventReceived
        delete d.creditAudit
        delete d.conflict
        delete d.ambiguous
        if (JSON.stringify(d) !== before) s.put('decision', d.player, d, b.id)
        continue
      }
      const individual = targeted.get(d.id)
      d.gaps = gaps(start, d.end, individual ? mergeCoverage([...broad, ...individual]) : periods)
      const matches = (events.get(d.player) ?? [])
        .filter((e) => inWindow(d, e.occurred_at))
        .sort((a, b) => a.occurred_at - b.occurred_at)
      const outcomes = matches.map((e) => {
        const key = p.source + '|' + e.event_id
        let outcome = resolved.get(key)
        if (!outcome) {
          const eligible = windows.get(scope(b, d.player))!.filter((w) => inWindow(w.d, e.occurred_at))
          outcome = resolveTouch(eligible, e.decision_id)
          resolved.set(key, outcome)
        }
        return { e, ...outcome }
      })
      const payments = outcomes.filter((o) => o.owner === d.id).map((o) => o.e)
      // Preserve all payments on the original unique assignment. Censoring
      // spontaneous purchases only on the treatment side would bias uplift,
      // billed subsidies and the payment floor. Filter channel credit alone.
      const audit = p.revenue?.uplift?.v250?.adaptive && credit?.(d, p, payments)
      if (audit) d.creditAudit = audit
      else delete d.creditAudit
      const withheld =
        audit && audit.withheld.length ? new Set(audit.withheld.map((x) => x.event)) : undefined
      // Prefer a verified order when several payments belong to the same
      // decision. Leave the chronological financial ledger untouched.
      const explicit = p.revenue?.uplift?.v250?.intelligent
        ? outcomes.find((o) => o.owner === d.id && o.method === 'direct')
        : undefined
      const won = explicit ?? outcomes.find((o) => o.owner === d.id && !withheld?.has(o.e.event_id))
      if (p.revenue?.uplift?.v250?.integrated && d.eval.action === 'no_action' && d.eval.uplift) {
        // One randomized control, several comparisons. Use the same duration
        // as the eligible channel without changing this decision's own bill,
        // pay label, event ownership or public window.
        delete d.controlCents
        for (const id of d.eval.uplift.candidates) {
          const end = attributionEnd(p, id, d.at)
          if (end === d.end || end > now) continue
          let cents = outcomes.reduce(
            (sum, o) => sum + (o.owner === d.id && o.e.occurred_at < end ? (o.e.amount_cents ?? 0) : 0),
            0,
          )
          if (end > d.end) {
            const span = individual ? mergeCoverage([...broad, ...individual]) : periods
            if (gaps(d.end, end, span).length) continue
            // Do not extend an organic comparison into a second intervention.
            if (
              windows
                .get(scope(b, d.player))!
                .some(
                  ({ d: other }) =>
                    other.id !== d.id &&
                    other.write !== 'rejected' &&
                    other.at < end &&
                    other.end > d.end,
                )
            )
              continue
            const later = (events.get(d.player) ?? []).filter(
              (e) => e.occurred_at >= d.end && e.occurred_at < end,
            )
            if (later.some((e) => e.amount_cents == null || e.decision_id)) continue
            cents += later.reduce((sum, e) => sum + e.amount_cents!, 0)
          }
          ;(d.controlCents ??= {})[id] = cents
        }
      }
      const unresolved = outcomes.find((o) => !o.owner)
      d.ambiguous = !!unresolved
      const trace = unresolved ?? won ?? outcomes.find((o) => o.owner === d.id) ?? outcomes[0]
      if (p.multiTouch && trace) {
        d.attribution =
          !won && withheld
            ? { method: 'unresolved', event: trace.e.event_id }
            : {
                method: !unresolved && !won ? 'assisted' : trace.method,
                event: trace.e.event_id,
                owner: trace.owner,
              }
      }
      d.event = won?.e.event_id
      d.eventAt = won?.e.occurred_at
      d.eventReceived = won?.e.received
      if (p.revenue) {
        const paidCosts = p.revenue.costs && reportedCosts(payments, pricing(p, d.eval.action))
        d.revenue = {
          ...(paidCosts && { paidCosts }),
          amountCents: payments.reduce((sum, e) => sum + (e.amount_cents ?? 0), 0),
          eventIds: payments.map((e) => e.event_id),
          ...(payments.some((e) => e.amount_cents === undefined) ? { missing: true } : {}),
        }
      }
      const value = p.revenue
        ? revenueReward(d.revenue!.amountCents, p.revenue.capCents)
        : d.event
          ? 1
          : 0
      const assisted = d.attribution?.method === 'assisted'
      const previous = d.rewards.at(-1)
      // An extra order above the training cap still changes accounting and needs review.
      d.conflict =
        !d.ambiguous &&
        !assisted &&
        !d.revenue?.missing &&
        !!previous &&
        (previous.value !== value ||
          (!!d.revenue &&
            (previous.amountCents !== d.revenue.amountCents ||
              JSON.stringify(previous.paidCosts) !== JSON.stringify(d.revenue.paidCosts) ||
              JSON.stringify(previous.eventIds) !== JSON.stringify(d.revenue.eventIds))))
      if (
        !assisted &&
        !d.revenue?.missing &&
        !d.ambiguous &&
        now >= d.end &&
        !d.gaps.length &&
        isEffective(d) &&
        (!previous ||
          (d.conflict &&
            (d.id === correct || (previous.value === 0 && value === 1 && taHits?.has(d.id)))) ||
          (p.multiTouch && !d.conflict && previous.event !== d.event))
      ) {
        if (d.conflict) {
          const change = d.revenue
            ? previous?.amountCents + ' → ' + d.revenue.amountCents + ' 分'
            : previous?.value + ' → ' + value
          s.log('复核更正 ' + d.id + ' · ' + change, b.id)
          corrected = true
        }
        d.conflict = false
        d.rewards.push({
          at: now,
          event: d.event,
          value,
          ...(p.revenue?.costs &&
            d.revenue &&
            settleCosts(p, d, d.revenue.amountCents, d.revenue.paidCosts)),
          ...(d.revenue && { amountCents: d.revenue.amountCents, eventIds: d.revenue.eventIds }),
          model:
            d.eval.arm === 'manual' || d.eval.arm === 'holdout'
              ? '实验对照，仅结算'
              : p.algorithm === 'llm'
                ? d.eval.model
                : p.algorithm === 'random'
                  ? '基准'
                  : d.eval.adaptiveLearning
                    ? d.eval.adaptiveLearning.probe
                      ? '探测样本，按整批执行和优化目标核验后学习'
                      : '非探测用户，不参与训练'
                    : d.eval.conversionUplift
                      ? d.eval.conversionUplift.mode === 'probe'
                        ? '随机探测，同批执行和转化验证全部通过后纳入增量训练'
                        : '非随机探测，仅结算'
                      : d.eval.uplift?.probability === 1 || d.eval.uplift?.actualExploreRate === 0
                        ? '未开启随机探索，结果仅结算'
                        : skipTraining(d)
                          ? '无可选触达或执行失败，未训练'
                          : model,
        })
        settled++
      }
      if (JSON.stringify(d) !== before) s.put('decision', d.player, d, b.id)
    }
  }
  check(!correct || corrected, 'CORRECTION_INVALID')
  rebuildModels(s, all, onlyBinding)
  if (all.some((r) => r.b.rollout)) reviewReleases(s)
  return settled
}
