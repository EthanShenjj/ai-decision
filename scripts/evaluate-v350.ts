// Offline validation. No project reads, message sends, database writes or release actions.
import assert from 'node:assert/strict'
import { commercialPlan, commercialStatistics, type CommercialUser } from '../lib/commercial-statistics'

const trials = Number(process.argv[2] ?? 100)
assert.ok(
  Number.isInteger(trials) && trials >= 1 && trials <= 10_000,
  '请输入 1 到 10000 之间的模拟轮次',
)
const split = { ai: 45, manual: 45, holdout: 10 }
const sdCents = 50
const manualGapCents = 10,
  holdoutGapCents = 12
const planning = commercialPlan(split, sdCents, manualGapCents, holdoutGapCents)!
const plan = { minimum: planning.minimum, manualMarginCents: 2, holdoutMarginCents: 0 }
const seed = 350_1772
const costs = { ai: 2, manual: 1, holdout: 0 }
const arms = ['ai', 'manual', 'holdout'] as const

// Wilson score interval for repeated experiments, not the treatment effect.
function rate(hits: number, n: number) {
  if (!n) return null
  const p = hits / n,
    z = 1.95996398454
  const center = p + (z * z) / (2 * n),
    width = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  const divisor = 1 + (z * z) / n
  return {
    hits,
    n,
    rate: p,
    low: Math.max(0, (center - width) / divisor),
    high: Math.min(1, (center + width) / divisor),
  }
}

const scenes = [
  { name: 'no_effect', ai: 51 },
  { name: 'margin_boundary', ai: 53 },
  { name: 'target', ai: 63 },
  { name: 'harm', ai: 39 },
  { name: 'irrelevant_preferences', ai: 50 },
  { name: 'sparse', ai: 0.25 },
  { name: 'single_large_order', ai: 51 },
  { name: 'refund_reversal', ai: 63 },
]
const selected = process.argv[3]
assert.ok(!selected || scenes.some((s) => s.name === selected), '未知合成场景')
console.log(
  JSON.stringify({
    source: 'synthetic',
    scope: 'net-income inference at a single fixed horizon, no rollout',
    seed,
    trials,
    split,
    sdCents,
    manualGapCents,
    holdoutGapCents,
    plan,
    planning,
    planningReplicates: 10_000,
    bootstrapReplicates: 10_000,
    costs,
    simulatedAt: 'preregistered arm minimums, no user reuse, 100 cents per purchase before refund',
    acceptance: { falsePositiveMax: 0.05, targetPowerMin: 0.8, confidence: 0.95 },
  }),
)

function verdict(bounds: ReturnType<typeof rate>, target: number, min: boolean) {
  if (!bounds) return 'unavailable'
  if (min) return bounds.low >= target ? 'pass' : bounds.high < target ? 'fail' : 'more_trials_needed'
  return bounds.high <= target ? 'pass' : bounds.low > target ? 'fail' : 'more_trials_needed'
}

for (const scene of scenes.filter((s) => !selected || s.name === selected)) {
  const sparse = scene.name === 'sparse'
  const outlier = scene.name === 'single_large_order'
  const refund = scene.name === 'refund_reversal'
  const pct = { ai: scene.ai, manual: sparse ? 0.25 : 50, holdout: sparse ? 0.25 : 49 }
  const netPerOrder = { ai: refund ? 40 : 100, manual: 100, holdout: 100 }
  const expected = (arm: CommercialUser['arm']) => (pct[arm] * netPerOrder[arm]) / 100 - costs[arm]
  const counts = { positive: 0, negative: 0, inconclusive: 0, insufficient: 0 }
  let estimable = 0,
    covered = 0,
    loss = 0
  let state = seed
  // Paired scenarios use common potential draws and fixed assignment sizes.
  function uniform() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
  for (let run = 0; run < trials; run++) {
    const users: CommercialUser[] = []
    for (const arm of arms) {
      const noPay = { arm, stratum: 'all', revenueCents: 0, costCents: costs[arm] }
      const paid = { ...noPay, revenueCents: netPerOrder[arm] }
      for (let i = 0; i < plan.minimum[arm]; i++) users.push(uniform() * 100 < pct[arm] ? paid : noPay)
    }
    if (outlier) users[0] = { ...users[0], revenueCents: 1_000_000 }
    const report = commercialStatistics(users, plan)
    counts[report.status]++
    if (!outlier && report.comparisons.every((c) => c.interval)) {
      estimable++
      if (
        report.comparisons.every((c) => {
          const d = expected(c.left) - expected(c.right)
          return d >= c.interval!.low && d <= c.interval!.high
        })
      )
        covered++
    }
    const delta = report.comparisons[0].netCents!
    loss += Math.max(0, -delta) * plan.minimum.ai
  }
  const success = rate(counts.positive, trials)
  const target = scene.name === 'target'
  const jointCoverage = rate(covered, estimable)
  console.log(
    JSON.stringify({
      source: 'synthetic',
      scene: scene.name,
      paidPercent: pct,
      netPerOrderCents: netPerOrder,
      expectedNetDeltaPerUserCents: outlier
        ? null
        : {
            manual: expected('ai') - expected('manual'),
            holdout: expected('ai') - expected('holdout'),
          },
      counts,
      metric: target ? 'jointPower' : outlier ? 'stressPositiveRate' : 'falsePositiveRate',
      success,
      acceptance: verdict(success, target ? 0.8 : 0.05, target),
      simultaneousCoverageWhenEstimable: jointCoverage,
      averageObservedDownsideVsManualCents: loss / trials,
      assignedExpenseCents: arms.reduce((sum, a) => sum + plan.minimum[a] * costs[a], 0),
    }),
  )
}
