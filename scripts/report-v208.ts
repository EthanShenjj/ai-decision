import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import archive from '../docs/learning-v207.json'
import type { Pair } from './compare-v208'
import { paired, reportVersion, writeReport } from './pay-report'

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
    assert.equal(p.control.length, days)
    for (const run of [p.v207, p.v208]) {
      assert.equal(run.daily.length, days)
      for (const day of run.daily) {
        assert.ok(day.peakLoss <= archive.ceilingBps / 10000 + 1e-8)
        assert.ok(day.shocks <= day.atCeiling && day.atCeiling <= day.count && day.count <= daily)
      }
    }
  })
  const affected = pairs.filter((p) => p.v207.missed && p.v208.missed)
  const report = (k: 'v207' | 'v208') =>
    reportVersion(
      pairs.map((p) => p[k]),
      affected.map((p) => p[k]),
      source,
      shock,
    )
  const v207 = report('v207'),
    v208 = report('v208')
  // Reject a changed historical baseline, including the daily trajectories.
  const rounded = JSON.parse(JSON.stringify(v207, (_, v) => (typeof v === 'number' ? +v.toFixed(8) : v)))
  assert.deepEqual(rounded, source.v207)
  const change = (k: 'net' | 'periodNet' | 'pass' | 'dailyPass' | 'periodPay') =>
    paired(pairs.map((p) => p.v208.metrics[k] - p.v207.metrics[k]))
  const net = change('net')
  // Per-period losses are relative to each evolving model's own
  // counterfactual. Keep these distinct from the realized paired delta.
  function costComparison(start: number) {
    const measure = (key: 'v207' | 'v208') => {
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
    const a = measure('v207'),
      b = measure('v208')
    // Linearize the ratio of sums by seed, preserving the pairing and
    // the covariance between forecast cost and positive baseline.
    const influence = (r: typeof a, i: number) =>
      (r.samples[i].cost - r.totals.lossRate * r.samples[i].base) / r.totals.positiveBase
    const delta = b.totals.lossRate - a.totals.lossRate
    return {
      firstDay: start + 1,
      v207: a.totals,
      v208: b.totals,
      lossRateChange: paired(pairs.map((_, i) => delta + influence(b, i) - influence(a, i))),
      costChange: paired(pairs.map((_, i) => b.samples[i].cost - a.samples[i].cost)),
      v208AtV207Base: b.totals.meanCost / a.totals.positiveBase,
    }
  }
  const estimatedCost = costComparison(shock ?? 0)
  for (const key of ['v207', 'v208'] as const)
    assert.ok(
      Math.abs(estimatedCost[key].lossRate - (key === 'v207' ? v207 : v208).window.lossShare!) < 1e-9,
    )
  const series = Array.from({ length: days }, (_, i) => {
    const r = pairs.map((p) => p.control[i])
    const count = r.reduce((a, b) => a + b.count, 0)
    return {
      day: i + 1,
      count,
      projectedSaving: r.reduce((a, b) => a + b.savedCents, 0) / 100 / n,
      meanReduction: count ? r.reduce((a, b) => a + b.margin, 0) / count : 0,
      actualNetDelta: v208.series[i].net - v207.series[i].net,
    }
  })
  const changed = pairs.filter((p) => p.control.some((d) => d.count > 0))
  return {
    firstSeed,
    n,
    daily,
    days,
    guard,
    shockIndex: shock,
    v207,
    v208,
    changes: {
      net,
      periodNet: change('periodNet'),
      dailyPass: change('dailyPass'),
      periodPay: change('periodPay'),
      pass: v208.pass - v207.pass,
      gained: pairs.filter((p) => p.v208.metrics.pass && !p.v207.metrics.pass).length,
      lost: pairs.filter((p) => !p.v208.metrics.pass && p.v207.metrics.pass).length,
      recovery:
        shock == null
          ? undefined
          : {
              same: affected.filter((p) => p.v207.elapsed === p.v208.elapsed).length,
              differences: affected
                .filter((p) => p.v207.elapsed !== p.v208.elapsed)
                .map((p) => ({ seed: p.seed, before: p.v207.elapsed, after: p.v208.elapsed })),
            },
      netUp: pairs.filter((p) => p.v208.metrics.net > p.v207.metrics.net).length,
      netDown: pairs.filter((p) => p.v208.metrics.net < p.v207.metrics.net).length,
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
            v207: v207.window.shockDays / (n * days),
            v208: v208.window.shockDays / (n * days),
          }
        : undefined,
  }
}
const results = { drop: compare('drop'), stable: compare('stable'), holdout: compare('holdout') }
assert.equal(rows.length, results.drop.n + results.stable.n + results.holdout.n)
writeReport('docs/learning-v208.html', {
  ceilingBps: archive.ceilingBps,
  probeRate: archive.probeRate,
  results,
})
