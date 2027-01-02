import { format, player, type Decision, type Policy } from './domain'
import { routeValue } from './paths'
import policy from '../examples/coffeebar-0682.json'

export function profileAccounts() {
  if (process.env.TA_PROFILE_PROJECT_ID !== '1772') return new Set<string>()
  const accounts = (process.env.TA_PROFILE_ACCOUNTS ?? '').split(',').map((v) => v.trim())
  if (accounts.some((v) => !player.safeParse(v).success)) return new Set<string>()
  return new Set(accounts)
}

// Reserve both keys so a partially configured policy cannot fall through to the legacy gateway.
export function usesProfileReceiver(p: Policy) {
  return p.id === policy.id || p.property === policy.property
}

export function profileReceiverReady(p: Policy) {
  const {
    TA_PROFILE_ENABLED: enabled,
    TA_PROFILE_RECEIVER: receiver,
    TA_PROFILE_APP_ID: appid,
    TA_PROFILE_PROJECT_ID: project,
    TA_PROFILE_RUN: run,
  } = process.env
  return (
    enabled === 'yes' &&
    project === '1772' &&
    receiver === 'https://receiver-ta-demo.thinkingdata.cn' &&
    !!appid &&
    /^[a-f0-9]{32}$/i.test(appid) &&
    p.id === policy.id &&
    p.source === policy.source &&
    p.property === policy.property &&
    p.run === run &&
    p.mode === 'realtime' &&
    p.identityType === 'account_id'
  )
}

export async function writeProfile(p: Policy, d: Decision) {
  const { TA_PROFILE_RECEIVER: receiver, TA_PROFILE_APP_ID: appid } = process.env
  if (
    !profileReceiverReady(p) ||
    !profileAccounts().has(d.player) ||
    !policy.actions.some((a) => routeValue(p, a.id) === d.route)
  )
    return 'rejected'

  try {
    const response = await fetch(receiver + '/sync_json', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appid,
        data: {
          '#type': 'user_set',
          '#account_id': d.player,
          '#time': format(d.dispatch43?.at ?? d.at),
          properties: { [p.property]: d.route },
        },
      }),
    })
    if (!response.ok) return response.status >= 500 || response.status === 408 ? 'unknown' : 'rejected'
    const result = await response.json()
    if (typeof result?.code !== 'number') return 'unknown'
    return result.code === 0 ? 'accepted' : 'rejected'
  } catch {
    return 'unknown'
  }
}
