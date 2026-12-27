import {
  attributionStart,
  failedExecution,
  isEffective,
  settledCents,
  type CostRule,
  type Costs,
  type Decision,
  type EventRow,
  type PaidCosts,
  type Policy,
} from './domain'

// A reserved budget unit is a fallback price, never a second expense.
export function pricing(p: Policy, action: string): Required<CostRule> {
  const rule = p.revenue?.costs?.find((c) => c.action === action)
  const unit =
    action !== 'no_action' && rule?.smsCents == null && rule?.channelCents == null
      ? (p.rules?.budgets.find((b) => b.action === action)?.unitCents ?? 0)
      : 0
  const sms = action === 'sms' || p.actions.find((a) => a.id === action)?.channel === 'sms'
  return {
    action,
    smsCents: rule?.smsCents ?? (sms ? unit : 0),
    channelCents: rule?.channelCents ?? (sms ? 0 : unit),
    couponCents: rule?.couponCents ?? 0,
    giftCents: rule?.giftCents ?? 0,
    giftOn: rule?.giftOn ?? 'payment',
    billing: rule?.billing ?? 'execution',
  }
}

// Ignore editing order and omitted defaults when deciding whether costs match.
export function revenueTask(p: Policy) {
  if (!p.revenue?.costs) return p.revenue
  return {
    capCents: p.revenue.capCents,
    // The selection threshold and exploration rate may change between
    // rounds. Each randomized observation carries its own propensity.
    ...(p.revenue.uplift && {
      uplift: true,
      ...((p.revenue.uplift.individual ||
        (p.revenue.uplift.v250 &&
          p.features.some((f) => !f.eligibilityOnly && f.type === 'number'))) && { individual: true }),
    }),
    costs: p.actions
      .map((a) => a.id)
      .sort()
      .map((id) => pricing(p, id)),
  }
}

export const emptyCosts = (): Costs => ({
  smsCents: 0,
  channelCents: 0,
  couponCents: 0,
  giftCents: 0,
  totalCents: 0,
})

// payRate already includes execution probability. A subsidy is due once per
// paying assignment unless itemized amounts were reported for its orders.
export function costFor(
  price: Required<CostRule>,
  billRate: number,
  payRate: number,
  actual?: PaidCosts,
): Costs {
  if (price.action === 'no_action') return emptyCosts()
  const smsCents = price.smsCents * billRate
  const channelCents = price.channelCents * billRate
  const couponCents = (actual?.couponCents ?? price.couponCents) * payRate
  const giftCents =
    price.giftOn === 'contact'
      ? price.giftCents * billRate
      : (actual?.giftCents ?? price.giftCents) * payRate
  return {
    smsCents,
    channelCents,
    couponCents,
    giftCents,
    totalCents: smsCents + channelCents + couponCents + giftCents,
  }
}

export function reportedCosts(events: EventRow[], price: Required<CostRule>): PaidCosts | undefined {
  const actual: PaidCosts = {}
  if (price.action === 'no_action') return
  for (const e of events) {
    if (!e.amount_cents) continue
    if (e.coupon_cost_cents != null) actual.couponCents = (actual.couponCents ?? 0) + e.coupon_cost_cents
    if (price.giftOn === 'payment' && e.gift_cost_cents != null)
      actual.giftCents = (actual.giftCents ?? 0) + e.gift_cost_cents
  }
  return Object.keys(actual).length ? actual : undefined
}

// A successful send can be billable even when delivery ultimately failed.
export function wasSent(d: Decision) {
  return !!d.executions?.some((e) => e.delivery === 'sent' || e.delivery === 'delivered')
}

export function settleCosts(p: Policy, d: Decision, amountCents: number, paidCosts?: PaidCosts) {
  const price = pricing(p, d.eval.action)
  const bill =
    isEffective(d) &&
    !d.eval.blocked &&
    (price.billing === 'activation' ||
      (price.billing === 'sent' ? wasSent(d) : attributionStart(d) !== undefined))
  const costs = costFor(price, Number(bill), Number(amountCents > 0), paidCosts)
  return { costs, netCents: amountCents - costs.totalCents, ...(paidCosts && { paidCosts }) }
}

// Include incurred costs even on failures, assisted touches and open windows.
// A disputed payment cannot contribute revenue or subsidies until corrected.
export function financials(p: Policy, d: Decision) {
  const amount = settledCents(d)
  const revision = d.rewards.at(-1)
  if (amount != null && revision?.costs)
    return { costs: revision.costs, netCents: amount - revision.costs.totalCents, pending: false }
  return {
    ...settleCosts(p, d, amount ?? 0),
    pending: amount == null && !failedExecution(d) && d.attribution?.method !== 'assisted',
  }
}

export function profitSummary(p: Policy, rows: Decision[], revenue: number) {
  const costs = emptyCosts()
  let pending = 0
  for (const d of rows) {
    const f = financials(p, d)
    if (f.pending) pending++
    for (const key of Object.keys(costs) as (keyof Costs)[]) costs[key] += f.costs[key]
  }
  const netCents = revenue - costs.totalCents
  return { costs, netCents, pending, perAssignedCents: rows.length ? netCents / rows.length : null }
}
