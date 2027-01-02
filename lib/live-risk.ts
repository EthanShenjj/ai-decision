import { z } from 'zod'
import { check, hour, day, key, player, timestamp, type Binding, type Decision } from './domain'
import { digest, type Store } from './store'
import { coverageCheck } from './feedback'
import { readFinance, type UserFinance } from './experiment-finance'
import { reconciliationReport } from './hermes-reconciliation'
import { rollback, reviewReleases } from './rollout'

const ns = (b: Binding) => 'exposure:' + b.id
const suppressed = (b: Binding) => 'suppression:' + digest([b.config.source, b.config.identityType])
const signalBatch = z.strictObject({
  source_id: key,
  run_id: key,
  complete_through: timestamp,
  signals: z
    .array(
      z.strictObject({
        event_id: player,
        decision_id: player,
        player_key: player,
        kind: z.enum(['complaint', 'unsubscribe']),
        occurred_at: timestamp,
      }),
    )
    .max(5000),
})

export function riskState(s: Store, b: Binding) {
  const limits = b.config.experiment!.optimization!.autonomy!,
    scope = ns(b)
  const get = (k: string) => s.get('clock', k, scope) ?? 0
  const open = get('open'),
    through = get('through')
  const dynamic = b.config.experiment?.optimization?.intelligence
  const cached = s.get('clock', 'reserved', scope) ?? open * limits.unitCents
  const expires = get('releaseUntil')
  const reserved = dynamic
    ? expires && expires <= s.now()
      ? Math.max(cached, open * limits.unitCents)
      : cached
    : open * limits.unitCents
  const ceiling = Math.min(
    limits.openCents,
    b.rollout ? Math.max(0, b.rollout.terms.lossCents - b.rollout.loss) : Infinity,
  )
  const remaining = Math.max(
    0,
    Math.min(limits.openUsers - open, Math.floor((ceiling - reserved) / limits.unitCents)),
  )
  return {
    open,
    reserved,
    ceiling,
    remaining: b.paused || s.get('meta', b.id, 'risk-stop') || s.now() >= b.end ? 0 : remaining,
    ...(dynamic && {
      pendingRefund: get('pendingRefund'),
      refundCents: get('refundCents'),
      settled: get('settled'),
      pendingCheck: get('pendingCheck'),
    }),
    complaints: get('complaint'),
    optouts: get('unsubscribe'),
    failures: get('failures'),
    through,
    fresh:
      s.env === 'simulation' ||
      (through >= b.start && through >= Math.min(s.now() - hour / 2, b.end + b.config.hours * hour)),
    stop: s.get('meta', b.id, 'risk-stop'),
  }
}
export function stopRisk(s: Store, b: Binding, reason: string) {
  if (s.get('meta', b.id, 'risk-stop')) return
  s.put('meta', b.id, reason, 'risk-stop')
  const live = s.get('binding', b.id)!
  if (live.rollout?.status === 'active') rollback(s, live, reason)
  else {
    live.paused = true
    s.put('binding', b.id, live)
    s.log('V3.8 · 已熔断 · ' + reason, b.id)
  }
}

// Every arm consumes the same conservative reservation, before the arm is known.
// Admission and debit share the existing BEGIN IMMEDIATE transaction.
export function guardRisk(s: Store, b: Binding, user: string, existing: boolean) {
  if (b.config.experiment) check(!s.get('meta', user, suppressed(b)), 'CONTACT_SUPPRESSED')
  const a = b.config.experiment?.optimization?.autonomy
  if (!a) return
  const r = riskState(s, b)
  check(!r.stop, 'SAFETY_STOP')
  check(s.env !== 'test' || a.riskAccepted, 'RISK_UNCONFIRMED')
  check(r.fresh, 'SAFETY_STALE')
  if (!existing) check(r.remaining > 0, 'RISK_CAPACITY')
}
export function reserveRisk(s: Store, b: Binding) {
  const scope = ns(b)
  const open = s.get('clock', 'open', scope) ?? 0
  if (b.config.experiment?.optimization?.intelligence) {
    const unit = b.config.experiment.optimization.autonomy!.unitCents
    s.put('clock', 'reserved', (s.get('clock', 'reserved', scope) ?? open * unit) + unit, scope)
  }
  s.put('clock', 'open', open + 1, scope)
}

