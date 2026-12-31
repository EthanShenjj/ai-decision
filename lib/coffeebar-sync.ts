import { check, DomainError, type Binding } from './domain'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { cli, type Command } from './ta'
import { profileAccounts, profileReceiverReady } from './ta-profile'
import { cachedTaFeatures, refreshTaFeatures } from './ta-features'
import { syncExperimentLogins } from './login-feedback'
import { syncHermes } from './hermes-sync'
import { feedbackConfigured, flowStatus } from './hermes-reconciliation'
import { paymentReader, syncExperimentRevenue } from './experiment-revenue'
import { loginReader } from './login-query'
import { uid, type Store } from './store'
import { feedbackHealth, trackFeedback } from './feedback-monitor'

const scope = 'cb1772_v31'
function firstAssignment(s: Store, b: Binding) {
  return s.db
    .prepare(
      "SELECT json_extract(data, '$.at') AS at FROM decision WHERE scope=? AND json_extract(data,'$.eval.arm') IS NOT NULL ORDER BY rowid LIMIT 1",
    )
    .get(b.id)
}
export function feedbackTasks(s: Store, b: Binding) {
  const first = firstAssignment(s, b)
  const tasks = [
    feedbackHealth(s, 'logins', b.start),
    feedbackHealth(s, 'payments', b.start),
    feedbackHealth(s, 'hermes', first ? Number(first.at) : undefined, 'hermes:' + b.id),
  ]
  return b.end > s.now() && !b.paused ? [...tasks, feedbackHealth(s, 'profiles', b.start)] : tasks
}

export function projectStatus(s: Store, b: Binding) {
  if (s.env !== 'test' || !isCoffeebarExperiment(b.config)) return
  const accounts = profileAccounts()
  const now = s.now()
  const available = [...accounts].flatMap((id) => cachedTaFeatures(s, id, accounts, now) ?? [])
  return {
    allowed: accounts.size,
    fresh: available.length,
    active: available.filter((r) => (r.values.login_count_30d ?? 0) > 0).length,
    oldest: available.length ? Math.min(...available.map((r) => r.asOf)) : undefined,
    loginChecked: s.get('clock', 'lastLogin', scope),
    failure: s.get('meta', 'error', scope) || undefined,
    configured: process.env.TA_PROFILE_RUN === b.config.run && accounts.size > 0,
    receiver: profileReceiverReady(b.config) && accounts.size > 0,
    ...(b.config.experiment?.verification && { execution: flowStatus(s, b) }),
    ...(b.config.experiment?.confirmation && {
      tasks: feedbackTasks(s, b),
      feedbackConfigured: feedbackConfigured(),
    }),
  }
}

// Keep the reads independent. A bad profile must not block a valid
// outcome, and a failed outcome query must never masquerade as a zero.
export async function syncCoffeebar(
  s: Store,
  call: Command = (args) => cli(args, 145_000),
  recheckBinding?: string,
) {
  check(s.env === 'test', 'LOGIN_TEST_ONLY')
  const bindings = s.all('binding').filter((b) => isCoffeebarExperiment(b.config))
  if (!bindings.length) return
  const now = s.now()
  const ticket = uid('sync')
  s.tx(() => {
    const lock = s.get('clock', 'sync', scope)
    check(!lock || now - lock > 15 * 60_000, 'TA_BUSY')
    s.put('clock', 'sync', now, scope)
    s.put('meta', 'ticket', ticket, scope)
  })
  try {
    let fresh = 0
    let error = ''
    const receipts = []
    for (const b of bindings) {
      if (!b.config.experiment?.verification || !firstAssignment(s, b)) continue
      const result = await trackFeedback(s, 'hermes:' + b.id, 'HERMES_SYNC_FAILED', async () => {
        const r = await syncHermes(s, b, call)
        if (r && 'error' in r) throw new DomainError(r.error)
        return r
      }).catch((e: unknown) => ({ error: e instanceof DomainError ? e.code : 'HERMES_SYNC_FAILED' }))
      if (!result) continue
      receipts.push({ binding: b.id, ...result })
      if ('error' in result) error = result.error
    }
    const hermes = receipts.length ? { hermes: receipts } : {}
    if (bindings.some((b) => b.end > now && !b.paused)) {
      try {
        fresh = await trackFeedback(s, 'profiles', 'TA_FEATURE_FAILED', async () => {
          const allow = profileAccounts()
          check(allow.size, 'TA_PROFILE_ACCOUNTS')
          return (await refreshTaFeatures(s, allow, call)).size
        })
      } catch (e) {
        error = e instanceof DomainError ? e.code : 'TA_FEATURE_FAILED'
      }
    }
    let payments
    if (bindings.some((b) => b.config.experiment?.uplift || b.config.experiment?.economics)) {
      try {
        payments = await trackFeedback(s, 'payments', 'PAYMENT_QUERY_FAILED', () =>
          syncExperimentRevenue(s, paymentReader(call), recheckBinding),
        )
      } catch (e) {
        error = e instanceof DomainError ? e.code : 'PAYMENT_QUERY_FAILED'
      }
    }
    const revenue = payments ? { payments } : {}
    try {
      const report = await trackFeedback(s, 'logins', 'LOGIN_QUERY_FAILED', () =>
        syncExperimentLogins(s, loginReader(call)),
      )
      s.put('clock', 'lastLogin', report.checked, scope)
      return { fresh, ...hermes, ...revenue, ...report, ...(error && { error }) }
    } catch (e) {
      error = e instanceof DomainError ? e.code : 'LOGIN_QUERY_FAILED'
      return { fresh, ...hermes, ...revenue, error }
    } finally {
      s.put('meta', 'error', error, scope)
    }
  } finally {
    s.tx(() => {
      if (s.get('meta', 'ticket', scope) === ticket) s.put('clock', 'sync', 0, scope)
    })
  }
}
