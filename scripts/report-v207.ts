import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import archive from '../docs/learning-v206.json'
import type { Pair } from './compare-v207'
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
    assert.equal(p.recovery.length, days)
    for (const run of [p.v206, p.v207]) {
      assert.equal(run.daily.length, days)
      for (const day of run.daily) {
        assert.ok(day.peakLoss <= archive.ceilingBps / 10000 + 1e-8)
        assert.ok(day.shocks <= day.atCeiling && day.atCeiling <= day.count && day.count <= daily)
      }
    }
  })
  const affected = pairs.filter((p) => p.v206.missed && p.v207.missed)
  const report = (k: 'v206' | 'v207') =>
    reportVersion(
      pairs.map((p) => p[k]),
      affected.map((p) => p[k]),
      source,
      shock,
    )
  const v206 = report('v206'),
    v207 = report('v207')
  // Reject a changed historical baseline, including the daily trajectories.
  const rounded = JSON.parse(JSON.stringify(v206, (_, v) => (typeof v === 'number' ? +v.toFixed(8) : v)))
  assert.deepEqual(rounded, source.v206)
  const change = (k: 'net' | 'periodNet' | 'pass' | 'dailyPass' | 'periodPay') =>
    paired(pairs.map((p) => p.v207.metrics[k] - p.v206.metrics[k]))
  const net = change('net')
  // Per-period losses are relative to each evolving model's own
  // counterfactual. Keep these distinct from the realized paired delta.
  function projectedLoss(key: 'v206' | 'v207') {
    const period = pairs.flatMap((p) => p[key].daily.slice(shock ?? 0))
    return {
      meanCost: period.reduce((s, d) => s + d.costCents, 0) / 100 / n,
      positiveBase: period.reduce((s, d) => s + d.positiveBaseCents, 0) / 100 / n,
      meanCorrections: period.reduce((s, d) => s + d.count, 0) / n,
    }
  }
  const series = Array.from({ length: days }, (_, i) => {
    const r = pairs.map((p) => p.recovery[i])
    const count = r.reduce((a, b) => a + b.count, 0)
    return {
      day: i + 1,
      count,
      projectedSaving: r.reduce((a, b) => a + b.savedCents, 0) / 100 / n,
      meanReduction: count ? r.reduce((a, b) => a + b.margin, 0) / count : 0,
      actualNetDelta: v207.series[i].net - v206.series[i].net,
    }
  })
  const changed = pairs.filter((p) => p.recovery.some((d) => d.count > 0))
  return {
    firstSeed,
    n,
    daily,
    days,
    guard,
    shockIndex: shock,
    v206,
    v207,
    changes: {
      net,
      periodNet: change('periodNet'),
      dailyPass: change('dailyPass'),
      periodPay: change('periodPay'),
      pass: v207.pass - v206.pass,
      gained: pairs.filter((p) => p.v207.metrics.pass && !p.v206.metrics.pass).length,
      lost: pairs.filter((p) => !p.v207.metrics.pass && p.v206.metrics.pass).length,
      recovery:
        shock == null
          ? undefined
          : {
              same: affected.filter((p) => p.v206.elapsed === p.v207.elapsed).length,
              differences: affected
                .filter((p) => p.v206.elapsed !== p.v207.elapsed)
                .map((p) => ({ seed: p.seed, before: p.v206.elapsed, after: p.v207.elapsed })),
            },
      netUp: pairs.filter((p) => p.v207.metrics.net > p.v206.metrics.net).length,
      netDown: pairs.filter((p) => p.v207.metrics.net < p.v206.metrics.net).length,
    },
    estimatedCost: { v206: projectedLoss('v206'), v207: projectedLoss('v207') },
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
            v206: v206.window.shockDays / (n * days),
            v207: v207.window.shockDays / (n * days),
          }
        : undefined,
  }
}
const results = { drop: compare('drop'), stable: compare('stable'), holdout: compare('holdout') }
assert.equal(rows.length, results.drop.n + results.stable.n + results.holdout.n)
writeReport('docs/learning-v207.html', {
  ceilingBps: archive.ceilingBps,
  probeRate: archive.probeRate,
  results,
})
