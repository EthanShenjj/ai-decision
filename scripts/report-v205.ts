// Read completed pairs only. Fail on missing, duplicate or mismatched seeds.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import archive from '../docs/learning-v204.json'
import type { Pair } from './compare-v205'
import { mean, summarize } from './pay-trial'

const all: Pair[] = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
type Day = Pair['fixed']['daily'][number]
function budget(rows: Day[]) {
  const sum = (k: keyof Day) => rows.reduce((a, b) => a + b[k], 0)
  const count = sum('count')
  const base = sum('positiveBaseCents')
  return {
    count,
    averageBps: count ? sum('sumBps') / count : null,
    atCeiling: sum('atCeiling'),
    reduced: sum('reduced'),
    belowFloor: sum('belowFloor'),
    estimatedLossRate: base ? sum('costCents') / base : null,
    peakLoss: Math.max(...rows.map((r) => r.peakLoss)),
  }
}

function compare(name: Pair['name']) {
  const source = archive.results[name]
  const { n, firstSeed, days, daily, guard } = source
  const shock = 'shockIndex' in source ? source.shockIndex : undefined
  const pairs = all.filter((p) => p.name === name)
  assert.equal(pairs.length, n)
  pairs.forEach((p, i) => {
    assert.equal(p.seed, firstSeed + i)
    assert.equal(p.fixed.daily.length, days)
    assert.equal(p.dynamic.daily.length, days)
  })
  const affected = pairs.filter((p) => p.fixed.missed && p.dynamic.missed)
  function report(key: 'fixed' | 'dynamic') {
    const times = affected
      .map((p) => p[key].elapsed)
      .filter((t) => t >= 0)
      .sort((a, b) => a - b)
    const quantile = (f: number) => times[Math.ceil(f * affected.length) - 1] ?? null
    const runs = pairs.map((p) => p[key])
    const metrics = summarize(runs.map((r) => r.metrics)) as Pair[typeof key]['metrics']
    const recovery =
      shock == null
        ? undefined
        : {
            affected: affected.length,
            activeNextDay: affected.filter((p) => p[key].daily[shock + 1].active > 0).length,
            meanDays: times.length === affected.length && times.length ? mean(times) : null,
            medianDays: quantile(0.5),
            p90Days: quantile(0.9),
            within3Days: times.filter((t) => t <= 3).length,
            within7Days: times.filter((t) => t <= 7).length,
            censored: affected.length - times.length,
          }
    return {
      ...metrics,
      passed: runs.filter((r) => r.metrics.pass).length,
      recovery,
      checked: runs.flatMap((r) => r.daily).reduce((a, b) => a + b.count, 0),
      limits: budget(runs.flatMap((r) => r.daily.slice(shock ?? 0))),
      series: Array.from({ length: days }, (_, d) => {
        const rows = runs.map((r) => r.daily[d])
        return {
          day: d + 1,
          ...summarize(
            rows.map(({ paid, pass, net, sms, active }) => ({ paid, pass, net, sms, active })),
          ),
          ...budget(rows),
        }
      }),
    }
  }
  const fixed = report('fixed'),
    dynamic = report('dynamic')
  const old = source.limits['2000']
  for (const key of ['pass', 'dailyPass', 'periodPay', 'periodNet', 'pay', 'net'] as const) {
    assert.ok(Math.abs(old[key] - fixed[key]) < 1e-7, name + ' baseline mismatch: ' + key)
  }
  if (fixed.recovery && 'recovery' in old) {
    for (const key of ['affected', 'medianDays', 'p90Days', 'within7Days'] as const)
      assert.equal(fixed.recovery[key], old.recovery[key])
  }
  function paired(key: 'net' | 'periodNet' | 'periodPay' | 'dailyPass') {
    const diff = pairs.map((p) => p.dynamic.metrics[key] - p.fixed.metrics[key])
    const delta = mean(diff)
    const t = n === 20 ? 2.093 : 2.023
    const half = t * Math.sqrt(mean(diff.map((x) => (x - delta) ** 2)) / (n - 1))
    return {
      delta,
      ci95: [delta - half, delta + half],
      improved: diff.filter((x) => x > 1e-8).length,
      declined: diff.filter((x) => x < -1e-8).length,
    }
  }
  const recovered = affected.filter((p) => p.fixed.elapsed >= 0 && p.dynamic.elapsed >= 0)
  return {
    n,
    firstSeed,
    days,
    daily,
    shockIndex: shock,
    guard,
    fixed,
    dynamic,
    changes: {
      recovery:
        shock == null
          ? undefined
          : {
              pairedRecovered: recovered.length,
              faster: recovered.filter((p) => p.dynamic.elapsed < p.fixed.elapsed).length,
              same: recovered.filter((p) => p.dynamic.elapsed === p.fixed.elapsed).length,
              slower: recovered.filter((p) => p.dynamic.elapsed > p.fixed.elapsed).length,
            },
      pass: dynamic.pass - fixed.pass,
      gained: pairs.filter((p) => !p.fixed.metrics.pass && p.dynamic.metrics.pass).length,
      lost: pairs.filter((p) => p.fixed.metrics.pass && !p.dynamic.metrics.pass).length,
      dailyPass: paired('dailyPass'),
      periodPay: paired('periodPay'),
      net: paired('net'),
      periodNet: paired('periodNet'),
    },
  }
}

assert.equal(all.length, archive.results.stable.n + archive.results.drop.n)
const results = { stable: compare('stable'), drop: compare('drop') }
const output = { ceilingBps: 2000, probeRate: archive.probeRate, results }
const rounded = (_: string, v: unknown) => (typeof v === 'number' ? +v.toFixed(8) : v)
if (process.argv.includes('--sync-view')) {
  const file = 'docs/learning-v205.html'
  const html = readFileSync(file, 'utf8')
  const slot = /(<script id="experiment" type="application\/json">)[^<]*(<\/script>)/
  assert.ok(slot.test(html))
  writeFileSync(
    file,
    html.replace(slot, (_, start, end) => start + JSON.stringify(output, rounded) + end),
  )
}
console.log(JSON.stringify(output, rounded, 2))
