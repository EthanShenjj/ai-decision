// Exact replay for a fixed set of two to four arms. The model, prices, probe
// rate and correction are frozen for one day. Never reuse a plan across days.
import type { PayPlan, Policy, Score } from '../lib/domain'
import { choose, random, reserveProbes, thompsonDraw, ticketDraw, ticketPosterior } from '../lib/engine'
import { optimizeMix, selectPayEdge } from '../lib/pay-guard'
import { costFor, pricing } from '../lib/profit'
import { probeRate } from '../lib/drift'

export function prepareDay(p: Policy, model: Parameters<typeof choose>[2], at: number) {
  const guard = p.revenue?.payGuard
  if (
    !guard ||
    !p.revenue?.costs ||
    guard.referenceBps == null ||
    guard.maxCorrectionLossBps == null ||
    p.algorithm !== 'thompson' ||
    p.features.length ||
    p.actions.length < 2 ||
    p.actions.length > 4 ||
    p.multiTouch ||
    p.revenue.uplift ||
    model.touchStats ||
    model.reliability ||
    model.sendRates ||
    model.paidCosts ||
    p.actions.some((a) => a.condition || !model.params[a.id])
  )
    return
  const { scores, payPlan: initial } = reserveProbes(
    p,
    choose(p, {}, model, 0, undefined, undefined, at),
    probeRate,
  )
  if (!initial || initial.partial || scores.length !== p.actions.length) return
  const cap = p.revenue.capCents
  const spend = model.spend
  const variable = spend && spend.second - spend.mean ** 2 > 1e-12 * spend.second
  const adjustment = initial.correction
  const arms = p.actions.map(({ id }, index) => {
    const raw = scores.find((s) => s.id === id)!
    const calibrated = { ...raw, payRate: Math.max(0, raw.payRate! - (adjustment?.discounts[id] ?? 0)) }
    const m = model.params[id]
    const ticket = spend?.params[id]
    const amount =
      variable && spend
        ? ticketPosterior(1 + (ticket?.s ?? 0), 1 + (ticket?.f ?? 0), spend.squares[id] ?? 0, spend)
        : undefined
    return { raw, calibrated, price: pricing(p, id), a: 1 + m.s, b: 1 + m.f, amount, index }
  })
  const sorted = arms.slice()
  const calibrated: Score[] = []
  const index = new Map(arms.map((a) => [a.raw.id, a.index]))
  const plans = new Map<number, PayPlan>()
  const code = ({ high, low }: ReturnType<typeof selectPayEdge>['edge']) =>
    index.get(high.id)! * 4 + index.get(low.id)!
  return (seed: number) => {
    // Same independent draws and order as choose(). Only invariant quantities
    // are cached. Fall back to choose() for its randomized tie breaker.
    const r = random(seed),
      money = random(seed ^ 0x71ce351d)
    for (const arm of arms) {
      const pay = thompsonDraw(arm.a, arm.b, r)
      const amount = arm.amount
        ? ticketDraw(arm.amount.mean, arm.amount.sd, money)
        : (spend?.mean ?? 0.5)
      arm.raw.draw = arm.calibrated.draw = pay * amount - costFor(arm.price, 1, pay).totalCents / cap
    }
    sorted.sort((a, b) => b.raw.draw - a.raw.draw)
    if (sorted[0].raw.draw === sorted[1].raw.draw)
      return reserveProbes(p, choose(p, {}, model, seed, undefined, undefined, at), probeRate)
    let key = 0
    for (let i = 0; i < sorted.length; i++) {
      const arm = sorted[i]
      scores[i] = arm.raw
      calibrated[i] = arm.calibrated
      key = key * 4 + arm.index
    }
    const leader = scores.reduce((a, b) => (a.payRate! >= b.payRate! ? a : b))
    const se = leader.paySE ?? 0
    const winner = scores[0].id
    // After the two draw-optimal edges are known, limitLoss uses only
    // fixed posterior means. Include ordering to preserve ties and FP sums.
    const base = selectPayEdge(scores, winner, initial.floorRate, se, probeRate, 0)
    key = key * 16 + code(base.edge)
    if (adjustment) {
      const full = selectPayEdge(calibrated, winner, initial.floorRate, se, probeRate, adjustment.extra)
      key = key * 16 + code(full.edge)
    }
    let payPlan = plans.get(key)
    if (!payPlan) {
      payPlan = optimizeMix(scores, winner, guard, 0, probeRate, adjustment).payPlan
      plans.set(key, payPlan)
    }
    const [high, low] = payPlan.mix
    const action = low && random(seed ^ 0x4ea354d1)() < low.share ? low.id : high.id
    return { action, scores, payPlan }
  }
}
