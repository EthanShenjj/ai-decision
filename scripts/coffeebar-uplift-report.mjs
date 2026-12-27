// node scripts/coffeebar-uplift-report.mjs
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
const base = JSON.parse(read('../docs/coffeebar-uplift.json'))
const stress = JSON.parse(read('../docs/coffeebar-uplift-stress.json'))
const sum = (rows, fn) => rows.reduce((s, r) => s + fn(r), 0)

// Keep counts and cents as integers. Only embed enough data for the display.
function pack({ runs, summary, upliftVsStage, explore10VsStage, test, train, hours }) {
  assert.deepEqual([test, train, hours, runs.length], [20000, 80000, 72, 20])
  assert.deepEqual(
    runs.map((r) => r.seed),
    base.runs.map((r) => r.seed),
  )
  const totals = {}
  for (const [k, m] of Object.entries(summary.totals)) {
    for (const field of ['n', 'paid', 'contacted', 'grossCents', 'costCents', 'netCents']) {
      assert.equal(
        sum(runs, (r) => r.totals[k][field]),
        m[field],
      )
      assert.equal(
        sum(Object.values(summary.segments), (s) => s[k][field]),
        m[field],
      )
    }
    assert.equal(m.grossCents - m.costCents, m.netCents)
    assert.equal(m.netCents - summary.totals.none.netCents, m.incrementalCents)
    totals[k] = { paid: m.paid, net: m.netCents, cost: m.costCents, increment: m.incrementalCents }
  }
  const intervals = {}
  for (const [k, stats] of Object.entries({ uplift: upliftVsStage, explore10: explore10VsStage })) {
    const delta = runs.map((r) => r.totals[k].netCents - r.totals.stage.netCents)
    const mean = sum(delta, (n) => n) / delta.length
    const margin = 2.093024 * Math.sqrt(sum(delta, (n) => (n - mean) ** 2) / (20 * 19))
    assert.equal(mean, stats.meanDeltaCents)
    assert.ok(Math.abs(mean - margin - stats.ci95Cents[0]) < 1e-6)
    assert.ok(Math.abs(mean + margin - stats.ci95Cents[1]) < 1e-6)
    intervals[k] = stats.ci95Cents
  }
  return {
    totals,
    intervals,
    runs: runs.map(({ seed, totals: t }) => ({
      seed,
      stage: t.stage.netCents,
      uplift: t.uplift.netCents,
      explore10: t.explore10.netCents,
    })),
    groups: Object.entries(summary.segments).map(([name, t]) => {
      const delta = (k) => ({
        payers: t[k].paid - t.stage.paid,
        contacts: t[k].contacted - t.stage.contacted,
        net: t[k].netCents - t.stage.netCents,
      })
      return { name, n: t.stage.n, uplift: delta('uplift'), explore10: delta('explore10') }
    }),
  }
}
const data = [base, stress.higherBaselineWithSmsOptIn, stress.lowerBaselineWithSmsOptIn].map(pack)
const template = read('coffeebar-uplift-report.html')
assert.ok(template.includes('/*DATA*/null'))
const html = template.replace('/*DATA*/null', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
writeFileSync(new URL('../docs/coffeebar-uplift.html', import.meta.url), html)
