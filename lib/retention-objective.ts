// This module is also usable without the CoffeeBar simulator. Input is limited
// to a point-in-time snapshot and the factual history of delivered messages.
import type { Evaluation } from './domain'
import type { DecisionContext } from './coffee-lifetime'
import type { Breakdown } from './objective-contract'

export const retentionDefaults = {
  exitCents: 8000,
  fatigueCents: 30,
  decay: 0.65,
  futureWeight: 1,
  calibrationWeight: 0.8,
  adjustmentLimitCents: 150,
}
export type Weights = typeof retentionDefaults & { repeatCents?: number }
export type Effect = { n: number; repeat: number; short: number; future: number }
export type RiskCount = { sent: number; out: number }
export type RetentionHead = {
  effects: Record<string, Effect>
  risk: Record<string, RiskCount>
  cap: number
}
export const route: Record<string, string> = { menu: 'push', cart: 'push', member: 'email', gift: 'sms' }
export const pressure = (v: number) => (v < 0.75 ? 0 : v < 1.5 ? 1 : 2)
export function keys(ctx: DecisionContext, action: string) {
  const path = ctx.stage + '/' + action
  const level = pressure(ctx.burden)
  return {
    path,
    entry: path + '/' + ctx.entry,
    band: path + '/' + ctx.entry + '/' + level,
    risk: route[action] + '/' + level,
  }
}
const empty: Breakdown = {
  action: 'no_action',
  short: 0,
  future: 0,
  fatigue: 0,
  risk: 0,
  optout: 0,
  total: 0,
}
function shrink(
  head: RetentionHead,
  key: string,
  prior: Pick<Effect, 'short' | 'future' | 'repeat'>,
  k: number,
) {
  const row = head.effects[key]
  if (!row || row.n === 0) return prior
  return {
    repeat: (row.repeat + k * prior.repeat) / (row.n + k),
    short: (row.short + k * prior.short) / (row.n + k),
    future: (row.future + k * prior.future) / (row.n + k),
  }
}
export function rankRetention(
  head: RetentionHead,
  base: Pick<Evaluation, 'scores'>,
  ctx: DecisionContext,
  weights: Weights = retentionDefaults,
) {
  const control = base.scores.find((x) => x.id === 'no_action')
  if (!control || !Number.isFinite(ctx.burden) || ctx.burden < 0)
    throw Error('需要合格的不触达参照和历史触达记录')
  const scores: Breakdown[] = [{ ...empty }]
  for (const score of base.scores) {
    if (score === control) continue
    const action = score.id
    // In the protected version an upgrade message needs a genuine milestone.
    if (weights.repeatCents !== undefined && action === 'member' && ctx.stage !== '临近升级') continue
    const key = keys(ctx, action)
    const events = head.risk[key.risk]
    if (!events?.sent || !head.effects[key.path]?.n) continue
    // Shrink sparse cells first toward their entry stage and then their current stage.
    const parent = shrink(head, key.path, { short: 0, future: 0, repeat: 0 }, 0)
    const entry = shrink(head, key.entry, parent, 120)
    const estimate = shrink(head, key.band, entry, 240)
    const sampledCents = (score.draw - control.draw) * head.cap
    // Bound the weekly adjustment: the rolling 72h reward is observed only
    // on the selected route. It cannot override the calibration arbitrarily.
    const bound = weights.adjustmentLimitCents
    const gap = Math.max(-bound, Math.min(bound, sampledCents - estimate.short))
    const short = estimate.short + (1 - weights.calibrationWeight) * gap
    const bonus = weights.repeatCents ? estimate.repeat * weights.repeatCents : 0
    const future = estimate.future * weights.futureWeight + bonus
    const risk = events.out / events.sent
    const optout = risk * weights.exitCents
    const fatigue = ctx.burden * weights.fatigueCents
    const total = short + future - fatigue - optout
    if (!Number.isFinite(total) || risk < 0 || risk > 1) throw Error('无效的长期评分')
    scores.push({
      action,
      short,
      future,
      fatigue,
      risk,
      optout,
      total,
      ...(weights.repeatCents !== undefined ? { bonus } : {}),
    })
  }
  // The control was inserted first, so a tie at zero never triggers a message.
  return scores.sort((a, b) => b.total - a.total)
}
