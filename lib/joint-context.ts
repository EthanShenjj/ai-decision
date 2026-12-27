import { check, type Model, type Policy, type Score, type TouchContext } from './domain'
import { costFor, pricing } from './profit'

export type JointContext = Pick<Model, 'reliability' | 'sendRates' | 'hourly'> & {
  touch?: TouchContext
  at?: number
  usage?: import('./constraints').Usage
}

// A reproducible key from the *saved* pre-decision snapshot. A channel
// outside this policy can affect contact depth, never add an unbounded ID.
export function touchKey(p: Policy, t: TouchContext) {
  const channels = p.actions.filter((a) => a.id !== 'no_action').map((a) => a.channel ?? a.id)
  return (
    'touch/' +
    JSON.stringify([
      Math.min(t.count, 2),
      !!t.recent24,
      Object.keys(t.channels).length > 1,
      t.last ? (channels.includes(t.last) ? t.last : '*') : null,
      ...channels.map((id) => {
        const c = t.channels[id]
        return c ? Math.min(2, c.count) + (c.responses ? 2 : 0) : 0
      }),
    ]) +
    '/'
  )
}

// The response model is conditional on successful execution. Reconcile
// both objectives in assignment units before guard, exploration and draw.
export function executionScore(p: Policy, score: Score, context: JointContext, future: number) {
  const { id } = score
  if (id === 'no_action') return score
  const rate = context.reliability?.[id]
  if (rate == null) return score
  const price = pricing(p, id)
  const bill =
    price.billing === 'sent' ? (context.sendRates?.[id] ?? 1) : price.billing === 'activation' ? 1 : rate
  check(rate >= 0 && rate <= 1 && bill >= 0 && bill <= 1, 'MODEL_INCOMPATIBLE')
  score.reliability = rate
  score.billRate = bill
  if (score.payRate == null) return score
  const old = score.expectedCosts!
  const paid =
    score.payRate > 0
      ? {
          couponCents: old.couponCents / score.payRate,
          giftCents: old.giftCents / score.payRate,
        }
      : undefined
  const pay = score.payRate * rate
  const gross = score.expectedCents! * rate
  const costs = costFor(price, bill, pay, paid)
  if (score.deductionCents != null) score.deductionCents *= rate
  if (score.thirtyCents != null) score.thirtyCents *= rate
  if (score.ninetyCents != null) score.ninetyCents *= rate
  if (score.ninetySE != null) score.ninetySE *= rate
  const net = gross - costs.totalCents - (score.deductionCents ?? 0)
  const cap = p.revenue!.capCents
  const u = score.uplift!
  score.payRate = pay
  score.expectedCents = gross
  score.expectedCosts = costs
  score.netCents = net
  score.mean = net / cap
  if (u.effectCents == null) return score
  u.effectCents = net - u.controlNetCents!
  const combined = u.effectCents + future * rate
  u.guarded = !!u.guarded || (!!u.marginCents && combined <= u.marginCents)
  score.draw = u.guarded ? 0 : combined / cap
  if (u.v250) {
    u.v250.shortCents = u.effectCents
    if (u.v250.futureCents != null) u.v250.futureCents *= rate
    u.v250.combinedCents = combined
    for (const term of u.v250.contributions) term.cents *= rate
  }
  return score
}
