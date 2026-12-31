import { z } from 'zod'
import {
  check,
  dateKey,
  DomainError,
  hour,
  key,
  player,
  timestamp,
  type Binding,
  type Decision,
  type Execution,
} from './domain'
import { recordExecution } from './execution'
import { settle } from './feedback'
import { digest, type Store } from './store'

const receipt = z.strictObject({
  receipt_id: player,
  decision_id: player,
  run_id: key,
  player_key: player,
  action_id: key,
  route: z.string().min(1).max(256),
  flow_uuid: player,
  node_id: player,
  message_id: player,
  delivery: z.enum(['sent', 'delivered', 'failed', 'blocked']),
  occurred_at: timestamp,
})
const batch = z
  .strictObject({
    receipts: z.array(receipt).max(5000),
    // Only the complete channel stream (including unplanned sends) can certify silence.
    complete_through: timestamp.optional(),
  })
  .refine((x) => x.receipts.length || x.complete_through !== undefined)
type Event = z.infer<typeof receipt>
export type NodeObservation = {
  day: string
  flow_uuid: string
  node_id: string
  player_key: string
  action_id: string
  delivery: Execution['delivery'] | 'attempted'
}
type Issue = {
  decisionId: string
  code:
    'conflict' | 'unauthorized' | 'unexpected' | 'mismatch' | 'unmatched' | 'missing' | 'write_failed'
  at: number
}
const scope = (b: Binding) => 'hermes:' + b.id
const issues = (b: Binding) => 'hermes-issues:' + b.id
const mapping = z.record(key, z.strictObject({ flowUuid: player, nodes: z.record(player, key) }))
export type FlowMap = z.infer<typeof mapping>[string]

// A version must belong to exactly one round. A node ID names a sending
// node, never the webhook which wrote the decision. Pin at first use.
export function flowMap(s: Store, b: Binding, pin = true): FlowMap {
  const saved = s.get('meta', 'flow', scope(b))
  if (saved) return JSON.parse(saved)
  let input: unknown
  try {
    input = JSON.parse(process.env.HERMES_EXECUTION_MAP ?? '{}')
  } catch {
    throw new DomainError('HERMES_MAP_INVALID')
  }
  const data = mapping.safeParse(input)
  check(data.success, 'HERMES_MAP_INVALID')
  const spec = data.data[b.config.run]
  check(spec && Object.hasOwn(data.data, b.config.run), 'HERMES_MAP_REQUIRED')
  const actions = b.config.actions.map((a) => a.id).filter((id) => id !== 'no_action')
  const mapped = Object.values(spec.nodes)
  check(
    actions.every((id) => mapped.includes(id)) &&
      mapped.every((id) => actions.includes(id)) &&
      Object.values(data.data).filter((x) => x.flowUuid === spec.flowUuid).length === 1,
    'HERMES_MAP_INVALID',
  )
  const owner = s.get('meta', spec.flowUuid, 'hermes-flows')
  check(!owner || owner === b.id, 'HERMES_FLOW_REUSED')
  if (pin) {
    s.put('meta', spec.flowUuid, b.id, 'hermes-flows')
    s.put('meta', 'flow', JSON.stringify(spec), scope(b))
  }
  return spec
}

export function flowStatus(s: Store, b: Binding) {
  if (!b.config.experiment?.verification) return
  try {
    const flow = flowMap(s, b, false)
    return { version: flow.flowUuid, nodes: Object.keys(flow.nodes).length }
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    return { error: e.code }
  }
}

export function importHermes(s: Store, b: Binding, input: unknown) {
  const body = batch.parse(input)
  check(
    body.complete_through === undefined || body.complete_through <= s.now(),
    'HERMES_COVERAGE_INVALID',
  )
  return reconcile(s, b, body.receipts, body.complete_through)
}

