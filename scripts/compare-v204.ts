// Paired closed-loop runs. A local V2.0.2 counterfactual is available at
// routing time. Separate realized V2.0.2/V2.0.3 trajectories are evaluation only.
import assert from 'node:assert/strict'
import previous from '../docs/learning-v203.json'
import { probeRate } from '../lib/drift'
import { mean, summarize, trial, type Scenario } from './pay-trial'

const smoke = process.argv.includes('--smoke')
// Separate seed range for the final comparison of the candidate limits.
const confirm = process.argv.includes('--confirm')
const caps = confirm ? [1500, 1800, 2000, 2500] : [0, 300, 500, 800, 1000, 1200, 1500, 1800, 2000, 2500]
const modes = ['v202', 'v203', ...caps.map(String)]
const scenarios = {
  drop: confirm
    ? { ...previous.results.drop, n: 100, firstSeed: previous.seed + 80000 }
    : previous.results.drop,
  stable: previous.results.stable,
  fees: previous.results.fees,
  subsidies: previous.results.subsidies,
  middle: previous.results.middle,
  contextual: previous.results.contextual,
  impossible: previous.results.impossible,
  holdout: previous.holdout.drop,
}
type Name = keyof typeof scenarios
const names: Name[] = confirm ? ['drop'] : (Object.keys(scenarios) as Name[])
assert.equal(probeRate, previous.probeRate)

