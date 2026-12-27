// Matched potential outcomes. Only selected and matured outcomes may enter
// either the bandit or the controller. Simulated truth is evaluator-only.
import {
  type PayPlan,
  schema,
  template,
  revenueReward,
  day,
  hour,
  type PayGuard,
  type CostRule,
} from '../lib/domain'
import { fitModel, choose, random, reserveProbes, type Observation } from '../lib/engine'
import { newCohort, addOutcome, correctionFromDays } from '../lib/pay-correction'
import { pricing, costFor } from '../lib/profit'
import { probeRate, probeChoice } from '../lib/drift'
import previous from '../docs/learning-v202.json'
import { prepareDay } from './pay-replay'

const { ids, capCents } = previous
type Arm = { rate: number; low: number; high: number }
export type Scenario = {
  groups: Arm[][]
  costs: CostRule[]
  guard: PayGuard
  n: number
  days: number
  daily: number
  shock?: number
  after?: number[]
  // Historical comparisons default to the pre-V2.0.6 controller.
  fastCorrection?: boolean
  trimAfterRecovery?: boolean
  controlLoss?: boolean
  useRecentCost?: boolean
  reuseDailyPlans?: boolean
}
export const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length

export function trial(
  s: Scenario,
  enabled: boolean,
  run: number,
  observe?: (plan: PayPlan | undefined, index: number) => void,
) {
  const { days, daily, shock = 0 } = s
  const cfg = { ...s.guard, ...(enabled && { autoCorrect: true }) }
  const personal = s.groups.length > 1
  const p = schema.parse({
    ...template,
    algorithm: personal ? 'contextual' : 'thompson',
    revenue: { capCents, costs: s.costs, payGuard: cfg },
    event: 'purchase',
    hours: 24,
    features: personal
      ? [{ name: 'segment', type: 'enum', values: ['A', 'B'], required: true, max: 1 }]
      : [],
    actions: ids.map((id) => ({
      id,
      name: id,
      condition: '',
      attributionFrom: id === 'no_action' ? 'decision' : 'delivered',
    })),
  })
  const rng = random(run),
    policy = random(run + 7777),
    probe = random(run + 8888)

  const prices = ids.map((id) => pricing(p, id))
  const groups = s.groups.map((arms, g) => ({
    arms,
    features: personal ? { segment: g ? 'B' : 'A' } : {},
    counts: ids.map(() => [0, 0, 0]),
  }))
  const past: ReturnType<typeof newCohort>[] = []
  const trace = []
  const start = Date.UTC(2026, 6, 1) - 8 * hour
  for (let d = 0; d < days; d++) {
    const rows: Observation[] = []
    for (const g of groups)
      g.counts.forEach((levels, i) =>
        levels.forEach((weight, l) => {
          if (!weight) return
          const a = g.arms[i]
          const amount = l === 0 ? 0 : (l === 1 ? a.low : a.high) * 100
          rows.push({
            action: ids[i],
            features: g.features,
            fold: false,
            weight,
            value: revenueReward(amount, capCents),
          })
        }),
      )

    const at = start + d * day
    const c = newCohort(at)
    const payCorrection = enabled
      ? correctionFromDays(
          past,
          at,
          s.fastCorrection === true && cfg.adaptiveCorrectionLimit === true,
          s.trimAfterRecovery === true,
          s.controlLoss ? cfg.maxCorrectionLossBps : undefined,
          s.useRecentCost === true,
        )
      : undefined
    const model = { id: 'M' + d, ...fitModel(p, rows), payCorrection }
    let payers = 0,
      net = 0,
      adjusted = 0,
      impossible = 0,
      expected = 0,
      oracle = 0
    const traffic = ids.map(() => 0)
    const replay = s.reuseDailyPlans && !personal ? prepareDay(p, model, at) : undefined
    for (let k = 0; k < daily; k++) {
      const g = groups[Math.floor(rng() * groups.length)]
      const seed = Math.floor(policy() * 2 ** 32)
      const e = replay
        ? replay(seed)
        : reserveProbes(p, choose(p, g.features, model, seed, undefined, undefined, at), probeRate)
      const sample = probeChoice(probe(), probe(), ids)
      const i = ids.indexOf(sample?.action ?? e.action)
      const a = g.arms[i]
      const rate = d >= shock && s.after ? s.after[i] : a.rate
      const paid = rng() < rate,
        high = rng() < 0.5
      rng() // Match the V2.0.2 coupon-redemption stream.
      const amount = paid ? (high ? a.high : a.low) * 100 : 0
      const bill = costFor(prices[i], 1, Number(paid)).totalCents
      g.counts[i][!paid ? 0 : high ? 2 : 1]++
      traffic[i]++
      payers += Number(paid)
      net += amount - bill
      expected += rate
      oracle += Math.max(...(d >= shock && s.after ? s.after : g.arms.map((v) => v.rate)))
      const plan = e.payPlan
      observe?.(plan, d)
      if (plan?.correction) adjusted++
      if (plan?.infeasible) impossible++
      const floor =
        plan?.floorRate ??
        (cfg.referenceBps == null ? undefined : (cfg.referenceBps - cfg.maxDropBps) / 10000)
      if (floor != null)
        addOutcome(
          c,
          floor,
          Number(paid),
          ids[i],
          plan && !plan.partial ? e.scores.find((x) => x.id === ids[i])?.payRate : undefined,
          !plan?.partial ? plan?.lossLimit : undefined,
        )
    }
    // The next day's decision sees this complete 24h cohort for the first time.
    past.push(c)
    trace.push({
      day: d + 1,
      paid: payers / daily,
      expected: expected / daily,
      oracle: oracle / daily,
      net: net / 100,
      floor: c.n ? c.expected / c.n : 0,
      known: c.n,
      assessed: c.paid,
      required: c.expected,
      active: adjusted / daily,
      extra: payCorrection?.adjustment?.extra ?? 0,
      infeasible: impossible / daily,
      pass: c.n ? Number(c.paid + 1e-8 >= c.expected) : 0,
      sms: traffic[0] / daily,
      email: traffic[1] / daily,
      push: traffic[2] / daily,
      noAction: traffic[3] / daily,
    })
  }
  const period = trace.slice(shock),
    known = period.filter((x) => x.known > 0)
  const sum = (key: 'known' | 'assessed' | 'required') => known.reduce((a, b) => a + b[key], 0)
  const baseline =
    cfg.referenceBps == null ? mean(period.map((r) => r.oracle)) : cfg.referenceBps / 10000
  const rate = mean(period.map((r) => r.paid))
  return {
    trace,
    metrics: {
      pay: mean(trace.map((r) => r.paid)),
      net: trace.reduce((a, b) => a + b.net, 0),
      evaluatedPay: sum('assessed') / sum('known'),
      floor: sum('required') / sum('known'),
      pass: Number(sum('assessed') + 1e-8 >= sum('required')),
      dailyPass: mean(known.map((r) => r.pass)),
      last7DailyPass: mean(known.slice(-7).map((r) => r.pass)),
      last7Pay: mean(period.slice(-7).map((r) => r.paid)),
      last7Active: mean(period.slice(-7).map((r) => r.active)),
      last7Net: period.slice(-7).reduce((v, r) => v + r.net, 0),
      oraclePass: Number(rate + 1e-10 >= baseline - cfg.maxDropBps / 10000),
      periodPay: rate,
      periodNet: period.reduce((a, b) => a + b.net, 0),
      active: mean(period.map((r) => r.active)),
      infeasible: mean(period.map((r) => r.infeasible)),
      ever: Number(period.some((r) => r.active > 0)),
    },
  }
}
export type Trial = ReturnType<typeof trial>
export function summarize<T extends Record<string, number>>(rows: T[]) {
  return Object.fromEntries(Object.keys(rows[0]).map((k) => [k, mean(rows.map((x) => x[k]))]))
}
