// Paired local replay with identical potential outcomes and different feedback labels.
import assert from 'node:assert/strict'
import { defaultCapCents, revenueReward, schema, template } from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { probeChoice, probeRate } from '../lib/drift'

const ids = ['push', 'email', 'in_app', 'no_action']
const days = 14,
  daily = 1000,
  seed = 20371001,
  pairs = 100,
  contextualPairs = 20
type Arm = { rate: number; low: number; high: number; highShare: number }
// Prices in yuan for readability. Every observed payment is stored as integer cents.
function arm(rate: number, low: number, high = low, highShare = 0.5): Arm {
  return { rate, low, high, highShare }
}
const none = arm(0.04, 30, 50)
const conflict = [arm(0.22, 10, 30), arm(0.12, 60, 140), arm(0.16, 32, 64), none]
const rare = [arm(0.22, 20, 40), arm(0.025, 400, 500), arm(0.16, 32, 64), none]
const outliers = [arm(0.22, 20, 5000, 0.01), ...conflict.slice(1)]
const scenarios = {
  equalTicket: [0.22, 0.12, 0.16, 0.04].map((rate) => arm(rate, 50)),
  equalMean: [0.22, 0.12, 0.16, 0.04].map((rate) => arm(rate, 25, 75)),
  moderate: [arm(0.18, 30, 70), arm(0.14, 50, 100), arm(0.12, 20, 70), none],
  conflict,
  equalRate: [arm(0.15, 15, 35), arm(0.15, 80, 140), arm(0.15, 40, 70), none],
  rare,
  outliers,
  outliersHighCap: outliers,
}
const segments = [conflict, [arm(0.22, 50, 90), arm(0.12, 20, 40), arm(0.16, 25, 65), none]]
const expected = (a: Arm) => a.rate * (a.low * (1 - a.highShare) + a.high * a.highShare)

function trial(groups: Arm[][], capCents: number | undefined, run: number) {
  const personal = groups.length > 1
  const p = schema.parse({
    ...template,
    algorithm: personal ? 'contextual' : 'thompson',
    revenue: capCents ? { capCents } : undefined,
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
  const cells = groups.map((arms, g) => ({
    arms,
    best: Math.max(...arms.map(expected)),
    features: personal ? { segment: g ? 'B' : 'A' } : {},
    counts: ids.map(() => [0, 0, 0]),
  }))
  let payers = 0,
    cents = 0,
    optimum = 0,
    predicted = 0,
    capped = 0,
    excessCents = 0
  const allocation = ids.map(() => 0)
  const early = ids.map(() => 0)
  for (let d = 0; d < days; d++) {
    const rows: Observation[] = []
    for (const cell of cells)
      cell.counts.forEach((counts, i) =>
        counts.forEach((weight, level) => {
          if (!weight) return
          const a = cell.arms[i]
          const payment = (level === 0 ? 0 : level === 1 ? a.low : a.high) * 100
          rows.push({
            action: ids[i],
            features: cell.features,
            fold: false,
            weight,
            value: capCents ? revenueReward(payment, capCents) : Number(payment > 0),
          })
        }),
      )
    // All executions succeed immediately. Only the preceding days have matured.
    const model = { id: 'M' + d, ...fitModel(p, rows) }
    for (let k = 0; k < daily; k++) {
      const group = cells[Math.floor(rng() * cells.length)]
      const selected = choose(p, group.features, model, Math.floor(policy() * 2 ** 32))
      const i = ids.indexOf(probeChoice(probes(), probes(), ids)?.action ?? selected.action)
      const a = group.arms[i]
      const converts = rng() < a.rate,
        expensive = rng() < a.highShare
      const amount = converts ? (expensive ? a.high : a.low) * 100 : 0
      group.counts[i][!converts ? 0 : expensive ? 2 : 1]++
      allocation[i]++
      if (d < 3) early[i]++
      payers += Number(converts)
      cents += amount
      predicted += expected(a)
      optimum += Number(expected(a) === group.best)
      capped += Number(amount > (capCents ?? Infinity))
      excessCents += Math.max(0, amount - (capCents ?? Infinity))
    }
  }
  const total = daily * days
  assert.equal(
    allocation.reduce((a, b) => a + b, 0),
    total,
  )
  return {
    conversion: payers / total,
    arppu: payers ? cents / 100 / payers : 0,
    gross: cents / 100,
    arpu: cents / 100 / total,
    perThousand: (cents * 10) / total,
    expectedArpu: predicted / total,
    optimal: optimum / total,
    capped: capped / total,
    excessShare: cents ? excessCents / cents : 0,
    ...Object.fromEntries(ids.map((id, i) => [id, allocation[i] / total])),
    ...Object.fromEntries(ids.map((id, i) => ['first3_' + id, early[i] / (3 * daily)])),
  }
}
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
function compare(groups: Arm[][], capCents = defaultCapCents) {
  const personal = groups.length > 1,
    n = personal ? contextualPairs : pairs
  const runs = Array.from({ length: n }, (_, i) => [
    trial(groups, undefined, seed + i),
    trial(groups, capCents, seed + i),
  ])
  const stats = Object.fromEntries(
    Object.keys(runs[0][0]).map((key) => {
      const a = runs.map((r) => (r[0] as Record<string, number>)[key])
      const b = runs.map((r) => (r[1] as Record<string, number>)[key])
      const diff = b.map((v, i) => v - a[i]),
        delta = mean(diff)
      const half =
        (personal ? 2.093 : 1.984) * Math.sqrt(mean(diff.map((v) => (v - delta) ** 2)) / (n - 1))
      return [key, { v132: mean(a), v200: mean(b), delta, interval95: [delta - half, delta + half] }]
    }),
  )
  return {
    groups,
    capCents,
    oracleArpu: mean(groups.map((g) => Math.max(...g.map(expected)))),
    grossLift: stats.gross.delta / stats.gross.v132,
    stats,
  }
}
const global = Object.fromEntries(
  Object.entries(scenarios).map(([name, arms]) => [
    name,
    compare([arms], name === 'outliersHighCap' ? 600000 : defaultCapCents),
  ]),
)
assert.deepEqual(global.outliers.stats.gross.v132, global.outliersHighCap.stats.gross.v132)
assert.equal(global.equalTicket.stats.gross.delta, 0)
const contextual = compare(segments)
console.log(
  JSON.stringify(
    { seed, pairs, contextualPairs, days, daily, probeRate, ids, global, contextual },
    null,
    2,
  ),
)