export function importSafety(s: Store, b: Binding, input: unknown) {
  const a = b.config.experiment?.optimization?.autonomy
  check(a, 'SAFETY_NOT_ENABLED')
  const data = signalBatch.parse(input)
  check(data.source_id === b.config.source && data.run_id === b.config.run, 'SAFETY_SCOPE')
  check(data.complete_through >= b.start && data.complete_through <= s.now(), 'SAFETY_WINDOW')
  const scope = ns(b)
  let accepted = 0
  for (const event of data.signals) {
    const d = s.get('decision', event.player_key, b.id)
    check(
      d &&
        d.eval.arm &&
        d.eval.action !== 'no_action' &&
        (d.id === event.decision_id ||
          d.steps44?.some(
            (t) =>
              t.id === event.decision_id &&
              t.write === 'accepted' &&
              t.dispatch43!.at! <= event.occurred_at,
          )) &&
        event.occurred_at >= d.at &&
        event.occurred_at <= data.complete_through,
      'SAFETY_MISMATCH',
    )
    const id = event.event_id,
      prior = s.get('meta', id, scope + ':signals')
    check(!prior || prior === digest(event), 'SAFETY_CONFLICT')
    if (prior) continue
    s.put('meta', id, digest(event), scope + ':signals')
    s.put('meta', event.player_key, '1', suppressed(b))
    const person = scope + ':' + event.kind
    if (s.get('meta', event.player_key, person)) continue
    s.put('meta', event.player_key, '1', person)
    s.put('clock', event.kind, (s.get('clock', event.kind, scope) ?? 0) + 1, scope)
    accepted++
  }
  s.put(
    'clock',
    'through',
    Math.max(data.complete_through, s.get('clock', 'through', scope) ?? 0),
    scope,
  )
  const r = riskState(s, b)
  if (r.complaints >= a.complaints || r.optouts >= a.optouts) stopRisk(s, b, '投诉或退订人数达到上限')
  refreshExposure(s, b, s.all('decision', b.id))
  reviewReleases(s)
  if (b.config.experiment?.optimization?.intelligence?.program?.adaptive)
    s.put('clock', b.id, 1, 'wake41')
  return { accepted, ...riskState(s, s.get('binding', b.id)!) }
}