// Callers hold a transaction. A node report only supplies an observation
// day. Never synthesize a provider message ID or an execution timestamp.
export function reconcile(s: Store, b: Binding, rows: (Event | NodeObservation)[], through?: number) {
  check(b.config.experiment?.verification, 'HERMES_VERIFICATION_DISABLED')
  const map = s.env === 'test' ? flowMap(s, b) : undefined
  const now = s.now(),
    ns = scope(b)
  let accepted = 0,
    duplicate = 0,
    anomalies = 0,
    silence = 0
  const issue = (code: Issue['code'], d: Decision | undefined, ref: string) => {
    const id = d?.id ?? '—'
    const k = digest([id, code, ref])
    if (s.get('meta', k, issues(b))) return
    s.put('meta', k, JSON.stringify({ decisionId: id, code, at: now }), issues(b))
    if (d) {
      d.executionInvalid = true
      s.put('decision', d.player, d, b.id)
    }
    anomalies++
  }
  for (const r of rows) {
    const event = 'occurred_at' in r ? r : undefined
    const d = s.get('decision', r.player_key, b.id)
    const ref = event ? digest(['receipt', event.receipt_id]) : digest(['report', r])
    const hash = digest(r)
    const prev = s.get('meta', ref, ns)
    if (prev) {
      if (prev === hash) {
        if (event) duplicate++
        continue
      }
      const original = s.get('meta', ref, ns + ':owner')
      if (original && original !== r.player_key)
        issue('conflict', s.get('decision', original, b.id), ref)
      issue('conflict', d, ref)
      continue
    }
    s.put('meta', ref, hash, ns)
    if (event && d) s.put('meta', ref, d.player, ns + ':owner')
    if (!d) {
      issue('unmatched', undefined, ref)
      continue
    }
    if (
      map &&
      (map.flowUuid !== r.flow_uuid ||
        !Object.hasOwn(map.nodes, r.node_id) ||
        map.nodes[r.node_id] !== r.action_id)
    ) {
      issue('mismatch', d, ref)
      continue
    }
    if (
      event &&
      (event.run_id !== b.config.run ||
        event.decision_id !== d.id ||
        event.occurred_at < d.at ||
        event.occurred_at > now)
    ) {
      issue('mismatch', d, ref)
      continue
    }
    if ('day' in r && (r.day < dateKey(d.at) || r.day > dateKey(now))) {
      issue('mismatch', d, ref)
      continue
    }
    if (d.eval.action === 'no_action' || d.eval.arm === 'holdout' || d.eval.blocked || !d.eval.arm) {
      issue('unauthorized', d, ref)
      continue
    }
    const h = d.hermes
    const attempt = d.hermesAttempt
    if (
      d.write !== 'accepted' ||
      (event && event.delivery === 'sent' && event.occurred_at >= d.at + b.config.hours * hour) ||
      ('day' in r && r.day > dateKey(d.at + b.config.hours * hour)) ||
      r.action_id !== d.eval.action ||
      (event && event.route !== d.route) ||
      (attempt &&
        (attempt.node !== r.node_id ||
          attempt.flow !== r.flow_uuid ||
          ('day' in r &&
            attempt.day !== r.day &&
            (r.delivery === 'sent' || r.delivery === 'attempted')))) ||
      (h && (h.flow !== r.flow_uuid || h.node !== r.node_id)) ||
      (event && h?.message && h.message !== event.message_id) ||
      (event && event.delivery === 'sent' && attempt && attempt.day !== dateKey(event.occurred_at)) ||
      ('day' in r &&
        (r.delivery === 'sent' || r.delivery === 'attempted') &&
        d.executions?.some((e) => e.delivery === 'sent' && dateKey(e.at) !== r.day)) ||
      ('day' in r && h?.reportDay && h.reportDay !== r.day && d.delivery === r.delivery)
    ) {
      issue('unexpected', d, ref)
      continue
    }
    if ('day' in r && (r.delivery === 'attempted' || r.delivery === 'sent')) {
      d.hermesAttempt = { flow: r.flow_uuid, node: r.node_id, day: r.day }
      s.put('decision', d.player, d, b.id)
    }
    if (r.delivery === 'attempted') continue
    const prior = d.delivery
    if (prior && prior !== 'sent' && r.delivery !== 'sent' && r.delivery !== prior) {
      issue('conflict', d, ref)
      continue
    }
    if (event) {
      const msg = digest([event.flow_uuid, event.message_id])
      const owner = s.get('meta', msg, ns)
      if (owner && owner !== d.player) {
        issue('conflict', s.get('decision', owner, b.id), ref)
        issue('conflict', d, ref)
        continue
      }
      try {
        if (
          !recordExecution(d, b, {
            id: event.receipt_id,
            at: event.occurred_at,
            delivery: r.delivery,
            received: now,
          })
        ) {
          duplicate++
          continue
        }
      } catch (e) {
        if (!(e instanceof DomainError)) throw e
        issue('conflict', d, ref)
        continue
      }
      s.put('meta', msg, d.player, ns)
    }
    // A late send can supplement but never roll back a terminal observation.
    d.delivery = prior && prior !== 'sent' ? prior : r.delivery
    d.hermes = {
      ...h,
      flow: r.flow_uuid,
      node: r.node_id,
      observed: now,
      ...((prior === 'sent' || r.delivery === 'sent') && { sent: true as const }),
      ...(event && { message: event.message_id }),
      ...('day' in r && { reportDay: r.day }),
    }
    s.put('decision', d.player, d, b.id)
    accepted++
  }
  if (duplicate) s.put('clock', 'duplicates', (s.get('clock', 'duplicates', ns) ?? 0) + duplicate, ns)
  if (anomalies) {
    b.paused = true
    s.put('binding', b.id, b)
    s.log('Hermes 对账异常 ' + anomalies + ' 条，已暂停新入组', b.id)
  }
  let coverageAdvanced = false
  if (through !== undefined) {
    const previous = s.get('clock', 'coverage', ns) ?? 0
    coverageAdvanced = !!b.config.experiment?.uplift && through > previous
    s.put('clock', 'coverage', Math.max(through, previous), ns)
    for (const d of s.all('decision', b.id)) {
      if (
        d.awaitingSilenceCheck &&
        !d.executionInvalid &&
        through >=
          d.at + Math.max(b.config.hours * hour, b.config.experiment.verification.graceMinutes * 60_000)
      ) {
        delete d.awaitingSilenceCheck
        s.put('decision', d.player, d, b.id)
        silence++
      }
    }
  }
  s.put('clock', 'sync', now, ns)
  if (accepted) s.log('Hermes 执行反馈 · 新增 ' + accepted + ' 条', b.id)
  const settled = accepted || anomalies || silence || coverageAdvanced ? settle(s) : 0
  return { accepted, duplicate, anomalies, settled, paused: b.paused }
}

