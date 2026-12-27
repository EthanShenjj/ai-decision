import { check, day, type Evaluation, type SegmentGate } from './domain'

type Assignment = NonNullable<Evaluation['uplift']>
export type Monitor = NonNullable<SegmentGate['monitor']>
type State = NonNullable<Assignment['tracking']>['state']
export type Sample = { at: number; log: Assignment; net: number; count: number; fold?: boolean }

const horizon = 30 * day

// Rebuild from settled assignments in decision time. No mutable counters or
// dependence on insertion order: retries and corrections cannot double count.
export function monitorWindow(
  samples: Sample[],
  maxRate: number,
  minimum: number,
  responseDays = 30,
  validationDays = 60,
  minArm = 12,
) {
  let end = -Infinity
  let state: State = 'off'
  for (const { at, log } of samples) {
    const mode = log.tracking!.state
    if (at > end || (at === end && (mode === 'fallback' || (state === 'off' && mode === 'active')))) {
      state = mode
      end = at
    }
  }
  let boundary = end - validationDays * day
  // An alarm remains latched. Require new, post-fallback observations to
  // release it. Never mix challenger directions on the two sides of a switch.
  for (const { at, log } of samples)
    if (at < end && log.tracking!.state !== state) boundary = Math.max(boundary, at)
  let n = 0,
    sum = 0,
    squares = 0
  const support = [
    { mass: 0, squares: 0 },
    { mass: 0, squares: 0 },
  ]
  const arms = new Map<string, { n: number; x: number; y: number; xx: number; xy: number; yy: number }>()
  for (const { at, log, net, count } of samples) {
    if (at <= boundary || log.tracking!.state !== state || state === 'off') continue
    const x = log.tracking!.signal
    if (at > end - responseDays * day && x != null && Number.isFinite(x)) {
      const a = arms.get(log.action) ?? { n: 0, x: 0, y: 0, xx: 0, xy: 0, yy: 0 }
      a.n += count
      a.x += count * x
      a.y += count * net
      a.xx += count * x * x
      a.xy += count * x * net
      a.yy += count * net * net
      arms.set(log.action, a)
    }
    const audit = log.audit
    if (!audit) continue
    const { personal, baseline, personalP, baselineP, personalNet, baselineNet } = audit
    const match = log.action === personal ? 0 : log.action === baseline ? 1 : -1
    check(
      personal !== baseline &&
        log.candidates.includes(personal) &&
        log.candidates.includes(baseline) &&
        personalP > 0 &&
        baselineP > 0 &&
        personalP + baselineP <= 1 + 1e-9 &&
        Number.isFinite(personalNet) &&
        Number.isFinite(baselineNet) &&
        (match < 0
          ? log.probability + personalP + baselineP <= 1 + 1e-9
          : Math.abs(log.probability - (match ? baselineP : personalP)) < 1e-9),
      'TRAINING_INVALID',
    )
    // Augmented inverse propensity estimate. Baselines were frozen before
    // assignment. Include all disagreement rows, even third-action draws.
    let gain = personalNet - baselineNet
    if (match >= 0) {
      const p = match ? baselineP : personalP
      gain += ((match ? -1 : 1) * (net - (match ? baselineNet : personalNet))) / p
      support[match].mass += count / p
      support[match].squares += count / (p * p)
    }
    n += count
    sum += count * gain
    squares += count * gain * gain
  }
  const supported =
    n >= Math.max(100, minimum) &&
    support.every((a) => a.squares > 0 && (a.mass * a.mass) / a.squares + 1e-9 >= minArm)
  const mean = supported ? sum / n : null
  const se = supported ? Math.sqrt(Math.max(0, squares - (sum * sum) / n) / n / (n - 1)) : 0
  // Alert thresholds are operational heuristics, not confidence claims.
  const upper = mean === null ? null : mean + 1.645 * se
  const positive = mean !== null && mean - 1.645 * se > 0
  // Check whether previously predictive behavior still predicts observed
  // net within the same action. This is a warning, not a causal estimate.
  let responseN = 0,
    xx = 0,
    xy = 0,
    variance = 0
  for (const a of arms.values()) {
    if (a.n < 40) continue
    const v = a.xx - (a.x * a.x) / a.n
    if (v <= 1e-6) continue
    responseN += a.n
    xx += v
    xy += a.xy - (a.x * a.y) / a.n
    variance += (v * Math.max(0, a.yy - (a.y * a.y) / a.n)) / (a.n - 1)
  }
  const responseRatio = xx > 0 ? xy / xx : null
  const faded =
    responseN >= Math.max(300, minimum) && xx > 0 && xy + 1.28 * Math.sqrt(variance) < 0.55 * xx
  const stats = { n, meanCents: mean, upperCents: upper, responseN, responseRatio }
  let status: Monitor['status'] = 'watch'
  let trigger: Monitor['trigger']
  if (state === 'fallback') {
    status = positive && !faded ? 'restored' : 'fallback'
    trigger = status === 'restored' ? 'positive' : 'hold'
  } else if (state === 'active') {
    if (upper !== null && upper < 0) {
      status = 'fallback'
      trigger = 'net'
    } else if (faded && !positive) {
      status = 'fallback'
      trigger = 'response'
    } else if (mean !== null && mean > 0) status = 'stable'
  }
  const weight = status === 'fallback' ? 0.2 : mean !== null && mean < 0 ? 0.65 : 1
  const exploration = maxRate * (status === 'stable' ? 0.45 : status === 'fallback' ? 0.7 : 1)
  const monitor: Monitor = { ...stats, status, ...(trigger && { trigger }), weight, exploration }
  return { monitor, cutoff: end - 2 * horizon, end, state, signal: { xx, xy, variance }, positive }
}

export function learningFactor(at: number | undefined, window: ReturnType<typeof monitorWindow>) {
  return at != null && at > window.cutoff ? 1 : window.monitor.weight
}

// Keep the support of every legal action. The extra mass is spent only on
// the unchosen member of the pair and is included in the logged propensity.
export function auditMix(
  ids: string[],
  shares: Record<string, number>,
  base: number,
  desired: number,
  other: string,
) {
  const rate = Math.max(base, desired)
  const extra = rate - base
  if (!extra) return { rate, shares }
  return {
    rate,
    shares: Object.fromEntries(
      ids.map((id) => [id, (base * shares[id] + (id === other ? extra : 0)) / rate]),
    ),
  }
}
