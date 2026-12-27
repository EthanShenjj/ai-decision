// Matched potential outcomes. Only selected and matured outcomes may enter
// either the bandit or the controller. Simulated truth is evaluator-only.
import assert from 'node:assert/strict'
import { type CostRule } from '../lib/domain'
import { trial, summarize, mean, type Scenario, type Trial } from './pay-trial'
import { probeRate } from '../lib/drift'
import previous from '../docs/learning-v202.json'

const { ids, capCents, seed } = previous
assert.equal(probeRate, previous.probeRate)
const smoke = process.argv.includes('--smoke')
const { fees, subsidies, middle, contextual, aligned, smallTicket, avoid } = previous.results
const scenarios: Record<string, Scenario> = {}
for (const [name, item] of Object.entries({
  fees,
  subsidies,
  middle,
  contextual,
  aligned,
  smallTicket,
  avoid,
})) {
  scenarios[name] = {
    groups: item.groups,
    costs: item.costs as CostRule[],
    guard: item.guard,
    n: item.n,
    days: 14,
    daily: 1000,
  }
}
const fixed = { maxDropBps: 100, referenceBps: 1600 }
const traffic: Scenario = {
  ...scenarios.subsidies,
  groups: [scenarios.subsidies.groups[0].map((a, i) => (i ? a : { ...a, rate: 0.2 }))],
  guard: fixed,
  n: 40,
  days: 21,
  daily: 5000,
}
scenarios.drop = { ...traffic, shock: 7, after: [0.16, 0.12, 0.13, 0.04] }
scenarios.stable = { ...traffic, n: 20 }
scenarios.margin = { ...scenarios.aligned, guard: fixed, n: 20 }
scenarios.impossible = { ...traffic, shock: 7, after: [0.1, 0.12, 0.13, 0.04], n: 20, daily: 1000 }
function compare(name: string, s: Scenario, firstSeed: number) {
  const n = smoke ? Math.min(6, s.n) : s.n
  console.error(name, n, firstSeed)
  const run = (enabled: boolean) => Array.from({ length: n }, (_, i) => trial(s, enabled, firstSeed + i))
  const a = run(false),
    b = run(true)
  const v202 = summarize(a.map((x) => x.metrics)),
    v203 = summarize(b.map((x) => x.metrics))
  if (!smoke && firstSeed === seed && name in previous.results) {
    const old = previous.results[name as keyof typeof previous.results]
    assert.ok(Math.abs(old.v202.pay - v202.pay) < 1e-10)
    assert.ok(Math.abs(old.v202.totalNet - v202.net) < 1e-5)
    assert.ok(Math.abs(old.observedGuard.pass - v202.pass) < 1e-10)
  }
  const difference = (key: keyof Trial['metrics']) => {
    const ds = b.map((r, i) => r.metrics[key] - a[i].metrics[key]),
      delta = mean(ds)
    const half =
      (n === 6 ? 2.571 : n === 20 ? 2.093 : n === 40 ? 2.023 : 1.984) *
      Math.sqrt(mean(ds.map((x) => (x - delta) ** 2)) / (n - 1))
    return { delta, ci95: [delta - half, delta + half] }
  }
  const daily = (runs: Trial[]) => runs[0].trace.map((_, i) => summarize(runs.map((x) => x.trace[i])))
  const shock = s.shock
  function recovery() {
    if (shock === undefined) return
    // Same affected pairs in both denominators. Report censoring rather
    // than dropping trials that never confirmed two consecutive passes.
    const affected = a.map((_, i) => i).filter((i) => !a[i].trace[shock].pass && !b[i].trace[shock].pass)
    const measure = (list: Trial[]) => {
      const elapsed = affected.map((i) => {
        const t = list[i].trace.slice(shock)
        return t.findIndex((r, j) => j > 0 && r.pass && t[j - 1].pass)
      })
      const reached = elapsed.filter((d) => d >= 0).sort((x, y) => x - y)
      return {
        recovered: reached.length,
        censored: elapsed.length - reached.length,
        medianDays: reached[Math.ceil(affected.length * 0.5) - 1] ?? null,
        p90Days: reached[Math.ceil(affected.length * 0.9) - 1] ?? null,
        within3Days: reached.filter((d) => d <= 3).length,
        within7Days: reached.filter((d) => d <= 7).length,
      }
    }
    return {
      affected: affected.length,
      alreadyActive: affected.filter((i) => b[i].trace[shock].active > 0).length,
      activeNextDay: affected.filter((i) => b[i].trace[shock + 1].active > 0).length,
      v202: measure(a),
      v203: measure(b),
    }
  }
  return {
    n,
    firstSeed,
    guard: s.guard,
    days: s.days,
    daily: s.daily,
    groups: s.groups,
    costs: s.costs,
    shockIndex: shock,
    after: s.after,
    v202,
    v203,
    changes: {
      pay: difference('pay'),
      net: difference('net'),
      pass: {
        delta: v203.pass - v202.pass,
        rescued: a.filter((x, i) => !x.metrics.pass && b[i].metrics.pass).length,
        slipped: a.filter((x, i) => x.metrics.pass && !b[i].metrics.pass).length,
      },
      dailyPass: difference('dailyPass'),
      periodPay: difference('periodPay'),
      periodNet: difference('periodNet'),
    },
    recovery: recovery(),
    series: { v202: daily(a), v203: daily(b) },
  }
}
const results = Object.fromEntries(
  Object.entries(scenarios).map(([name, s]) => [name, compare(name, s, seed)]),
)
const holdoutSeed = seed + 30000
const holdout = smoke
  ? {}
  : Object.fromEntries(
      ['fees', 'subsidies', 'middle', 'drop'].map((name) => [
        name,
        compare(name, { ...scenarios[name], n: name === 'drop' ? 20 : 40 }, holdoutSeed),
      ]),
    )
console.log(
  JSON.stringify(
    { seed, capCents, probeRate, ids, results, holdoutSeed, holdout },
    (_, v) => (typeof v === 'number' ? Number(v.toFixed(8)) : v),
    2,
  ),
)
