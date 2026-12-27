// Compare the same seeds and keep censored recovery times in the denominator.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import archive from '../docs/learning-v205.json'
import settings from '../docs/learning-v203.json'
import type { Pair } from './compare-v206'
import { paired, reportVersion, writeReport } from './pay-report'

type Version = 'v205' | 'v206'
const rows: Pair[] = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

function compare(name: Pair['name']) {
  const source = name === 'holdout' ? settings.holdout.drop : archive.results[name]
  const { n, firstSeed, days, daily, guard } = source
  const shock = 'shockIndex' in source ? source.shockIndex : undefined
  const pairs = rows.filter((p) => p.name === name)
  assert.equal(pairs.length, n)
  pairs.forEach((p, i) => {
    assert.equal(p.seed, firstSeed + i)
    for (const run of [p.v205, p.v206]) {
      assert.equal(run.daily.length, days)
      for (const d of run.daily) {
        assert.ok(d.shocks <= d.atCeiling && d.atCeiling <= d.count && d.count <= daily)
        assert.ok(d.peakLoss <= archive.ceilingBps / 10000 + 1e-8)
      }
    }
  })
  const affected = pairs.filter((p) => p.v205.missed && p.v206.missed)
  const recovered = affected.filter((p) => p.v205.elapsed >= 0 && p.v206.elapsed >= 0)
  const report = (key: Version) =>
    reportVersion(
      pairs.map((p) => p[key]),
      affected.map((p) => p[key]),
      source,
      shock,
    )
  const v205 = report('v205'),
    v206 = report('v206')
  if (name !== 'holdout') {
    const old = archive.results[name].dynamic
    for (const k of ['pass', 'net', 'pay', 'periodPay', 'periodNet', 'dailyPass', 'active'] as const)
      assert.ok(Math.abs(v205[k] - old[k]) < 1e-7, name + ' V2.0.5 mismatch ' + k)
    assert.equal(old.checked, v205.checked)
    for (const [i, d] of old.series.entries()) {
      const replay = v205.series[i]
      for (const k of ['paid', 'net', 'pass', 'averageBps', 'atCeiling', 'belowFloor'] as const)
        assert.ok(
          d[k] === replay[k] || (d[k] != null && replay[k] != null && Math.abs(d[k] - replay[k]) < 1e-7),
          name + ' day ' + d.day + ' ' + k,
        )
    }
    if ('recovery' in old)
      for (const k of ['affected', 'medianDays', 'p90Days', 'within3Days', 'meanDays'] as const)
        assert.equal(v205.recovery?.[k], old.recovery[k])
  }
  const change = (k: 'net' | 'dailyPass' | 'periodPay' | 'periodNet') =>
    paired(pairs.map((p) => p.v206.metrics[k] - p.v205.metrics[k]))
  return {
    firstSeed,
    n,
    daily,
    days,
    guard,
    shockIndex: shock,
    v205,
    v206,
    changes: {
      pass: v206.pass - v205.pass,
      gained: pairs.filter((p) => p.v206.metrics.pass && !p.v205.metrics.pass).length,
      lost: pairs.filter((p) => !p.v206.metrics.pass && p.v205.metrics.pass).length,
      periodPay: change('periodPay'),
      dailyPass: change('dailyPass'),
      periodNet: change('periodNet'),
      net: change('net'),
      recovery:
        shock == null
          ? undefined
          : {
              faster: recovered.filter((p) => p.v206.elapsed < p.v205.elapsed).length,
              same: recovered.filter((p) => p.v206.elapsed === p.v205.elapsed).length,
              slower: recovered.filter((p) => p.v206.elapsed > p.v205.elapsed).length,
              differences: affected
                .map((p) => ({ seed: p.seed, before: p.v205.elapsed, after: p.v206.elapsed }))
                .filter((p) => p.before !== p.after),
            },
    },
  }
}
assert.equal(rows.length, archive.results.drop.n + archive.results.stable.n + settings.holdout.drop.n)
const output = {
  ceilingBps: archive.ceilingBps,
  probeRate: archive.probeRate,
  results: { drop: compare('drop'), stable: compare('stable'), holdout: compare('holdout') },
}
writeReport('docs/learning-v206.html', output)
