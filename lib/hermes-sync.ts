import { check, dateKey, day, DomainError, hour, type Binding } from './domain'
import { hermesReader, type HermesResult } from './hermes-reader'
import {
  flowMap,
  reconcile,
  reconciliationReport,
  recordHermesError,
  type NodeObservation,
} from './hermes-reconciliation'
import type { Store } from './store'
import type { Command } from './ta'

// Scan every sending node, not just the route selected for each user.
// Restrict reads to days overlapping the enrolled users' observation windows.
export async function syncHermes(s: Store, b: Binding, call: Command, read = hermesReader(call)) {
  const v = b.config.experiment?.verification
  check(s.env === 'test' && v, 'HERMES_VERIFICATION_DISABLED')
  const now = s.now()
  const assignments = s.all('decision', b.id).filter((d) => d.eval.arm)
  if (!assignments.length) return
  try {
    const map = s.tx(() => flowMap(s, b))
    const days = new Set<string>()
    let last = 0
    for (const d of assignments) {
      const until = Math.min(now, d.at + Math.max(v.graceMinutes * 60_000, b.config.hours * hour))
      last = Math.max(last, until)
      for (let t = d.at; t < until; t += day) days.add(dateKey(t))
      days.add(dateKey(until))
    }
    const rows: NodeObservation[] = []
    const closed: string[] = []
    const ns = 'hermes-days:' + b.id
    for (const date of [...days].sort()) {
      if (s.get('clock', date, ns)) continue
      for (const [nodeId, action] of Object.entries(map.nodes)) {
        const report: HermesResult = await read({ flowUuid: map.flowUuid, nodeId, date })
        check(
          report.emailNodes &&
            report.emailNodes.length === Object.keys(map.nodes).length &&
            new Set(report.emailNodes).size === report.emailNodes.length &&
            report.emailNodes.every((id) => Object.hasOwn(map.nodes, id)),
          'HERMES_NODE_COVERAGE',
        )
        const add = (delivery: NodeObservation['delivery'], accounts?: string[]) => {
          for (const player of accounts ?? [])
            rows.push({
              day: date,
              flow_uuid: map.flowUuid,
              node_id: nodeId,
              action_id: action,
              player_key: player,
              delivery,
            })
        }
        add('attempted', report.unconfirmed)
        add('sent', report.sent)
        add('delivered', report.delivered)
        add('failed', report.failed)
        add('blocked', report.blocked)
      }
      // Keep rechecking the preceding week for late provider updates.
      if (date < dateKey(now - 7 * day)) closed.push(date)
    }
    return s.tx(() => {
      const current = s.get('binding', b.id)
      check(current && current.config.run === b.config.run, 'HERMES_STATE_CHANGED')
      const result = reconcile(s, current, rows, Math.min(last, now - hour / 4))
      for (const date of closed) s.put('clock', date, now, ns)
      recordHermesError(s, b, '')
      if (current.config.experiment?.confirmation) {
        // A successful daily poll is not an acknowledgement of individual
        // messages. Surface discrepancies even when every CLI page succeeded.
        const r = reconciliationReport(s, current, s.all('decision', current.id))
        if (r.error) return { error: r.error }
        if (r.missing) return { error: 'HERMES_OVERDUE' }
        if (r.issues.length) return { error: 'HERMES_RECONCILIATION_FAILED' }
      }
      return result
    })
  } catch (e) {
    const error = e instanceof DomainError ? e.code : 'HERMES_SYNC_FAILED'
    recordHermesError(s, b, error)
    return { error }
  }
}
