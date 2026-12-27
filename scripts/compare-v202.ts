// Paired, closed-loop comparison. Use the published V2.0.1 environments
// and check that the production net-only policy still reproduces them.
import assert from 'node:assert/strict'
import { schema, template, revenueReward, type PayGuard, type CostRule } from '../lib/domain'
import { fitModel, choose, random, reserveProbes, type Observation } from '../lib/engine'
import { pricing, costFor } from '../lib/profit'
import { probeRate, probeChoice } from '../lib/drift'
import previous from '../docs/learning-v201.json'

const { ids, days, daily, capCents, seed, pairs, contextualPairs } = previous
const { fees, subsidies, aligned, smallTicket, contextual, avoid } = previous.results
assert.equal(probeRate, previous.probeRate)
type Arm = { rate: number; low: number; high: number }
type Scenario = { groups: Arm[][]; costs: CostRule[] }
const middle = {
  groups: [
    [
      { rate: 0.22, low: 10, high: 30 },
      { rate: 0.09, low: 110, high: 150 },
      { rate: 0.205, low: 30, high: 60 },
      { rate: 0.04, low: 30, high: 50 },
    ],
  ],
  costs: [
    { action: 'sms', smsCents: 5, couponCents: 200 },
    { action: 'email', channelCents: 3 },
    { action: 'push', channelCents: 1 },
  ],
}
const scenarios: Record<string, Scenario> = {
  fees: fees as Scenario,
  subsidies: subsidies as Scenario,
  middle,
  smallTicket,
  aligned: aligned as Scenario,
  contextual: contextual as Scenario,
  avoid: avoid as Scenario,
}
const main: PayGuard = { maxDropBps: 100 }
type Mode = 'pay' | 'net' | PayGuard
function trial(s: Scenario, mode: Mode, run: number) {
  const personal = s.groups.length > 1
  const cfg = typeof mode === 'object' ? mode : undefined
  const p = schema.parse({
    ...template,
    algorithm: personal ? 'contextual' : 'thompson',
    revenue: mode === 'pay' ? undefined : { capCents, costs: s.costs, payGuard: cfg },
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
  const prices = ids.map((id) => pricing({ ...p, revenue: { capCents, costs: s.costs } }, id))
  const groups = s.groups.map((arms, g) => {
    const nets = arms.map(
      (a, i) => a.rate * (a.low + a.high) * 50 - costFor(prices[i], 1, a.rate).totalCents,
    )
    const maxPay = Math.max(...arms.map((a) => a.rate))
    return {
      arms,
      nets,
      maxNet: Math.max(...nets),
      maxPay,
      features: personal ? { segment: g ? 'B' : 'A' } : {},
      counts: ids.map(() => [0, 0, 0]),
    }
  })
  let payers = 0,
    gross = 0,
    cost = 0,
    expected = 0,
    reference = 0,
    expectedNet = 0,
    bestPay = 0,
    bestNet = 0,
    assessed = 0,
    observed = 0,
    targetTotal = 0,
    planned = 0,
    changed = 0,
    infeasible = 0,
    mixed = 0,
    probed = 0,
    late = 0,
    lateExpected = 0,
    lateReference = 0,
    lateNet = 0
  const traffic = ids.map(() => 0)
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
            value: mode === 'pay' ? Number(amount > 0) : revenueReward(amount, capCents),
          })
        }),
      )
    const model = { id: 'M' + d, ...fitModel(p, rows) }
    for (let k = 0; k < daily; k++) {
      const g = groups[Math.floor(rng() * groups.length)]
      let e = choose(p, g.features, model, Math.floor(policy() * 2 ** 32))
      if (cfg) e = reserveProbes(p, e, probeRate)
      const sample = probeChoice(probe(), probe(), ids)
      const i = ids.indexOf(sample?.action ?? e.action)
      const a = g.arms[i],
        paid = rng() < a.rate,
        high = rng() < 0.5
      rng() // Keep the same redemption stream as V2.0.1 (100% redemption).
      const amount = paid ? (high ? a.high : a.low) * 100 : 0
      const bill = costFor(prices[i], 1, Number(paid)).totalCents
      g.counts[i][!paid ? 0 : high ? 2 : 1]++
      traffic[i]++
      if (sample) probed++
      const plan = e.payPlan
      if (cfg && (plan || cfg.referenceBps != null)) {
        assessed++
        observed += Number(paid)
        targetTotal += plan?.floorRate ?? (cfg.referenceBps! - cfg.maxDropBps) / 10000
      }
      if (plan) {
        planned++
        if (plan.infeasible) infeasible++
        else assert.ok(plan.planRate + 1e-12 >= plan.floorRate)
        if (plan.mix.length === 2) mixed++
        if (!sample && plan.netAction !== e.action) changed++
      }
      payers += Number(paid)
      gross += amount
      cost += bill
      expected += a.rate
      reference += g.maxPay
      expectedNet += g.nets[i]
      bestNet += Number(g.nets[i] === g.maxNet)
      bestPay += Number(a.rate === g.maxPay)
      if (d >= days - 7) {
        late += Number(paid)
        lateExpected += a.rate
        lateReference += g.maxPay
        lateNet += amount - bill
      }
    }
  }
  const n = days * daily
  return {
    pay: payers / n,
    totalNet: (gross - cost) / 100,
    perThousand: ((gross - cost) * 10) / n,
    gross: gross / 100,
    cost: cost / 100,
    expectedPay: expected / n,
    expectedNet: expectedNet / 100,
    maxPay: reference / n,
    payOptimal: bestPay / n,
    netOptimal: bestNet / n,
    guardCoverage: assessed / n,
    guardPaid: assessed ? observed / assessed : 0,
    guardFloor: assessed ? targetTotal / assessed : 0,
    planned: planned / n,
    changed: changed / n,
    mixed: mixed / n,
    infeasible: infeasible / n,
    probe: probed / n,
    last7Pay: late / (7 * daily),
    last7Expected: lateExpected / (7 * daily),
    last7Max: lateReference / (7 * daily),
    last7PerThousand: (lateNet * 10) / (7 * daily),
    ...Object.fromEntries(ids.map((id, i) => [id, traffic[i] / n])),
  }
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
type Row = ReturnType<typeof trial>
function compare(name: string, s: Scenario, firstSeed = seed) {
  const n = s.groups.length > 1 ? contextualPairs : pairs
  const run = (mode: Mode) => Array.from({ length: n }, (_, i) => trial(s, mode, firstSeed + i))
  const pay = run('pay'),
    net = run('net')
  const summarize = (rows: Row[]) =>
    Object.fromEntries(
      (Object.keys(rows[0]) as (keyof Row)[]).map((k) => [k, mean(rows.map((r) => r[k]))]),
    )
  const netOnly = summarize(net)
  if (firstSeed === seed && name !== 'middle') {
    const { stats } = previous.results[name as keyof typeof previous.results]
    assert.ok(Math.abs(netOnly.pay - stats.conversion.v201) < 1e-10)
    assert.ok(Math.abs(netOnly.totalNet - stats.totalNet.v201) < 1e-6)
  }
  const diff = (a: Row[], b: Row[], key: keyof Row) => {
    const delta = b.map((r, i) => r[key] - a[i][key])
    const avg = mean(delta),
      se = Math.sqrt(mean(delta.map((d) => (d - avg) ** 2)) / (n - 1))
    const half = (n === 20 ? 2.093 : 1.984) * se
    return { delta: avg, ci95: [avg - half, avg + half] }
  }
  function evaluate(guard: PayGuard) {
    const rows = run(guard)
    function compliance(list: Row[]) {
      const pass = (criterion: (r: Row, i: number) => boolean) =>
        mean(list.map((r, i) => Number(criterion(r, i))))
      const floor = (v: number) =>
        (guard.referenceBps == null ? v : guard.referenceBps / 10000) - guard.maxDropBps / 10000 - 1e-10
      return {
        vsPayPolicy: pass((r, i) => r.pay >= floor(pay[i].pay)),
        vsOracle: pass((r) => r.pay >= floor(r.maxPay)),
        expectedVsOracle: pass((r) => r.expectedPay >= floor(r.maxPay)),
        last7VsOracle: pass((r) => r.last7Pay >= floor(r.last7Max)),
        last7ExpectedVsOracle: pass((r) => r.last7Expected >= floor(r.last7Max)),
      }
    }
    return {
      guard,
      observedGuard: {
        coverage: mean(rows.map((r) => r.guardCoverage)),
        paid: mean(rows.map((r) => r.guardPaid)),
        threshold: mean(rows.map((r) => r.guardFloor)),
        pass: mean(rows.map((r) => Number(r.guardCoverage > 0 && r.guardPaid + 1e-10 >= r.guardFloor))),
      },
      v202: summarize(rows),
      vs201: { pay: diff(net, rows, 'pay'), net: diff(net, rows, 'totalNet') },
      vsPayPolicy: { pay: diff(pay, rows, 'pay'), net: diff(pay, rows, 'totalNet') },
      compliance: { v201: compliance(net), v202: compliance(rows) },
    }
  }
  const extra: PayGuard[] =
    firstSeed === seed && name === 'subsidies'
      ? [
          { maxDropBps: 0 },
          { maxDropBps: 50 },
          { maxDropBps: 200 },
          { maxDropBps: 400 },
          { referenceBps: 1500, maxDropBps: 100 },
        ]
      : []
  return {
    n,
    groups: s.groups,
    costs: s.costs,
    payOnly: summarize(pay),
    v201: netOnly,
    ...evaluate(main),
    ...(extra.length > 0 && { sensitivity: extra.map(evaluate) }),
  }
}
const results = Object.fromEntries(Object.entries(scenarios).map(([k, s]) => [k, compare(k, s)]))
// A second seed range not used in development, with unchanged settings.
const holdoutSeed = seed + 10000
const holdout = Object.fromEntries(
  ['fees', 'subsidies', 'middle'].map((k) => [k, compare(k, scenarios[k], holdoutSeed)]),
)
console.log(
  JSON.stringify(
    { seed, days, daily, ids, capCents, probeRate, results, holdoutSeed, holdout },
    null,
    2,
  ),
)