export function reconciliationReport(s: Store, b: Binding, rows: Decision[]) {
  const grace = b.config.experiment!.verification!.graceMinutes * 60_000
  const now = s.now(),
    ns = scope(b)
  const list: Issue[] = s.all('meta', issues(b)).map((v) => JSON.parse(v))
  const r = {
    expected: 0,
    confirmed: 0,
    sent: 0,
    delivered: 0,
    failed: 0,
    blocked: 0,
    pending: 0,
    missing: 0,
    unconfirmed: 0,
    noAction: 0,
    writeFailed: 0,
    duplicate: s.get('clock', 'duplicates', ns) ?? 0,
    conflicts: list.filter((v) => ['conflict', 'mismatch', 'unmatched'].includes(v.code)).length,
    unauthorized: list.filter((v) => v.code === 'unauthorized').length,
    unexpected: list.filter((v) => v.code === 'unexpected').length,
    passed: false,
    paused: b.paused,
    lastSync: s.get('clock', 'sync', ns),
    error: s.get('meta', 'error', ns) || undefined,
    issues: list,
    coveredThrough: s.get('clock', 'coverage', ns),
    requiredThrough: undefined as number | undefined,
  }
  let required = 0
  for (const d of rows) {
    if (!d.eval.arm) continue
    required = Math.max(required, d.at + Math.max(grace, b.config.hours * hour))
    const contact = d.eval.action !== 'no_action' && !d.eval.blocked
    if (!contact) r.noAction++
    if (d.write !== 'accepted') {
      r.writeFailed++
      list.push({ decisionId: d.id, code: 'write_failed', at: d.at })
      continue
    }
    if (!contact) continue
    r.expected++
    if (d.hermesAttempt && !d.hermes) r.unconfirmed++
    if (
      d.hermes &&
      (d.delivery === 'sent' ||
        d.delivery === 'delivered' ||
        d.delivery === 'failed' ||
        d.delivery === 'blocked')
    ) {
      r[d.delivery]++
      r.confirmed++
    } else if (now < d.at + grace) r.pending++
    else {
      r.missing++
      list.push({ decisionId: d.id, code: 'missing', at: d.at + grace })
    }
  }
  r.requiredThrough = required || undefined
  r.passed =
    required > 0 &&
    !b.paused &&
    !list.length &&
    !r.pending &&
    !r.error &&
    (r.coveredThrough ?? 0) >= required
  return r
}

export function recordHermesError(s: Store, b: Binding, error: string) {
  s.put('meta', 'error', error, scope(b))
}
