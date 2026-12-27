import { day, halfLifeDays } from './domain'
import { probeRate, week, type Check } from './drift'

export const boostRate = 0.08
export const fastHalfLife = 3.5
export const cooldown = 2 * week
export type Period = {
  signal: number
  leader: string
  start: number
  end: number
  from: number
  to?: number
  reason?: string
}
export type Adaptation = {
  periods: Period[]
  processed?: number
  mixed?: boolean
  disabled?: boolean
  unhealthy?: boolean
  blocked?: string
  appliedThrough?: number
}

export function activeBoost(state: Adaptation | undefined, now: number) {
  const last = state?.periods.at(-1)
  return last && last.start <= now && now < last.end ? last : undefined
}
export function explorationRate(state: Adaptation | undefined, now: number) {
  if (state?.disabled || state?.unhealthy) return 0
  return activeBoost(state, now) ? boostRate : probeRate
}
export function decayEnd(period: Period) {
  return period.to ?? period.from + (period.end - period.start)
}

// Rates are controlled by wall time. Decay advances on the mature data
// clock. Once elapsed, extra decay is retained through cooldown and refits.
export function decayWeight(at: number, cutoff: number, periods: Period[] = [], days = halfLifeDays) {
  let exponent = Math.max(0, cutoff - at) / (days * day)
  for (const period of periods) {
    const to = decayEnd(period)
    const overlap = Math.max(0, Math.min(cutoff, to) - Math.max(at, period.from))
    exponent += (overlap / day) * (1 / fastHalfLife - 1 / days)
  }
  return 2 ** -exponent
}

export function endBoost(state: Adaptation, now: number, reason: string) {
  const active = activeBoost(state, now)
  if (active) {
    active.end = now
    // The day boundary may already have advanced since a late-evening
    // confirmation. Never undo decay applied by a healthy snapshot.
    active.to = Math.max(decayEnd(active), state.appliedThrough ?? active.from)
    active.reason = reason
  }
}

// Consume each completed check once. A correction can stop an existing
// boost, but polling a confirmed week must never extend or restart it.
export function advanceAdaptation(
  state: Adaptation,
  checks: Check[],
  now: number,
  cutoff: number,
  {
    limitReached,
    signalCutoff = cutoff,
    quality,
    paused,
  }: { limitReached?: boolean; signalCutoff?: number; quality?: boolean; paused?: boolean } = {},
) {
  const current = checks.at(-1)
  const last = state.periods.at(-1)
  state.unhealthy = quality || current?.status === 'quality'
  const reason = paused
    ? '策略暂停'
    : state.disabled
      ? '已手动停用'
      : state.mixed
        ? '存在其他候选集'
        : state.unhealthy
          ? '监测数据异常'
          : limitReached
            ? '随机额度已达上限'
            : undefined
  if (last && activeBoost(state, now)) {
    const valid = checks.some(
      (c) => c.recent.end === last.signal && c.status === 'confirmed' && c.recent.leader === last.leader,
    )
    if (reason || !valid) endBoost(state, now, reason ?? '确认信号已撤回')
  }
  if (!current || current.status !== 'confirmed' || current.recent.end <= (state.processed ?? -Infinity))
    return
  state.processed = current.recent.end
  state.blocked =
    reason ??
    (signalCutoff - current.recent.end >= week
      ? '确认已过期'
      : last && now < last.end + cooldown
        ? '冷却期内'
        : last && current.baseline.start < last.end
          ? '等待新的完整基线'
          : undefined)
  if (state.blocked) return
  state.periods.push({
    signal: current.recent.end,
    leader: current.recent.leader!,
    from: cutoff,
    start: now,
    end: now + week,
  })
}