function run(name: Name, mode: string) {
  const source = scenarios[name]
  const limit = caps.find((bps) => String(bps) === mode)
  const s: Scenario = {
    ...source,
    costs: source.costs as Scenario['costs'],
    guard: { ...source.guard, ...(limit != null && { maxCorrectionLossBps: limit }) },
    shock: 'shockIndex' in source ? source.shockIndex : undefined,
  }
  const start = s.shock ?? 0
  return Array.from({ length: smoke ? 2 : s.n }, (_, i) => {
    let checked = 0,
      corrected = 0,
      positiveBase = 0,
      loss = 0,
      peakLossRate = 0,
      substitutes = 0,
      reduced = 0,
      limitedBelowFloor = 0
    const { trace, metrics } = trial(s, mode !== 'v202', source.firstSeed + i, (p, d) => {
      if (!p?.correction || limit == null) return
      const c = p.lossLimit
      assert.ok(c && c.maxLossBps === limit)
      const positive = Math.max(0, c.baselineNetCents)
      const spent = Math.max(0, c.baselineNetCents - c.planNetCents)
      assert.ok(spent <= (positive * limit) / 10000 + 1e-7, 'expected loss exceeded budget')
      checked++
      if (d < start) return
      corrected++
      positiveBase += positive
      loss += spent
      if (positive > 0) peakLossRate = Math.max(peakLossRate, spent / positive)
      if (c.status === 'substitute') substitutes++
      if (c.status === 'reduced') {
        reduced++
        if (p.infeasible && c.requestedRate + 1e-12 >= p.floorRate) limitedBelowFloor++
      }
    })
    const period = trace.slice(start)
    const elapsed = period.findIndex((r, j) => j > 0 && r.pass && period[j - 1].pass)
    return {
      metrics,
      elapsed,
      missed: period[0].pass === 0,
      next: period[1].active > 0,
      cost: {
        checked,
        corrected,
        positiveBase,
        loss,
        peakLossRate,
        substitutes,
        reduced,
        limitedBelowFloor,
      },
      daily:
        name === 'drop'
          ? trace.map(({ paid, pass, net, sms, active }) => ({ paid, pass, net, sms, active }))
          : [],
    }
  })
}
type Runs = ReturnType<typeof run>
function compare(name: Name, variants: Record<string, Runs>) {
  const source = scenarios[name]
  const n = variants.v203.length
  const shock = 'shockIndex' in source ? source.shockIndex : undefined
  // Fix the recovery denominator across every cap. Include unrecovered
  // trials in the quantile denominator up to the end of follow-up.
  const affected = variants.v203
    .map((_, i) => i)
    .filter((i) => modes.every((k) => variants[k][i].missed))
  function recovery(runs: Runs) {
    if (shock == null) return
    const times = affected
      .map((i) => runs[i].elapsed)
      .filter((d) => d >= 0)
      .sort((a, b) => a - b)
    const q = (p: number) => times[Math.ceil(affected.length * p) - 1] ?? null
    return {
      affected: affected.length,
      activeNextDay: affected.filter((i) => runs[i].next).length,
      recovered: times.length,
      censored: affected.length - times.length,
      medianDays: q(0.5),
      p90Days: q(0.9),
      within3Days: times.filter((d) => d <= 3).length,
      within7Days: times.filter((d) => d <= 7).length,
    }
  }
  function report(mode: string) {
    const runs = variants[mode],
      metrics = summarize(runs.map((r) => r.metrics))
    if (!smoke && !confirm && (mode === 'v202' || mode === 'v203')) {
      const old = source[mode]
      for (const key of ['pay', 'net', 'pass', 'periodPay', 'periodNet', 'dailyPass'] as const) {
        assert.ok(Math.abs(old[key] - metrics[key]) < 1e-7, name + ' ' + mode + ' ' + key)
      }
    }
    const sum = (key: keyof Runs[number]['cost']) => runs.reduce((v, x) => v + x.cost[key], 0)
    const limit = caps.find((x) => String(x) === mode)
    const diff = (key: 'net' | 'periodNet' | 'periodPay' | 'dailyPass') => {
      const d = runs.map((r, i) => r.metrics[key] - variants.v203[i].metrics[key])
      const delta = mean(d),
        t = n === 20 ? 2.093 : n === 40 ? 2.023 : 1.984
      const half = t * Math.sqrt(mean(d.map((v) => (v - delta) ** 2)) / (n - 1))
      return { delta, ci95: smoke ? undefined : [delta - half, delta + half] }
    }
    const v202 = mean(variants.v202.map((r) => r.metrics.periodNet))
    const under = runs.map((r, i) => {
      const base = variants.v202[i].metrics.periodNet
      return r.metrics.periodNet + 1e-7 >= base - (Math.max(0, base) * (limit ?? 0)) / 10000
    })
    return {
      ...metrics,
      recovery: recovery(runs),
      changesVs203: {
        net: diff('net'),
        periodNet: diff('periodNet'),
        periodPay: diff('periodPay'),
        dailyPass: diff('dailyPass'),
      },
      realizedLossVs202: 1 - metrics.periodNet / v202,
      audit:
        limit == null
          ? undefined
          : {
              maxLossBps: limit,
              checked: sum('checked'),
              corrected: sum('corrected'),
              substitutes: sum('substitutes'),
              reduced: sum('reduced'),
              limitedBelowFloor: sum('limitedBelowFloor'),
              predictedLossRate: sum('positiveBase') ? sum('loss') / sum('positiveBase') : 0,
              peakLossRate: Math.max(...runs.map((r) => r.cost.peakLossRate)),
              realizedOver: n - under.filter(Boolean).length,
              jointPass: runs.filter((r, i) => under[i] && r.metrics.pass).length / n,
            },
      daily:
        name === 'drop'
          ? runs[0].daily.map((_, i) => summarize(runs.map((x) => x.daily[i])))
          : undefined,
    }
  }
  const { v202, v203, ...limits } = Object.fromEntries(modes.map((m) => [m, report(m)]))
  return {
    n,
    firstSeed: source.firstSeed,
    days: source.days,
    daily: source.daily,
    shockIndex: shock,
    guard: source.guard,
    v202,
    v203,
    limits,
  }
}

// Run one scenario and one policy at a time. Keep only this scenario's
// paired trajectories in memory, regardless of the machine's core count.
const results = Object.fromEntries(
  names.map((name) => {
    const runs = Object.fromEntries(modes.map((mode) => [mode, run(name, mode)]))
    const result = compare(name, runs)
    console.error('finished', name)
    return [name, result]
  }),
)
console.log(
  JSON.stringify(
    { caps, probeRate, results },
    (_, v) => (typeof v === 'number' ? Number(v.toFixed(8)) : v),
    2,
  ),
)
