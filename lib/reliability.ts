import { wasSent } from './profit'
import { attributionStart, day, failedExecution, hour, isEffective, type Decision } from './domain'
export type ExecutionCounts = {
  action: string
  at: number
  confirmed: number
  failed: number
  pending: number
}

// Group by decision day, not callback day. Failures often arrive before a
// successful delivery. Don't learn from a partial stream as if all users failed.
export function reliability(
  groups: Iterable<ExecutionCounts>,
  now: number,
  weight: (at: number) => number,
) {
  const daily = new Map<string, ExecutionCounts>()
  const today = Math.floor((now + 8 * hour) / day)
  for (const g of groups) {
    const cohort = Math.floor((g.at + 8 * hour) / day)
    if (cohort >= today) continue
    const key = g.action + '|' + cohort
    const row = daily.get(key) ?? {
      action: g.action,
      at: cohort * day - 8 * hour,
      confirmed: 0,
      failed: 0,
      pending: 0,
    }
    row.confirmed += g.confirmed
    row.failed += g.failed
    row.pending += g.pending
    daily.set(key, row)
  }
  const totals = new Map<string, { success: number; loss: number; attempts: number; failed: number }>()
  for (const { action, at, confirmed, failed, pending } of daily.values()) {
    const known = confirmed + failed
    if (!known && !pending) continue
    const row = totals.get(action) ?? { success: 0, loss: 0, attempts: 0, failed: 0 }
    const w = weight(at)
    if (known >= 0.95 * (known + pending)) {
      row.success += confirmed * w
      row.loss += failed * w
    }
    row.attempts += (known + pending) * w
    row.failed += failed * w
    totals.set(action, row)
  }
  const evidence = [...totals].filter(([, c]) => c.success > 0 || c.failed > 0)
  if (!evidence.length) return
  // Incomplete cohorts cannot estimate the final success rate. Even in
  // the best case every confirmed failure is still lost. Apply this bound
  // without converting any pending receipt into a label.
  return Object.fromEntries(
    evidence.map(([id, c]) => [
      id,
      Math.min((c.success + 1) / (c.success + c.loss + 1), 1 - c.failed / (c.attempts + 1)),
    ]),
  )
}
export function* executionCounts(
  rounds: { rows: Decision[] }[],
  mode: 'attribution' | 'sent' = 'attribution',
): Generator<ExecutionCounts> {
  for (const r of rounds)
    for (const d of r.rows) {
      if (
        !d.attributionFrom ||
        d.attributionFrom === 'decision' ||
        !isEffective(d) ||
        d.eval.blocked ||
        d.eval.action === 'no_action'
      )
        continue
      const confirmed = Number(mode === 'sent' ? wasSent(d) : attributionStart(d) !== undefined)
      const failed = Number(!confirmed && failedExecution(d))
      yield { action: d.eval.action, at: d.at, confirmed, failed, pending: 1 - confirmed - failed }
    }
}
