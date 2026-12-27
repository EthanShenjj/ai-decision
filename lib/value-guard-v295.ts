import type { PayAdjustment, PayPlan, Policy, Score } from './domain'
import { optimizeMix } from './pay-guard'

type Audit = NonNullable<Parameters<typeof optimizeMix>[6]>

// For each near-term horizon compare the regret at either endpoint, scaled
// by the larger absolute projection. The minimax point equalizes the worst
// relative regret on each side. A missing month adds no artificial reward.
function nearTermMix(short: number, long: number, monthShort?: number, monthLong?: number) {
  const contrast = (a: number, b: number) => (a - b) / Math.max(1, Math.abs(a), Math.abs(b))
  const first = contrast(short, long)
  const month = monthShort != null && monthLong != null ? contrast(monthShort, monthLong) : 0
  const preferShort = Math.max(0, first, month)
  const preferLong = Math.max(0, -first, -month)
  return preferShort > 0 ? preferLong / (preferLong + preferShort) : 1
}

// Compare cumulative day-90 net, not the uplift score used to rank actions.
// Only the differing regular shares contribute uncertainty: random probes
// are identical in both plans. One standard error on the follow-up contrast
// is a planning buffer, not a coverage guarantee on realized payments.
function horizonBudget(base: PayPlan, long: PayPlan, audit: Audit, rate: number) {
  let reference = 0
  let short = 0
  let variance = 0
  for (const arm of audit.arms) {
    const probability = (plan: PayPlan) =>
      (1 - rate) * (plan.mix.find((m) => m.id === arm.id)?.share ?? 0) +
      rate * (audit.shares?.[arm.id] ?? 1 / audit.arms.length)
    const a = probability(base)
    const b = probability(long)
    if (!a && !b) continue
    const net = arm.correctionNetCents ?? arm.netCents
    if (net == null || arm.ninetyCents == null || arm.ninetySE == null) return
    const total = net + arm.ninetyCents
    short += a * total
    reference += b * total
    variance += ((b - a) * arm.ninetySE) ** 2
  }
  const gap = reference - short
  const budget = 0.05 * Math.max(0, reference)
  const minimum = gap > 0 ? Math.max(0, 1 - budget / (gap + Math.sqrt(variance))) : 0
  return { reference, short, minimum }
}

// Interpolate two payment-aware policies on the same eligible set, calibrated
// rates and randomized probes. The constraints apply to expected money per
// assignment, never to an individual outcome or to a hindsight best arm.
export function protectValue(
  p: Policy,
  result: { action: string; payPlan: PayPlan },
  eligible: Score[],
  roll: number,
  rate: number,
  correction: PayAdjustment | undefined,
  audit: Audit,
) {
  const settings = p.revenue!.uplift!.v250!
  if (!eligible.some((s) => s.hasFuture) || rate >= 1) return
  const cap = p.revenue!.capCents
  const short = eligible.map((s) => ({ ...s, draw: (s.uplift!.effectCents ?? 0) / cap }))
  const best = short.reduce((a, b) =>
    b.draw > a.draw || (b.draw === a.draw && b.id === 'no_action') ? b : a,
  )
  const base = optimizeMix(short, best.id, p.revenue!.payGuard!, roll, rate, correction, audit).payPlan
  const plan = result.payPlan
  const projected = (m: PayPlan, mid: boolean) =>
    audit.arms.reduce((total, s) => {
      const regular = m.mix.find((x) => x.id === s.id)?.share ?? 0
      const chance = regular * (1 - rate) + rate * (audit.shares?.[s.id] ?? 1 / audit.arms.length)
      return total + chance * ((s.correctionNetCents ?? s.netCents!) + (mid ? s.thirtyCents! : 0))
    }, 0)
  const limit = (ref: number, target: number, bps: number) =>
    target >= ref ? 1 : Math.min(1, (Math.max(0, ref) * bps) / 10000 / (ref - target))
  const ref = projected(base, false),
    target = projected(plan, false)
  let fraction = limit(ref, target, settings.shortLossBps ?? 1000)
  const available = audit.arms.every((s) => s.thirtyCents != null)
  const middle = available ? projected(base, true) : undefined
  const proposed = available ? projected(plan, true) : undefined
  if (middle != null && proposed != null)
    fraction = Math.min(fraction, limit(middle, proposed, settings.thirtyLossBps ?? 1000))
  // Explicit overrides, including zero, always retain the fixed V2.9.5
  // protection. A partial expected-value ledger cannot authorize relaxing it.
  const automatic =
    settings.horizonBalance && settings.shortLossBps == null && settings.thirtyLossBps == null
  const horizon = automatic ? horizonBudget(base, plan, audit, rate) : undefined
  const near = nearTermMix(ref, target, middle, proposed)
  if (horizon) fraction = Math.max(near, horizon.minimum)
  // If the short reference itself misses the pay floor, preserve feasible
  // payment traffic. Never claim the revenue floor was met in that case.
  if (base.infeasible && plan.planRate > base.planRate) {
    fraction = Math.max(
      fraction,
      Math.min(1, (plan.floorRate - base.planRate) / (plan.planRate - base.planRate)),
    )
  }
  if (horizon && plan.infeasible && base.planRate > plan.planRate) {
    fraction = Math.min(
      fraction,
      Math.max(0, (base.planRate - plan.floorRate) / (base.planRate - plan.planRate)),
    )
  }
  const blend = (a: number, b: number) => a * (1 - fraction) + b * fraction
  plan.valueGuard = {
    longShare: fraction,
    shortReference: ref,
    shortPlanned: blend(ref, target),
    ...(horizon && {
      horizonBalance: true,
      ninetyReference: horizon.reference,
      ninetyPlanned: blend(horizon.short, horizon.reference),
      ninetyLimited: horizon.minimum > near,
    }),
    ...(middle != null && proposed != null
      ? { thirtyReference: middle, thirtyPlanned: blend(middle, proposed) }
      : { missingThirty: true }),
  }
  if (fraction >= 1) return
  const shares = new Map<string, number>()
  for (const [parts, weight] of [
    [base.mix, 1 - fraction],
    [plan.mix, fraction],
  ] as const) {
    for (const part of parts) shares.set(part.id, (shares.get(part.id) ?? 0) + part.share * weight)
  }
  plan.mix = Array.from(shares, ([id, share]) => ({ id, share })).filter((x) => x.share > 0)
  plan.planRate = blend(base.planRate, plan.planRate)
  plan.infeasible = plan.planRate + 1e-12 < plan.floorRate
  if (base.lossLimit && plan.lossLimit) {
    const before = base.lossLimit,
      after = plan.lossLimit
    for (const key of [
      'baselineNetCents',
      'minimumNetCents',
      'unlimitedNetCents',
      'planNetCents',
      'requestedRate',
    ] as const)
      after[key] = blend(before[key], after[key])
    after.status = after.planNetCents + 1e-9 < after.minimumNetCents ? 'reduced' : after.status
  }
  // Same reverse CDF convention as optimizeMix, now up to four actions.
  result.action = plan.mix[0].id
  for (let j = plan.mix.length - 1; j > 0; j--) {
    const option = plan.mix[j]
    if ((roll -= option.share) < 0) {
      result.action = option.id
      break
    }
  }
}
