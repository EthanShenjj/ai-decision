import { z } from 'zod'
import {
  check,
  isEffective,
  player,
  timestamp,
  key,
  reward,
  type Binding,
  type Decision,
  type Interval,
  type Receipt,
  type EventRow,
} from './domain'
import { digest, Store } from './store'
import { train } from './engine'

const envelope = z.object({
  source_id: key,
  population_id: key,
  batch_id: player,
  event_name: key,
  coverage_start: timestamp,
  coverage_end: timestamp,
  is_complete: z.boolean(),
  events: z.array(z.unknown()).max(5000),
})
const eventSchema = z.object({
  event_id: player,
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
function validReceipts(s: Store, b: Binding) {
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
function mergeCoverage(receipts: Receipt[]) {
  const periods: Interval[] = []
  for (const r of receipts.sort((a, b) => a.coverage_start - b.coverage_start)) {
    const last = periods.at(-1)
    if (last && last[1] >= r.coverage_start) last[1] = Math.max(last[1], r.coverage_end)
    else periods.push([r.coverage_start, r.coverage_end])
  }
  return periods
}
export function coverage(s: Store, b: Binding, decisionId?: string) {
  return mergeCoverage(validReceipts(s, b).filter((r) => !r.decisionId || r.decisionId === decisionId))
}
export function ingest(s: Store, body: unknown, decisionId?: string) {
  const data = envelope.parse(body),
    { events, ...meta } = data,
    hash = digest(decisionId ? { data, decisionId } : data),
    at = s.now()
  check(meta.coverage_start < meta.coverage_end && meta.coverage_end <= at, 'COVERAGE_INVALID')
  const prev = s.get('receipt', data.batch_id, data.source_id)
  if (prev) {
    check(prev.digest === hash, 'IDEMPOTENCY_CONFLICT', 'batch_id', 409)
    return prev
  }
  const receipt: Receipt = { ...meta, accepted: 0, duplicate: 0, errors: [], digest: hash, at }
  if (decisionId) receipt.decisionId = decisionId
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
function rebuild(s: Store, b: Binding, decisions: Decision[], modelId: string) {
  const rows = decisions.filter((d) => !d.eval.blocked && d.rewards.length)
  if (b.config.algorithm === 'llm' || b.config.algorithm === 'random' || !rows.length) return
  const previous = s.model(b.id)
  const manifest = rows.map((d) => d.id + '@' + d.rewards.length)
  if (digest(manifest) === digest(previous.manifest)) return
  const params = train(
    b.config.algorithm,
    rows.map((d) => ({ action: d.eval.action, x: d.eval.x, value: reward(d)! })),
  )
  s.put(
    'model',
    modelId,
    { id: modelId, at: s.now(), manifest, n: rows.length, parent: previous.id, params },
    b.id,
  )
}
export function settle(s: Store, correct?: string, onlyBinding?: string) {
  const now = s.now(),
    all = s.all('binding').map((b) => ({ b, rows: s.all('decision', b.id) }))
  const windows = new Map<string, Decision[]>()
  const scope = (b: Binding, subject: string) =>
    [b.config.source, b.config.population, b.config.event, subject].join('|')
  for (const { b, rows } of all)
    for (const d of rows) {
      const k = scope(b, d.player)
      if (!windows.has(k)) windows.set(k, [])
      windows.get(k)!.push(d)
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
    for (const e of s.all('event', p.source)) {
      if (e.population !== p.population || e.event_name !== p.event) continue
      if (!events.has(e.player_key)) events.set(e.player_key, [])
      events.get(e.player_key)!.push(e)
    }
    const model = 'M' + String(s.all('model', b.id).length + 1).padStart(3, '0')
    for (const d of rows) {
      const before = JSON.stringify(d)
      const individual = targeted.get(d.id)
      d.gaps = gaps(d.at, d.end, individual ? mergeCoverage([...broad, ...individual]) : periods)
      const matches = (events.get(d.player) ?? [])
        .filter((e) => e.occurred_at >= d.at && e.occurred_at < d.end)
        .sort((a, b) => a.occurred_at - b.occurred_at)
      const unique = matches.filter(
        (e) =>
          windows.get(scope(b, d.player))!.filter((w) => w.at <= e.occurred_at && e.occurred_at < w.end)
            .length === 1,
      )
      d.ambiguous = matches.length !== unique.length
      d.event = unique[0]?.event_id
      d.eventAt = unique[0]?.occurred_at
      d.eventReceived = unique[0]?.received
      const value = d.event ? 1 : 0
      d.conflict = !!d.rewards.length && reward(d) !== value
      if (
        !d.ambiguous &&
        now >= d.end &&
        !d.gaps.length &&
        isEffective(d) &&
        (!d.rewards.length || (d.conflict && d.id === correct))
      ) {
        if (d.conflict) {
          s.log('复核更正 ' + d.id + ' · ' + reward(d) + ' → ' + value, b.id)
          corrected = true
        }
        d.conflict = false
        d.rewards.push({
          at: now,
          event: d.event,
          value,
          model: p.algorithm === 'llm' ? d.eval.model : p.algorithm === 'random' ? '基准' : model,
        })
        settled++
      }
      if (JSON.stringify(d) !== before) s.put('decision', d.player, d, b.id)
    }
    rebuild(s, b, rows, model)
  }
  check(!correct || corrected, 'CORRECTION_INVALID')
  return settled
}
