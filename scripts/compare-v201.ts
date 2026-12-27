// Paired potential outcomes, identical realized cost accounting for both policies.
import assert from 'node:assert/strict'
import { defaultCapCents, revenueReward, schema, template, type CostRule } from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { probeChoice, probeRate } from '../lib/drift'
import { costFor, pricing } from '../lib/profit'

const ids = ['sms', 'email', 'push', 'no_action']
const days = 14,
  daily = 1000,
  seed = 20371001,
  pairs = 100,
  contextualPairs = 20
const capCents = defaultCapCents
// Tickets in yuan, costs in cents. Two equally probable prices per channel.
const arm = (rate: number, low: number, high: number) => ({ rate, low, high })
type Arm = ReturnType<typeof arm>
const base = [arm(0.16, 30, 60), arm(0.12, 40, 70), arm(0.13, 30, 50), arm(0.04, 30, 50)]
const fees = [
  { action: 'sms', smsCents: 8, channelCents: 135 },
  { action: 'email', channelCents: 3 },
  { action: 'push', channelCents: 1 },
]
const subsidies: CostRule[] = [
  { action: 'sms', smsCents: 6, channelCents: 8, couponCents: 1400, giftCents: 450 },
  { action: 'email', channelCents: 4, couponCents: 350 },
  { action: 'push', channelCents: 2, giftCents: 25, giftOn: 'contact' },
]
const aligned = [arm(0.21, 40, 70), ...base.slice(1)]
const expensive = [arm(0.05, 20, 40), arm(0.04, 30, 60), arm(0.05, 20, 50), base[3]]
const heavy: CostRule[] = [
  { action: 'sms', smsCents: 7, channelCents: 4, giftCents: 180, giftOn: 'contact' },
  { action: 'email', channelCents: 4, couponCents: 2000 },
  { action: 'push', channelCents: 1, giftCents: 90, giftOn: 'contact' },
]
const segments = [base, [arm(0.17, 60, 90), arm(0.13, 30, 50), arm(0.13, 30, 60), base[3]]]
type Scenario = { groups: Arm[][]; costs: CostRule[]; redemption?: number; report?: boolean }
const scenarios: Record<string, Scenario> = {
  free: { groups: [base], costs: [] },
  smallTicket: {
    groups: [[arm(0.075, 3, 5), arm(0.055, 4, 6), arm(0.065, 2, 4), arm(0.025, 2, 4)]],
    costs: [
      { action: 'sms', smsCents: 5 },
      { action: 'email', channelCents: 1 },
    ],
  },
  fees: { groups: [base], costs: fees },
  subsidies: { groups: [base], costs: subsidies },
  aligned: { groups: [aligned], costs: subsidies },
  avoid: { groups: [expensive], costs: heavy },
  // Stress test overestimated coupon redemption, with and without observed expenses.
  overprice: {
    groups: [aligned],
    costs: [{ action: 'sms', smsCents: 6, couponCents: 3500 }],
    redemption: 0.2,
  },
  corrected: {
    groups: [aligned],
    costs: [{ action: 'sms', smsCents: 6, couponCents: 3500 }],
    redemption: 0.2,
    report: true,
  },
  contextual: { groups: segments, costs: subsidies },
}

