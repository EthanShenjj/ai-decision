import { plan44, touches44, cancelFailed44 } from './sequence44'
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
// A provider export may span many POSTs. Its final page attests the
// cumulative count of distinct receipt IDs (not users or message IDs).
const manifest = z.strictObject({
  run_id: key,
  flow_uuid: player,
  node_ids: z.array(player).min(1).max(5000),
  complete_from: timestamp,
  receipt_count: z.number().int().nonnegative(),
  final_page: z.literal(true),
})
type Manifest = z.infer<typeof manifest>
type Coverage = {
  from: number
  through: number
  sourceCount: number
  receiptCount: number
  nodes: number
  checksum: string
}
const batch = z
  .strictObject({
    receipts: z.array(receipt).max(5000),
    // Only the complete channel stream (including unplanned sends) can certify silence.
    complete_through: timestamp.optional(),
    manifest: manifest.optional(),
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

export function feedbackConfigured() {
  const { FEEDBACK_TOKEN: token, ADMIN_TOKEN, HERMES_TOKEN } = process.env
  return !!token?.trim() && token !== ADMIN_TOKEN && token !== HERMES_TOKEN
}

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

// Discovery alone cannot authorize a route. Require the same approved map,
// binding and node fingerprint on the last worker check and at admission.
export function verifiedFlow41(s: Store, b: Binding, current?: string) {
  const raw = s.get('meta', b.id, 'flow-check41')
  if (!raw) return false
  const scan = JSON.parse(raw)
  if (
    scan.matched !== 1 ||
    !scan.fingerprint ||
    scan.fingerprint !== s.get('meta', b.id, 'flow-seal41') ||
    (current != null && current !== scan.fingerprint) ||
    scan.checked > s.now() ||
    s.now() - scan.checked >= 21 * 60000
  )
    return false
  try {
    const map = flowMap(s, b, false)
    return scan.mapping === digest([map.flowUuid, map.nodes])
  } catch (err) {
    if (!(err instanceof DomainError)) throw err
    return false
  }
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
  const strict = b.config.experiment?.confirmation && s.env === 'test'
  if (strict && body.complete_through !== undefined) check(body.manifest, 'HERMES_MANIFEST_REQUIRED')
  if (body.manifest) {
    check(strict && body.complete_through !== undefined, 'HERMES_MANIFEST_UNEXPECTED')
    const m = body.manifest
    const map = flowMap(s, b)
    check(
      m.run_id === b.config.run &&
        m.flow_uuid === map.flowUuid &&
        m.complete_from <= b.start &&
        b.start <= body.complete_through &&
        m.node_ids.length === Object.keys(map.nodes).length &&
        new Set(m.node_ids).size === m.node_ids.length &&
        m.node_ids.every((id) => Object.hasOwn(map.nodes, id)),
      'HERMES_MANIFEST_INVALID',
    )
  }
  return applyReceipts(s, b, body.receipts, body.complete_through, body.manifest)
}

// Callers hold a transaction. A node report only supplies an observation
// day. Never synthesize a provider message ID or an execution timestamp.
export function reconcile(s: Store, b: Binding, rows: NodeObservation[], through?: number) {
  return applyReceipts(s, b, rows, b.config.experiment?.confirmation ? undefined : through)
}

function applyReceipts(
  s: Store,
  b: Binding,
  rows: (Event | NodeObservation)[],
  through?: number,
  proof?: Manifest,
) {
  check(b.config.experiment?.verification, 'HERMES_VERIFICATION_DISABLED')
  const map = s.env === 'test' ? flowMap(s, b) : undefined
  const now = s.now(),
    ns = scope(b)
  const messageLevel = !!b.config.experiment.confirmation
  const previous = s.get('clock', 'coverage', ns) ?? 0
  let late = false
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
      const owner = d.parent44 ? s.get('decision', d.player, b.id)! : d
      owner.executionInvalid = true
      s.put('decision', d.player, owner, b.id)
    }
    anomalies++
  }
  for (const r of rows) {
    const event = 'occurred_at' in r ? r : undefined
    const root = s.get('decision', r.player_key, b.id)
    const d =
      root?.steps44?.find((t) =>
        event
          ? t.id === event.decision_id
          : 'day' in r &&
            !!t.dispatch43?.at &&
            dateKey(t.dispatch43.at) === r.day &&
            t.eval.action === r.action_id,
      ) ?? root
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
    if (messageLevel && event && s.env === 'test') {
      // The immutable digest above identifies the original receipt. Keep
      // event time alongside it to recheck a seal after delayed backfills.
      s.put('meta', ref, JSON.stringify({ at: event.occurred_at, hash }), ns + ':stream')
      if (event.occurred_at <= previous) late = true
    }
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
        event.occurred_at < (d.dispatch43?.at ?? d.at) ||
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
      s.put('decision', d.player, root!, b.id)
    }
    // Daily unique-account reports may reveal an unauthorized send, but
    // cannot attest delivery, determine billing, or clear a missing message.
    if (messageLevel && 'day' in r) {
      if (r.delivery === 'sent') s.put('meta', d.id, r.day, ns + ':daily-sent')
      continue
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
      const stepOwner = s.get('meta', msg, ns + ':step')
      if (owner && (owner !== d.player || (stepOwner && stepOwner !== d.id))) {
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
      s.put('meta', msg, d.id, ns + ':step')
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
    if (event) {
      cancelFailed44(root!, d)
      plan44(s, b, root!, d)
    }
    s.put('decision', d.player, root!, b.id)
    accepted++
  }
  if (duplicate) s.put('clock', 'duplicates', (s.get('clock', 'duplicates', ns) ?? 0) + duplicate, ns)
  if (anomalies) {
    b.paused = true
    // A sync may have waited on Hermes while a release advanced or stopped.
    const live = s.get('binding', b.id)
    s.put('binding', b.id, live?.rollout ? { ...live, paused: true } : b)
    s.log('Hermes 对账异常 ' + anomalies + ' 条，已暂停新入组', b.id)
  }
  let coverageAdvanced = false
  let coverageError = ''
  if (proof && through !== undefined) {
    // Keep the highest claimed cutoff even after a count mismatch revoked
    // coverage. Retrying yesterday's valid export must not clear today's gap.
    const high = s.get('clock', 'claimed', ns) ?? previous
    if (through < high) through = undefined
    else s.put('clock', 'claimed', through, ns)
  }
  if (proof && through !== undefined && through >= previous) {
    const end = through
    const events = s
      .all('meta', ns + ':stream')
      .map((v): { at: number; hash: string } => JSON.parse(v))
      .filter((row) => row.at >= proof.complete_from && row.at <= end)
    const sealed: Coverage = {
      from: proof.complete_from,
      through,
      receiptCount: events.length,
      sourceCount: proof.receipt_count,
      nodes: proof.node_ids.length,
      checksum: digest([
        { ...proof, node_ids: [...proof.node_ids].sort() },
        through,
        events.map((r) => r.hash).sort(),
      ]),
    }
    s.put('meta', sealed.checksum, JSON.stringify(sealed), ns + ':manifests')
    s.put('meta', 'manifest', JSON.stringify(sealed), ns)
    if (sealed.receiptCount !== sealed.sourceCount) coverageError = 'HERMES_COUNT_MISMATCH'
    else late = false
  }
  if (messageLevel && s.env === 'test') {
    if (late && !coverageError) coverageError = 'HERMES_RESEAL_REQUIRED'
    if (coverageError || (proof && through !== undefined && through >= previous))
      s.put('meta', 'coverage-error', coverageError, ns)
    if (coverageError) {
      // Commit the underlying evidence even on a bad seal. A rejected
      // manifest must not hide a holdout violation or leave a stale win.
      s.put('clock', 'coverage', 0, ns)
      s.log('Hermes 全量回执待复核 · ' + coverageError, b.id)
      through = undefined
    }
  }
  if (through !== undefined) {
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
  const poll = messageLevel && !proof && through === undefined && !rows.some((r) => 'occurred_at' in r)
  s.put('clock', poll ? 'poll' : 'sync', now, ns)
  if (accepted) s.log('Hermes 执行反馈 · 新增 ' + accepted + ' 条', b.id)
  const settled = accepted || anomalies || silence || coverageAdvanced || coverageError ? settle(s) : 0
  return {
    accepted,
    duplicate,
    anomalies,
    settled,
    paused: b.paused,
    ...(coverageError && { coverageError }),
  }
}

export function reconciliationReport(s: Store, b: Binding, rows: Decision[]) {
  const grace = b.config.experiment!.verification!.graceMinutes * 60_000
  const now = s.now(),
    ns = scope(b)
  const list: Issue[] = s.all('meta', issues(b)).map((v) => JSON.parse(v))
  const messageLevel = !!b.config.experiment?.confirmation
  const seal = s.get('meta', 'manifest', ns)
  const r = {
    messageLevel,
    manifest: seal ? (JSON.parse(seal) as Coverage) : undefined,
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
    lastPoll: s.get('clock', 'poll', ns),
    error: s.get('meta', 'coverage-error', ns) || s.get('meta', 'error', ns) || undefined,
    issues: list,
    coveredThrough: s.get('clock', 'coverage', ns),
    requiredThrough: undefined as number | undefined,
  }
  let required = 0
  for (const d of rows.flatMap(touches44)) {
    if (!d.eval.arm) continue
    required = Math.max(required, d.at + Math.max(grace, b.config.hours * hour))
    const contact = d.eval.action !== 'no_action' && !d.eval.blocked
    if (!contact) r.noAction++
    if (d.dispatch43?.exit && d.write === 'withheld') {
      if (d.dispatch43.exit === 'missed')
        list.push({ decisionId: d.id, code: 'missing', at: d.dispatch43.expires })
      continue
    }
    if (d.dispatch43 && !d.attempts && d.write === 'pending' && now < d.dispatch43.expires) {
      r.pending++
      continue
    }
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
      (!messageLevel || !!d.hermes.message) &&
      (d.delivery === 'sent' ||
        d.delivery === 'delivered' ||
        d.delivery === 'failed' ||
        d.delivery === 'blocked')
    ) {
      r[d.delivery]++
      r.confirmed++
      if (
        messageLevel &&
        (r.coveredThrough ?? 0) >= d.at + b.config.hours * hour &&
        (d.delivery === 'failed' || d.delivery === 'blocked') &&
        !d.hermes.sent &&
        s.get('meta', d.id, ns + ':daily-sent')
      ) {
        r.conflicts++
        list.push({ decisionId: d.id, code: 'mismatch', at: d.at })
      }
    } else if (now < (d.dispatch43?.at ?? d.at) + grace) r.pending++
    else {
      r.missing++
      list.push({ decisionId: d.id, code: 'missing', at: (d.dispatch43?.at ?? d.at) + grace })
    }
  }
  r.requiredThrough = required || undefined
  r.passed =
    required > 0 &&
    !b.paused &&
    !list.length &&
    !r.pending &&
    !r.error &&
    (!messageLevel ||
      s.env === 'simulation' ||
      (!!r.manifest &&
        r.manifest.receiptCount === r.manifest.sourceCount &&
        r.manifest.through >= required)) &&
    (r.coveredThrough ?? 0) >= required
  return r
}

export function recordHermesError(s: Store, b: Binding, error: string) {
  s.put('meta', 'error', error, scope(b))
}