export function refreshExposure(s: Store, b: Binding, decisions: Decision[]) {
  const e = b.config.experiment!,
    a = e.optimization?.autonomy
  if (!a || s.get('meta', b.id, 'risk-stop')) return
  const rows = decisions.filter((d) => d.eval.arm)
  if (!rows.length) return
  const receipt = reconciliationReport(s, b, rows)
  const failed = receipt.failed + receipt.blocked
  s.put('clock', 'failures', failed, ns(b))
  if (receipt.confirmed >= 10 && failed * 100 >= a.failPercent * receipt.confirmed)
    return stopRisk(s, b, '渠道失败率超限')
  if (
    receipt.error ||
    receipt.issues.some((i) => i.code !== 'write_failed') ||
    rows
      .flatMap((d) => [d, ...(d.steps44 ?? [])])
      .some(
        (d) =>
          d.write === 'unknown' ||
          d.write === 'rejected' ||
          (d.write === 'pending' &&
            (d.dispatch43 && !d.attempts
              ? s.now() >= d.dispatch43.expires
              : s.now() - (d.dispatch43?.at ?? d.at) > 60000)),
      )
  )
    return stopRisk(s, b, '回写或执行对账异常')
  const net = e.adaptiveLearning!.objective === 'incremental_net_value'
  const smart = e.optimization?.intelligence
  const interim = new Map<string, UserFinance>()
  const finance = net ? readFinance(s, b, rows, smart ? interim : undefined) : undefined
  if (finance?.status === 'blocked') return stopRisk(s, b, '财务账单冲突')
  const window = b.config.hours * hour
  const wait =
    window +
    (net
      ? Math.max(
          e.confirmation!.refundHours * hour,
          s.env === 'test' && b.config.source === 'coffeebar_1772' ? 7 * day : 0,
        )
      : 0)
  const covered = coverageCheck(s, b)
  const ready = rows.filter((d) => d.at + wait <= s.now())
  const through = riskState(s, b).through
  const settled =
    ready.length &&
    reconciliationReport(s, b, ready).passed &&
    ready.every(
      (d) =>
        !d.conflict &&
        !d.ambiguous &&
        covered(d, d.at + window) &&
        (!finance || finance.users.has(d.id)) &&
        (s.env === 'simulation' || through >= d.at + window),
    )
  if (!smart) s.put('clock', 'open', rows.length - (settled ? ready.length : 0), ns(b))
  else {
    // Partition by time before inspecting outcomes. One incomplete cohort
    // retains its entire reservation. No selection by arm or observed profit.
    const groups = new Map<number, Decision[]>()
    for (const d of rows) {
      const key = Math.floor(d.at / hour)
      const batch = groups.get(key) ?? []
      batch.push(d)
      groups.set(key, batch)
    }
    let closed = 0,
      pendingRefund = 0,
      refundCents = 0,
      pendingCheck = 0,
      releaseUntil = 0
    const now = s.now()
    const fixed =
      (e.economics?.aiCostCents ?? 0) +
      (e.economics?.sendCostCents ?? 0) * (smart.program?.autopilot?.journey?.sequence?.maxSteps ?? 1)
    const minimum = Math.max(fixed, Math.ceil((a.unitCents * smart.refundReservePercent) / 100))
    for (const batch of groups.values()) {
      if (batch.some((d) => d.at + window > now)) continue
      const verified =
        batch.every(
          (d) =>
            !d.conflict &&
            !d.ambiguous &&
            covered(d, d.at + window) &&
            (s.env === 'simulation' || through >= d.at + window),
        ) && reconciliationReport(s, b, batch).passed
      if (!verified) {
        pendingCheck += batch.length
        continue
      }
      if (
        batch.every((d) => d.at + wait <= now && (!net || finance!.users.has(d.id))) &&
        (!b.rollout || settled)
      ) {
        closed += batch.length
        continue
      }
      // Require the first complete ledger for every user, including zero orders.
      // An overdue or partially revised cohort returns to the full reservation.
      if (!net || batch.some((d) => d.at + wait <= now || !interim.has(d.id))) {
        pendingCheck += batch.length
        continue
      }
      pendingRefund += batch.length
      for (const d of batch) {
        releaseUntil = Math.min(releaseUntil || Infinity, d.at + wait)
        const bill = interim.get(d.id)!
        refundCents += Math.max(minimum, fixed + bill.costCents + bill.grossCents)
      }
    }
    const open = rows.length - closed
    const reserved = (open - pendingRefund) * a.unitCents + refundCents
    if (!Number.isSafeInteger(reserved)) return stopRisk(s, b, '风险金额超出安全范围')
    for (const [name, value] of Object.entries({
      open,
      reserved,
      pendingRefund,
      refundCents,
      settled: closed,
      pendingCheck,
      releaseUntil,
    }))
      s.put('clock', name, value, ns(b))
  }
  // Early warning based on covered conversion windows; never interpret a missing response as a zero.
  const observed = rows.filter(
    (d) => d.at + window <= s.now() && covered(d, d.at + window) && !d.conflict && !d.ambiguous,
  )
  if (observed.length < 60) return
  const events = new Map<string, number[]>()
  for (const v of s.all('event', b.config.source))
    if (
      v.population === b.config.population &&
      v.event_name === b.config.event &&
      v.received <= s.now()
    ) {
      const list = events.get(v.player_key) ?? []
      list.push(v.occurred_at)
      events.set(v.player_key, list)
    }
  const rates = ['ai', 'manual'].map((arm) => {
    const group = observed.filter((d) => d.eval.arm === arm)
    const hits = group.filter((d) =>
      events.get(d.player)?.some((t) => t >= d.at && t < d.at + window),
    ).length
    return { n: group.length, hits, rate: hits / group.length }
  })
  const [ai, m] = rates
  if (ai.n >= 30 && m.n >= 30 && m.hits >= 10 && ai.rate <= m.rate * (1 - a.dropPercent / 100)) {
    const pooled = (ai.hits + m.hits) / (ai.n + m.n)
    if (m.rate - ai.rate > 3.29 * Math.sqrt(pooled * (1 - pooled) * (1 / ai.n + 1 / m.n)))
      stopRisk(s, b, '成熟转化率相对人工显著下滑')
  }
}
