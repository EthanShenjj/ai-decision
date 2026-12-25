import { reserveContact } from './quota'
import {
  check,
  DomainError,
  hour,
  type AudienceGroup,
  type AudienceSync,
  type Binding,
  type Batch,
  type Decision,
} from './domain'
import { binding, bindBatch } from './service'
import { digest, Store, uid } from './store'
import { TaClusters, taTarget } from './ta'
import { modeNames, routeValue } from './paths'

export function plan(b: Binding, batch: Batch, owner: string) {
  const p = b.config
  check(p.audienceSync && batch.binding === b.id && batch.rows.length > 0, 'TA_INVALID_BATCH')
  const seen = new Set<string>()
  const members: { email: string[]; webhook: string[] } = { email: [], webhook: [] }
  for (const row of batch.rows) {
    check(
      row.eval &&
        !row.error &&
        row.player &&
        !row.player.startsWith('__empty_') &&
        !seen.has(row.player),
      'TA_INVALID_BATCH',
    )
    seen.add(row.player)
    const action = row.eval.action
    if (action === 'no_action') continue
    check(action === 'webhook' || action === 'email', 'TA_INVALID_ACTION')
    members[action].push(row.player)
  }
  const groups: AudienceGroup[] = (['webhook', 'email'] as const).map((action) => ({
    action,
    name: 'ai' + owner + action,
    display:
      'AI决策 · ' +
      modeNames[p.algorithm] +
      ' · ' +
      (action === 'webhook' ? 'Webhook' : 'Email') +
      ' · ' +
      owner.slice(0, 6),
    count: members[action].length,
    verified: false,
  }))
  return { members, groups, skipped: seen.size - members.email.length - members.webhook.length }
}
const lease = 15 * 60 * 1000
// One immutable decision snapshot per published run. Retries reuse its exact assignments.
export async function syncBatch(
  s: Store,
  bindingId: string,
  batchId: string,
  adapter?: TaClusters,
): Promise<AudienceSync> {
  const configured = taTarget()
  const remote = s.env === 'test' ? (adapter ?? (configured && new TaClusters(configured))) : undefined
  check(s.env === 'simulation' || remote, 'TA_NOT_CONFIGURED')
  const target = remote
    ? [remote.target.host, remote.target.project, remote.target.entity].join('/')
    : 'simulation'
  const { job, owner, members, batch, done, history } = s.tx(() => {
    const b = binding(s, bindingId),
      p = b.config
    check(p.audienceSync, 'TA_NOT_ENABLED')
    const batch = s.get('batch', batchId, b.id)
    check(batch, 'BATCH_NOT_FOUND')
    if (remote)
      check(
        batch.rows.every((r) => remote.target.accounts.has(r.player)),
        'TA_ACCOUNT_DENIED',
      )
    const expires = Math.min(b.end, ...batch.rows.map((r) => r.expires))
    check(expires > s.now(), 'PRECOMPUTE_EXPIRED')
    const versions = s
      .all('binding')
      .filter(
        (old) =>
          old.config.id === p.id && old.config.audienceSync && old.config.algorithm === p.algorithm,
      )
    // A partially completed run may have changed just one group. Accept only local stamps
    // since the last fully verified pair, never an unrelated writer with the same prefix.
    const attempts = versions.flatMap((v) => (v.sync ? [v.sync] : []))
    const history = attempts.slice(
      Math.max(
        0,
        attempts.findLastIndex((j) => j.status === 'ready'),
      ),
    )
    check(
      history.every((j) => j.target === target),
      'TA_TARGET_CHANGED',
    )
    const owner = digest([versions[0].id, p.id, p.algorithm]).slice(0, 14)
    const { members, groups, skipped } = plan(b, batch, owner)
    bindBatch(s, b, batch.id, b.version)
    if (b.sync?.status === 'ready') return { job: b.sync, owner, members, batch, history, done: true }
    for (const r of batch.rows) reserveContact(s, b, r.player, r.eval!)
    const lock = s.get('clock', owner, 'sync')
    check(!lock || lock <= Date.now(), 'TA_BUSY')
    s.put('clock', owner, Date.now() + lease, 'sync')
    s.put('meta', owner, b.id, 'sync-owner')
    const job: AudienceSync = {
      batch: batch.id,
      groups,
      target,
      skipped,
      expires,
      at: s.now(),
      status: 'syncing',
      attempt: (b.sync?.attempt ?? 0) + 1,
    }
    b.sync = job
    s.put('binding', b.id, b)
    s.log('开始同步 TA 分群 · ' + batch.id, b.id)
    return { job, owner, members, batch, history, done: false }
  })
  if (done) return job
  function guard() {
    const current = binding(s, bindingId)
    check(!current.paused && current.end > s.now() && job.expires > s.now(), 'RUN_STOPPED')
    check(
      current.sync?.attempt === job.attempt &&
        current.sync.status === 'syncing' &&
        (s.get('clock', owner, 'sync') ?? 0) > Date.now(),
      'TA_BUSY',
    )
    return current
  }
  try {
    if (remote) await remote.preflight()
    for (const group of job.groups) {
      guard()
      if (remote)
        group.remoteId = await remote.replace(
          group,
          members[group.action],
          owner,
          batch.id,
          guard,
          history,
        )
      group.verified = true
      s.tx(() => {
        const b = guard()
        b.sync = job
        s.put('binding', b.id, b)
      })
    }
    return s.tx(() => {
      const b = guard(),
        at = s.now()
      // Start observation only after the complete pair is verified. No delivery is inferred.
      for (const r of batch.rows) {
        const end = at + b.config.hours * hour
        const d: Decision = {
          id: uid('D'),
          binding: b.id,
          player: r.player,
          at,
          end,
          eval: r.eval!,
          prediction: r.id,
          write: 'accepted',
          accepted: at,
          attempts: job.attempt,
          route: routeValue(b.config, r.eval!.action),
          gaps: [[at, end]],
          rewards: [],
        }
        s.put('decision', d.player, d, b.id)
      }
      job.status = 'ready'
      job.at = at
      b.sync = job
      s.put('binding', b.id, b)
      s.put('clock', owner, 0, 'sync')
      s.log(
        (remote ? 'TA 分群已核对' : '本地分群模拟完成') +
          ' · ' +
          job.groups.map((g) => g.action + ' ' + g.count).join(' / ') +
          ' · 跳过 ' +
          job.skipped,
        b.id,
      )
      return job
    })
  } catch (err) {
    return s.tx(() => {
      const b = binding(s, bindingId)
      check(b.sync?.attempt === job.attempt && b.sync.status === 'syncing', 'TA_BUSY')
      job.error = err instanceof DomainError ? err.code : 'TA_RESPONSE_INVALID'
      job.status = 'failed'
      b.sync = job
      s.put('binding', b.id, b)
      if (s.get('meta', owner, 'sync-owner') === b.id) s.put('clock', owner, 0, 'sync')
      s.log('分群同步未完成 · ' + job.error, b.id)
      return job
    })
  }
}