function trial({ groups, costs, redemption = 1, report = false }: Scenario, net: boolean, run: number) {
  const personal = groups.length > 1
  const p = schema.parse({
    ...template,
    algorithm: personal ? 'contextual' : 'thompson',
    revenue: { capCents, ...(net && { costs }) },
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
    probes = random(run + 8888)
  // Hidden evaluator charges both versions. Only V2.0.1 gets quoted prices at decision time.
  const prices = ids.map((id) => pricing({ ...p, revenue: { capCents, costs } }, id))
  const cells = groups.map((arms, g) => {
    const expected = arms.map((a, i) => {
      const c = prices[i]
      return (
        a.rate *
          ((a.low + a.high) * 50 -
            c.couponCents * redemption -
            (c.giftOn === 'payment' ? c.giftCents : 0)) -
        c.smsCents -
        c.channelCents -
        (c.giftOn === 'contact' ? c.giftCents : 0)
      )
    })
    return {
      arms,
      expected,
      best: Math.max(...expected),
      features: g ? { segment: 'B' } : personal ? { segment: 'A' } : {},
      counts: ids.map(() => [0, 0, 0, 0, 0]),
    }
  })
  let payers = 0,
    gross = 0,
    optimum = 0,
    regret = 0,
    smsFees = 0,
    channelFees = 0,
    coupons = 0,
    gifts = 0
  const allocation = ids.map(() => 0)
  for (let d = 0; d < days; d++) {
    const rows: Observation[] = []
    for (const cell of cells)
      cell.counts.forEach((counts, i) =>
        counts.forEach((weight, level) => {
          if (!weight) return
          const a = cell.arms[i]
          const amount = level === 0 ? 0 : (level % 2 ? a.low : a.high) * 100
          rows.push({
            action: ids[i],
            features: cell.features,
            fold: false,
            weight,
            value: revenueReward(amount, capCents),
            ...(net &&
              report &&
              amount && { paidCosts: { couponCents: level > 2 ? prices[i].couponCents : 0 } }),
          })
        }),
      )
    const model = { id: 'M' + d, ...fitModel(p, rows) }
    for (let k = 0; k < daily; k++) {
      const cell = cells[Math.floor(rng() * cells.length)]
      const selected = choose(p, cell.features, model, Math.floor(policy() * 2 ** 32))
      const i = ids.indexOf(probeChoice(probes(), probes(), ids)?.action ?? selected.action)
      const a = cell.arms[i],
        c = prices[i]
      const converts = rng() < a.rate,
        high = rng() < 0.5,
        redeemed = rng() < redemption
      const amount = converts ? (high ? a.high : a.low) * 100 : 0
      const couponCents = redeemed ? c.couponCents : 0
      const bill = costFor(c, 1, Number(converts), { couponCents })
      assert.equal(
        bill.totalCents,
        c.smsCents +
          c.channelCents +
          (converts ? couponCents : 0) +
          (converts || c.giftOn === 'contact' ? c.giftCents : 0),
      )
      cell.counts[i][!converts ? 0 : 1 + Number(high) + 2 * Number(redeemed)]++
      allocation[i]++
      payers += Number(converts)
      gross += amount
      smsFees += bill.smsCents
      channelFees += bill.channelCents
      coupons += bill.couponCents
      gifts += bill.giftCents
      optimum += Number(cell.expected[i] === cell.best)
      regret += cell.best - cell.expected[i]
    }
  }
  const total = daily * days,
    per1000 = 10 / total,
    expenses = smsFees + channelFees + coupons + gifts
  assert.equal(
    allocation.reduce((a, b) => a + b, 0),
    total,
  )
  return {
    conversion: payers / total,
    optimal: optimum / total,
    regret: regret * per1000,
    gross: gross * per1000,
    cost: expenses * per1000,
    net: (gross - expenses) * per1000,
    totalGross: gross / 100,
    totalCost: expenses / 100,
    totalNet: (gross - expenses) / 100,
    smsFees: smsFees * per1000,
    channelFees: channelFees * per1000,
    coupons: coupons * per1000,
    gifts: gifts * per1000,
    ...Object.fromEntries(ids.map((id, i) => [id, allocation[i] / total])),
  }
}
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
function compare(scenario: Scenario) {
  const personal = scenario.groups.length > 1,
    n = personal ? contextualPairs : pairs
  const runs = Array.from({ length: n }, (_, i) => [
    trial(scenario, false, seed + i),
    trial(scenario, true, seed + i),
  ])
  const stats = Object.fromEntries(
    Object.keys(runs[0][0]).map((key) => {
      const a = runs.map((r) => (r[0] as Record<string, number>)[key])
      const b = runs.map((r) => (r[1] as Record<string, number>)[key])
      const diff = b.map((v, i) => v - a[i]),
        delta = mean(diff)
      const half =
        (personal ? 2.093 : 1.984) * Math.sqrt(mean(diff.map((v) => (v - delta) ** 2)) / (n - 1))
      return [key, { v200: mean(a), v201: mean(b), delta, interval95: [delta - half, delta + half] }]
    }),
  )
  return { ...scenario, n, netLift: stats.net.v200 > 0 ? stats.net.delta / stats.net.v200 : null, stats }
}
const results = Object.fromEntries(Object.entries(scenarios).map(([key, s]) => [key, compare(s)]))
for (const metric of Object.values(results.free.stats)) assert.equal(metric.delta, 0)
assert.equal(results.overprice.stats.net.v200, results.corrected.stats.net.v200)
for (const { stats } of Object.values(results))
  for (const version of ['v200', 'v201'] as const) {
    assert.ok(
      Math.abs(stats.totalGross[version] - stats.totalCost[version] - stats.totalNet[version]) < 1e-6,
    )
    assert.ok(
      Math.abs(
        stats.cost[version] -
          stats.smsFees[version] -
          stats.channelFees[version] -
          stats.coupons[version] -
          stats.gifts[version],
      ) < 1e-6,
    )
  }
console.log(
  JSON.stringify(
    { seed, pairs, contextualPairs, days, daily, probeRate, capCents, ids, results },
    null,
    2,
  ),
)
