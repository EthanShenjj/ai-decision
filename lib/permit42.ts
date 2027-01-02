import { check, hour, type Binding } from './domain'
import { digest, type Store } from './store'
import { manualLock } from './baseline41'
import { history42 } from './timing42'
import { verifiedFlow41 } from './hermes-reconciliation'
import { profileAccounts } from './ta-profile'

export function permit42(s: Store, b: Binding) {
  const seq = b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey?.sequence
  const ns = 'permit42',
    lock = manualLock(s, b)
  const scan = JSON.parse(s.get('meta', b.id, 'flow-check41') ?? '{}')
  const stored = JSON.parse(s.get('meta', b.id, ns) ?? '{}')
  const hash = digest([
    b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
      ? seq
        ? 'V440'
        : 'V430'
      : 'V420',
    b.id,
    b.config.run,
    ...(seq ? [digest(b.config)] : []),
    b.confirmationPlan?.version,
    lock?.version,
    history42(s, b)?.version,
    scan.fingerprint,
    [...profileAccounts()].sort(),
  ])
  const heartbeat =
    s.get(
      'clock',
      'watch',
      b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
        ? seq
          ? 'worker44'
          : 'worker43'
        : 'worker42',
    ) ?? 0
  const online = heartbeat > 0 && heartbeat <= s.now() && heartbeat + 120000 > s.now()
  const bound = !!lock?.locked && !!scan.remote && verifiedFlow41(s, b)
  const same = bound && stored.hash === hash && stored.until > s.now()
  return {
    bound,
    online,
    heartbeat,
    hash,
    status: scan.remote?.status as number | undefined,
    until: same ? (stored.until as number) : null,
    active: !!(
      online &&
      same &&
      scan.remote.status === 6 &&
      stored.state === 'armed' &&
      !b.paused &&
      b.start <= s.now() &&
      b.end > s.now() &&
      !s.get('meta', b.id, 'risk-stop')
    ),
    fingerprint: scan.fingerprint as string | undefined,
    state: same ? (stored.state as string) : 'off',
  }
}
export function recordPermit42(s: Store, b: Binding, hash: string, state: 'starting' | 'armed' | 'off') {
  const current = permit42(s, b)
  if (state !== 'off') {
    check(
      current.bound &&
        hash === current.hash &&
        b.end > s.now() &&
        !b.paused &&
        !s.get('meta', b.id, 'risk-stop'),
      'V420_NOT_AUTHORIZED',
    )
    if (state === 'starting') check(current.state !== 'starting', 'V420_IN_PROGRESS')
    if (state === 'armed')
      check(current.state === 'starting' && [5, 6].includes(current.status ?? 0), 'V420_NOT_STARTED')
  }
  const until = state === 'off' ? 0 : Math.min(b.end, s.now() + 24 * hour)
  s.put('meta', b.id, JSON.stringify({ hash, until, state }), 'permit42')
  s.log(
    (b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
      ? b.config.experiment.optimization.intelligence.program.autopilot.journey.sequence
        ? 'V4.4'
        : 'V4.3'
      : 'V4.2') +
      ' · 执行授权 ' +
      state +
      ' · ' +
      hash.slice(0, 12),
    b.id,
  )
  return permit42(s, b)
}
