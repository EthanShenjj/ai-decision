import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { check, DomainError, type Binding } from './domain'
import { syncCoffeebar } from './coffeebar-sync'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { syncFlow } from './commercial-flow'
import { applyBatch, runCycle } from './commercial-cycle'
import { cycleState } from './commercial-center'
import { digest, uid, type Store } from './store'
import { releaseCommand } from './rollout'
import type { Command } from './ta'

// Only consume complete atomic files in the operator-controlled directory.
// Keep the original for audit and remember the exact content of each accepted job.
export async function drainInbox(s: Store, b: Binding) {
  const directory = join(s.root, 'inbox', b.id)
  const ns = 'inbox-completed:' + b.id
  const entries = await readdir(directory, { withFileTypes: true }).catch((err) => {
    if (err.code === 'ENOENT') return []
    throw err
  })
  let pending = 0,
    accepted = 0,
    error: string | undefined
  for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!item.isFile() || !item.name.endsWith('.json')) continue
    try {
      const path = join(directory, item.name)
      check((await stat(path)).size <= 2097152, 'JOB_TOO_LARGE')
      const text = await readFile(path, 'utf8')
      const key = digest(item.name),
        hash = digest(text)
      const prior = s.get('meta', key, ns)
      if (prior) {
        check(prior === hash, 'IMMUTABLE_BATCH')
        continue
      }
      const output = s.tx(() => {
        const result = applyBatch(s, s.get('binding', b.id)!, JSON.parse(text))
        if (result !== 'blocked') s.put('meta', key, hash, ns)
        return result
      })
      check(output !== 'blocked', 'JOB_QUARANTINED')
      if (output === 'accepted') accepted++
    } catch (e) {
      pending++
      error = e instanceof DomainError ? e.code : 'INVALID_BATCH'
    }
  }
  return { pending, accepted, error }
}
export async function tick(
  s: Store,
  options: { force?: boolean; call?: Command; approval?: { binding: string; terms: unknown } } = {},
) {
  const now = s.now()
  const due = s
    .all('binding')
    .filter(
      (b) =>
        b.config.experiment?.optimization?.intelligence?.program &&
        (options.force || (cycleState(s, b)?.next ?? 0) <= now),
    )
  if (!due.length) return []
  const ticket = uid('worker')
  const acquired = s.tx(() => {
    if ((s.get('clock', 'until', 'v400-worker') ?? 0) > now) return false
    s.put('clock', 'until', now + 15 * 60000, 'v400-worker')
    s.put('meta', 'ticket', ticket, 'v400-worker')
    return true
  })
  if (!acquired) return []
  const output = []
  try {
    for (const b of due) {
      if (!options.force && (cycleState(s, b)?.next ?? 0) > s.now()) continue
      const project = s.env === 'test' && isCoffeebarExperiment(b.config)
      let flow, error: string | undefined
      if (project)
        try {
          flow = await syncFlow(s, b, options.call)
        } catch (e) {
          error = e instanceof DomainError ? e.code : 'FLOW_READ_FAILED'
        }
      const inbox = await drainInbox(s, b).catch(() => ({
        pending: 1,
        accepted: 0,
        error: 'INBOX_READ_FAILED',
      }))
      if (project)
        try {
          const sync = await syncCoffeebar(s, options.call, b.id)
          if (sync?.error) error = sync.error
        } catch (e) {
          error = e instanceof DomainError ? e.code : 'FEEDBACK_FAILED'
        }
      const cycle = s.tx(() => {
        check(s.get('meta', 'ticket', 'v400-worker') === ticket, 'LOST_WORKER_LEASE')
        return runCycle(s, b.id, inbox.pending, error ?? inbox.error)
      })
      let release: string | undefined, releaseError: string | undefined
      const approval = options.approval
      if (approval?.binding === b.id && !cycle.error && !cycle.pending) {
        try {
          const terms = approval.terms
          check((terms as { op?: string })?.op === 'approve', 'APPROVAL_REQUIRED')
          release = s.tx(() => releaseCommand(s, b.id, terms)).id
        } catch (e) {
          // An expired authorization for one experiment cannot halt monitoring on the others.
          releaseError = e instanceof DomainError ? e.code : 'INVALID_APPROVAL'
        }
      }
      output.push({ binding: b.id, run: b.config.run, flow, inbox, cycle, release, releaseError })
    }
  } finally {
    s.tx(() => {
      if (s.get('meta', 'ticket', 'v400-worker') === ticket) s.put('clock', 'until', 0, 'v400-worker')
    })
  }
  return output
}
