import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import archive from '../docs/learning-v208.json'
import type { Pair } from './compare-v209'
import { paired, reportVersion, writeReport } from './pay-report'

// An experiment acceptance criterion, not a runtime loss cap.
const threshold = 0.1327
const rows: Pair[] = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

function compare(name: Pair['name']) {
  const source = archive.results[name]
  const { n, firstSeed, days, daily, guard } = source
  const shock = 'shockIndex' in source ? source.shockIndex : undefined
  const pairs = rows.filter((p) => p.name === name)
  assert.equal(pairs.length, n)
  pairs.forEach((p, i) => {
    assert.equal(p.seed, firstSeed + i)
    assert.equal(p.recent.length, days)
    for (const run of [p.v208, p.v209]) {
      assert.equal(run.daily.length, days)
      for (const day of run.daily) {
        assert.ok(day.peakLoss <= archive.ceilingBps / 10000 + 1e-8)
        assert.ok(day.shocks <= day.atCeiling && day.atCeiling <= day.count && day.count <= daily)
      }
    }
  })
  const affected = pairs.filter((p) => p.v208.missed && p.v209.missed)
  const report = (k: 'v208' | 'v209') =>
    reportVersion(
      pairs.map((p) => p[k]),
      affected.map((p) => p[k]),
      source,
      shock,
    )
  const v208 = report('v208'),
    v209 = report('v209')
  // Reject a changed historical baseline, including the daily trajectories.
  const rounded = JSON.parse(JSON.stringify(v208, (_, v) => (typeof v === 'number' ? +v.toFixed(8) : v)))
  assert.deepEqual(rounded, source.v208)
  const change = (k: 'net' | 'periodNet' | 'pass' | 'dailyPass' | 'periodPay') =>
    paired(pairs.map((p) => p.v209.metrics[k] - p.v208.metrics[k]))
  const net = change('net')
  // Per-period losses are relative to each evolving model's own
  // counterfactual. Keep these distinct from the realized paired delta.
  function costComparison(start: number) {
    const measure = (key: 'v208' | 'v209') => {
      const samples = pairs.map((p) => {
        const days = p[key].daily.slice(start)
        return {
          cost: days.reduce((s, d) => s + d.costCents, 0) / 100,
          base: days.reduce((s, d) => s + d.positiveBaseCents, 0) / 100,
          count: days.reduce((s, d) => s + d.count, 0),
        }
      })
      const meanCost = samples.reduce((s, d) => s + d.cost, 0) / n
      const positiveBase = samples.reduce((s, d) => s + d.base, 0) / n
      const meanCorrections = samples.reduce((s, d) => s + d.count, 0) / n
      assert.ok(positiveBase > 0)
      const lossRate = meanCost / positiveBase
      return { samples, totals: { meanCost, positiveBase, meanCorrections, lossRate } }
    }
    const a = measure('v208'),
      b = measure('v209')
    // Linearize the ratio of sums by seed, preserving the pairing and
    // the covariance between forecast cost and positive baseline.
    const influence = (r: typeof a, i: number) =>
      (r.samples[i].cost - r.totals.lossRate * r.samples[i].base) / r.totals.positiveBase
    const delta = b.totals.lossRate - a.totals.lossRate
    return {
      firstDay: start + 1,
      v208: a.totals,
      v209: b.totals,
      // The uncertainty in an absolute rate can be much larger than
      // uncertainty in the paired change with a shared order stream.
      v209RateInterval: paired(pairs.map((_, i) => b.totals.lossRate + influence(b, i))).ci95,
      lossRateChange: paired(pairs.map((_, i) => delta + influence(b, i) - influence(a, i))),
      costChange: paired(pairs.map((_, i) => b.samples[i].cost - a.samples[i].cost)),
      v209AtV208Base: b.totals.meanCost / a.totals.positiveBase,
    }
  }
  const estimatedCost = costComparison(shock ?? 0)
  for (const key of ['v208', 'v209'] as const)
    assert.ok(
      Math.abs(estimatedCost[key].lossRate - (key === 'v208' ? v208 : v209).window.lossShare!) < 1e-9,
    )
  const series = Array.from({ length: days }, (_, i) => {
    const r = pairs.map((p) => p.recent[i])
    const count = r.reduce((a, b) => a + b.count, 0)
    return {
      day: i + 1,
      count,
      projectedSaving: r.reduce((a, b) => a + b.savedCents, 0) / 100 / n,
      meanReduction: count ? r.reduce((a, b) => a + b.margin, 0) / count : 0,
      actualNetDelta: v209.series[i].net - v208.series[i].net,
    }
  })
  const changed = pairs.filter((p) => p.recent.some((d) => d.count > 0))
  return {
    firstSeed,
    n,
    daily,
    days,
    guard,
    shockIndex: shock,
    v208,
    v209,
    changes: {
      net,
      periodNet: change('periodNet'),
      dailyPass: change('dailyPass'),
      periodPay: change('periodPay'),
      pass: v209.pass - v208.pass,
      gained: pairs.filter((p) => p.v209.metrics.pass && !p.v208.metrics.pass).length,
      lost: pairs.filter((p) => !p.v209.metrics.pass && p.v208.metrics.pass).length,
      recovery:
        shock == null
          ? undefined
          : {
              same: affected.filter((p) => p.v208.elapsed === p.v209.elapsed).length,
              differences: affected
                .filter((p) => p.v208.elapsed !== p.v209.elapsed)
                .map((p) => ({ seed: p.seed, before: p.v208.elapsed, after: p.v209.elapsed })),
            },
      netUp: pairs.filter((p) => p.v209.metrics.net > p.v208.metrics.net).length,
      netDown: pairs.filter((p) => p.v209.metrics.net < p.v208.metrics.net).length,
    },
    targetCheck:
      shock == null
        ? undefined
        : {
            threshold,
            belowThreshold: estimatedCost.v209.lossRate < threshold,
            intervalBelowThreshold: estimatedCost.v209RateInterval[1] < threshold,
            belowAtFixedBase: estimatedCost.v209AtV208Base < threshold,
            fewerLosses: estimatedCost.v209.meanCost < estimatedCost.v208.meanCost,
            sameRecoveryTimes:
              affected.length === n && affected.every((p) => p.v208.elapsed === p.v209.elapsed),
            preservedPassRate: v209.pass >= v208.pass,
            preservedDailyPassRate: v209.dailyPass + 1e-12 >= v208.dailyPass,
          },
    estimatedCost,
    fullCost: costComparison(0),
    savings: {
      groups: changed.length,
      count: series.reduce((s, d) => s + d.count, 0),
      projectedSaving: series.reduce((s, d) => s + d.projectedSaving, 0),
      series,
    },
    // In the stable experiment there is no true shock. The denominator
    // includes every group-day, even when no correction was needed.
    falseAlarms:
      shock == null
        ? {
            days: n * days,
            v208: v208.window.shockDays / (n * days),
            v209: v209.window.shockDays / (n * days),
          }
        : undefined,
  }
}
const results = { drop: compare('drop'), stable: compare('stable'), holdout: compare('holdout') }
assert.equal(rows.length, results.drop.n + results.stable.n + results.holdout.n)
writeReport('docs/learning-v209.html', {
  ceilingBps: archive.ceilingBps,
  probeRate: archive.probeRate,
  results,
})
