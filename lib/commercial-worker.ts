import { supervise44 } from './ops43'
import { seedHistory43 } from './continuous43'
import { pull42, recordHealth42 } from './feed42'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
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
// This is a request for authoritative records, never a delivery retry.
// Atomically replace it even when the last outstanding issue has cleared.
async function publishRecovery(s: Store, b: Binding) {
  const dir = join(s.root, 'outbox', b.id)
  const payload = s.get('meta', b.id, 'backfill41')!
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, uid('.recovery-'))
  await writeFile(temp, payload, { mode: 0o600, flag: 'wx' })
  await rename(temp, join(dir, 'recovery.json'))
}

export async function tick(
  s: Store,
  options: {
    force?: boolean
    only41?: boolean
    only42?: boolean
    only43?: boolean
    only44?: boolean
    call?: Command
    approval?: { binding: string; terms: unknown }
  } = {},
) {
  if (options.only44) options = { ...options, only43: true, only42: true, only41: true }
  const now = s.now()
  const due: Binding[] = []
  const stamps = new Map<string, number>()
  // An atomic inbox rename or committed feedback wakes the worker early.
  // Capture the directory stamp before scanning so a racing file isn't lost.
  for (const b of s.all('binding')) {
    const program = b.config.experiment?.optimization?.intelligence?.program
    if (
      (options.only44 || s.env === 'test') &&
      !!options.only44 !== !!program?.autopilot?.journey?.sequence
    )
      continue
    if (options.only43 && !program?.autopilot?.journey) continue
    if (program?.autopilot?.journey && s.env === 'test' && !options.only43) continue
    if (program?.autopilot && s.env === 'test' && !options.only42 && !options.only43) continue
    if (!program || (options.only42 && !program.autopilot) || (options.only41 && !program.adaptive))
      continue
    let wake = false
    if (program.adaptive) {
      const stamp = await stat(join(s.root, 'inbox', b.id))
        .then((v) => v.mtimeMs)
        .catch((e) => (e.code === 'ENOENT' ? 0 : -1))
      stamps.set(b.id, stamp)
      wake = !!s.get('clock', b.id, 'wake41') || stamp !== (s.get('clock', b.id, 'inbox-stamp41') ?? 0)
    }
    if (options.force || wake || (cycleState(s, b)?.next ?? 0) <= now) due.push(b)
  }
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
      const smart = !!b.config.experiment?.optimization?.intelligence?.program?.adaptive
      if (!smart && !options.force && (cycleState(s, b)?.next ?? 0) > s.now()) continue
      const auto = !!b.config.experiment?.optimization?.intelligence?.program?.autopilot
      const prev = cycleState(s, b)
      const dueRemote =
        options.force ||
        !smart ||
        !prev ||
        !!prev.error ||
        prev.next <= s.now() ||
        s.now() - (s.get('clock', b.id, 'polled41') ?? 0) >= 5 * 60000
      const project = s.env === 'test' && isCoffeebarExperiment(b.config)
      let flow, error: string | undefined
      if (project && dueRemote)
        try {
          flow = await syncFlow(s, b, options.call)
        } catch (e) {
          error = e instanceof DomainError ? e.code : 'FLOW_READ_FAILED'
        }
      const feed = options.only44
        ? process.env.V440_FEED_URL
        : options.only43
          ? process.env.V430_FEED_URL
          : process.env.V420_FEED_URL
      const token = options.only44
        ? process.env.V440_FEED_TOKEN
        : options.only43
          ? process.env.V430_FEED_TOKEN
          : process.env.V420_FEED_TOKEN
      if (auto && s.env === 'test' && feed && dueRemote) {
        try {
          await pull42(s, b, feed, token ?? '')
        } catch (e) {
          error = e instanceof DomainError ? e.code : 'V420_FEED_FAILED'
        }
      }
      const inbox = await drainInbox(s, b).catch(() => ({
        pending: 1,
        accepted: 0,
        error: 'INBOX_READ_FAILED',
      }))
      if (project && dueRemote)
        try {
          const sync = await syncCoffeebar(s, options.call, b.id)
          if (sync?.error) error = sync.error
        } catch (e) {
          error = e instanceof DomainError ? e.code : 'FEEDBACK_FAILED'
        }
      let cycle = s.tx(() => {
        if (options.only43 && !error && !inbox.error && !inbox.pending) seedHistory43(s, b)
        check(s.get('meta', 'ticket', 'v400-worker') === ticket, 'LOST_WORKER_LEASE')
        const state = runCycle(s, b.id, inbox.pending, error ?? inbox.error)
        if (smart) {
          if (dueRemote && !error) s.put('clock', b.id, s.now(), 'polled41')
          s.put('clock', b.id, 0, 'wake41')
          s.put('clock', b.id, stamps.get(b.id) ?? 0, 'inbox-stamp41')
          if (!dueRemote && prev && !state.error && !state.pending) {
            state.next = Math.min(prev.next, state.next)
            s.put('meta', b.id, JSON.stringify(state), 'commercial-cycles')
          }
        }
        return state
      })
      if (smart) {
        try {
          await publishRecovery(s, b)
        } catch {
          cycle = s.tx(() =>
            runCycle(s, b.id, inbox.pending, error ?? inbox.error ?? 'OUTBOX_WRITE_FAILED'),
          )
        }
      }
      if (auto) s.tx(() => recordHealth42(s, b, cycle))
      let release: string | undefined, releaseError: string | undefined
      const approval = options.approval
      if (
        approval?.binding === b.id &&
        !cycle.error &&
        !cycle.pending &&
        (!auto || ((options.only42 || options.only43) && !cycle.recovery))
      ) {
        try {
          const terms = approval.terms
          check((terms as { op?: string })?.op === 'approve', 'APPROVAL_REQUIRED')
          release = s.tx(() => releaseCommand(s, b.id, terms)).id
        } catch (e) {
          // An expired authorization for one experiment cannot halt monitoring on the others.
          releaseError = e instanceof DomainError ? e.code : 'INVALID_APPROVAL'
        }
      }
      const automation =
        project && options.only44
          ? await supervise44(s, s.get('binding', b.id)!, cycle, options.call)
          : undefined
      output.push({
        binding: b.id,
        run: b.config.run,
        flow,
        inbox,
        cycle,
        release,
        releaseError,
        automation,
      })
    }
  } finally {
    s.tx(() => {
      if (s.get('meta', 'ticket', 'v400-worker') === ticket) s.put('clock', 'until', 0, 'v400-worker')
    })
  }
  return output
}
