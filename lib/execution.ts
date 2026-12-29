import { z } from 'zod'
import {
  attributionEnd,
  attributionStart,
  check,
  key,
  player,
  timestamp,
  type Binding,
  type Decision,
  type Execution,
} from './domain'
import { settle } from './feedback'
import { digest, type Store } from './store'

const fields = z.object({
  player_key: player,
  decision_id: player.optional(),
  action_id: key.optional(),
  run_id: key.optional(),
  route: z.string().optional(),
  receipt_id: player.optional(),
  occurred_at: timestamp.optional(),
  delivery: z.enum(['sent', 'delivered', 'failed', 'blocked']).optional(),
})
const batch = z
  .array(
    fields
      .extend({
        receipt_id: player,
        occurred_at: timestamp,
        delivery: fields.shape.delivery.unwrap(),
      })
      .strict(),
  )
  .min(1)
  .max(5000)

// State is derived from event time, never from arrival order. A late send
// can fill in a missing timestamp but cannot undo a terminal outcome.
export function recordExecution(d: Decision, b: Binding, e: Execution) {
  const log = d.executions ?? []
  // V1.3.0 stored the last status alone. Never undo a prior terminal failure.
  if (!log.length && (d.delivery === 'failed' || d.delivery === 'blocked')) {
    check(d.delivery === e.delivery, 'EXECUTION_CONFLICT', 'delivery', 409)
    return false
  }
  const same = log.find((v) => v.delivery === e.delivery)
  if (same) {
    check(same.at === e.at, 'EXECUTION_CONFLICT', 'occurred_at', 409)
    return false
  }
  const terminal = log.find((v) => v.delivery !== 'sent')
  const sent = log.find((v) => v.delivery === 'sent')
  if (e.delivery === 'sent') {
    check(!terminal || e.at <= terminal.at, 'EXECUTION_ORDER')
  } else {
    check(!terminal, 'EXECUTION_CONFLICT', 'delivery', 409)
    check(!sent || sent.at <= e.at, 'EXECUTION_ORDER')
  }
  d.executions = [...log, e]
  d.delivery = terminal?.delivery ?? e.delivery
  const start = attributionStart(d)
  if (start !== undefined) d.end = attributionEnd(b.config, d.eval.action, start)
  return true
}

// Callers hold the workspace transaction. Reject a conflicting batch atomically
// and replay settlement once, including any overlapping decisions in other runs.
export function importExecutions(s: Store, b: Binding, input: unknown, single = false) {
  const rows = single ? [fields.parse(input)] : batch.parse(input)
  check(!b.config.experiment?.verification || rows.every((r) => !r.delivery), 'HERMES_RECEIPT_REQUIRED')
  const now = s.now(),
    scope = 'execution:' + b.id
  let changed = 0,
    duplicate = 0,
    subject = ''
  for (const r of rows) {
    const d = s.get('decision', r.player_key, b.id)
    check(d && d.write === 'accepted', 'NOT_ACCEPTED')
    check(r.decision_id === undefined || r.decision_id === d.id, 'DECISION_MISMATCH')
    check(r.run_id === undefined || r.run_id === b.config.run, 'RUN_MISMATCH')
    check(r.action_id === undefined || r.action_id === d.eval.action, 'ACTION_MISMATCH')
    check(r.route === undefined || r.route === d.route, 'ROUTE_MISMATCH')
    subject = d.player
    if (r.receipt_id) {
      check(r.delivery && r.occurred_at !== undefined, 'EXECUTION_TIME_REQUIRED')
      const hash = digest([d.id, r.delivery, r.occurred_at, r.route])
      const old = s.get('meta', r.receipt_id, scope)
      if (old) {
        check(old === hash, 'EXECUTION_ID_CONFLICT', 'receipt_id', 409)
        duplicate++
        continue
      }
      s.put('meta', r.receipt_id, hash, scope)
    }
    if (r.route && single) d.visible ??= now
    if (r.delivery) {
      check(d.eval.action !== 'no_action' && !d.eval.blocked, 'EXECUTION_NO_ACTION')
      // Legacy observations can omit time only for a decision-based path.
      check(
        (d.attributionFrom ?? 'decision') === 'decision' || r.occurred_at !== undefined,
        'EXECUTION_TIME_REQUIRED',
      )
      const at = r.occurred_at ?? d.executions?.find((v) => v.delivery === r.delivery)?.at ?? now
      check(at >= d.at && at <= now, 'EXECUTION_TIME_INVALID', 'occurred_at')
      if (recordExecution(d, b, { id: r.receipt_id, delivery: r.delivery, at, received: now })) changed++
      else duplicate++
    } else check(r.route !== undefined && r.occurred_at === undefined, 'EXECUTION_REQUIRED')
    s.put('decision', d.player, d, b.id)
  }
  const settled = changed ? settle(s) : 0
  if (changed) s.log('执行回执 · 新增 ' + changed + ' 条，结算 ' + settled + ' 条', b.id)
  else if (single && !duplicate) s.log('核对回执 ' + s.get('decision', subject, b.id)!.id, b.id)
  return single ? s.get('decision', subject, b.id)! : { accepted: changed, duplicate, settled }
}
