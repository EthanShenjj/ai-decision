// Paired replay. No Hermes calls, external data or persistent store.
import assert from 'node:assert/strict'
import {
  hour,
  schema,
  template,
  modelWindow,
  initialWindow,
  attributionEnd,
  type Policy,
} from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { inWindow } from '../lib/feedback'
import { probeChoice, probeRate } from '../lib/drift'
import { reliability, type ExecutionCounts } from '../lib/reliability'
import { matureCutoff, timeWeight } from '../lib/learning'

const ids = ['email', 'push', 'in_app', 'no_action']
const windows = [72, 24, 6, 72],
  start = Date.UTC(2026, 5, 1) - 8 * hour
const firstSeed = 20340101,
  repeats = 100,
  days = 14,
  batchSize = 250,
  auditSize = 100000
const clean = {
  rates: [0.15, 0.22, 0.12, 0],
  loss: [0, 0, 0, 0],
  delay: [0, 0, 0, 0],
  lag: 0,
  missing: 0,
}
const scenarios = {
  clean,
  failure: { ...clean, loss: [0.02, 0.55, 0.02, 0] },
  delay: { ...clean, delay: [0, 18, 0, 0] },
  lateReceipt: { ...clean, lag: 48 },
  mixed: {
    ...clean,
    rates: [0.14, 0.23, 0.19, 0],
    loss: [0.02, 0.5, 0.03, 0],
    delay: [6, 12, 4, 0],
    lag: 6,
  },
  missing: { ...clean, missing: 0.2 },
  failureMissing: { ...clean, loss: [0.02, 0.55, 0.02, 0], missing: 0.2 },
}
type Scenario = typeof clean
function policy(tracked: boolean) {
  return schema.parse({
    ...template,
    algorithm: 'thompson',
    features: [],
    learning: 'recent',
    hours: 72,
    monitor: { pair: ['email', 'push'], candidates: ids, dailyLimit: 10000 },
    actions: ids.map((id, i) => ({
      id,
      name: id,
      condition: '',
      attributionHours: windows[i],
      ...(tracked && i !== 3 ? { attributionFrom: 'delivered' } : {}),
    })),
  })
}
// The generator has the true causal label. The policy sees only timestamped
// events within its own window, and receipts after their arrival.
function outcome(s: Scenario, i: number, rng: () => number) {
  const failed = rng() < s.loss[i],
    missing = rng() < s.missing && i !== 3
  const u = rng(),
    t = rng(),
    noise = rng()
  const truth = !failed && u < s.rates[i]
  const w = windows[i],
    delay = s.delay[i]
  // Background event among non-responders, or another event before delivery.
  // As in the V1.3.0 experiment, 5% of causal responses spill into the next 24 h.
  const response = t < 0.95 ? (w * t) / 0.95 : w + ((t - 0.95) * 24) / 0.05
  const event = truth
    ? delay + response
    : u < (failed ? 0 : s.rates[i]) + 0.04
      ? (failed ? 0 : delay) + w * t
      : Infinity
  const before = !failed && delay > 0 && noise < 0.03 ? (delay * noise) / 0.03 : Infinity
  return { truth, failed, missing, event, before }
}
function interval(p: Policy, i: number, at: number, delay: number) {
  const d = { at, ...initialWindow(p, ids[i], at) }
  if (!d.attributionFrom) return d
  const delivered = at + delay * hour
  return {
    ...d,
    delivery: 'delivered',
    end: attributionEnd(p, ids[i], delivered),
    executions: [{ delivery: 'delivered' as const, at: delivered, received: delivered }],
  }
}
function hit(d: ReturnType<typeof interval>, o: ReturnType<typeof outcome>) {
  return inWindow(d, d.at + o.event * hour) || inWindow(d, d.at + o.before * hour)
}
function audit(s: Scenario, p: Policy, tracked: boolean) {
  return Object.fromEntries(
    ids.slice(0, 3).map((id, i) => {
      const rng = random(0x71238 + i),
        d = interval(p, i, start, s.delay[i])
      let tp = 0,
        fp = 0,
        tn = 0,
        fn = 0,
        unresolved = 0,
        falseOnFailed = 0
      for (let k = 0; k < auditSize; k++) {
        const o = outcome(s, i, rng)
        if (tracked && o.missing) unresolved++
        // Count a missing positive as a miss, never silently drop pending users.
        const positive = !(tracked && (o.failed || o.missing)) && hit(d, o)
        if (positive && o.failed) falseOnFailed++
        if (o.truth) positive ? tp++ : fn++
        else positive ? fp++ : tn++
      }
      return [
        id,
        {
          tp,
          fp,
          tn,
          fn,
          unresolved,
          falseOnFailed,
          accuracy: (100 * (tp + tn)) / auditSize,
          precision: (100 * tp) / (tp + fp),
          recall: (100 * tp) / (tp + fn),
        },
      ]
    }),
  )
}
function run(s: Scenario, p: Policy, tracked: boolean, seed: number) {
  const choice = random(seed),
    rng = random(seed ^ 0xe12513),
    probe = random(seed ^ 0x92b145)
  const rates = s.rates.map((r, i) => r * (1 - s.loss[i])),
    best = Math.max(...rates)
  function cohort(i: number, at: number) {
    const d = interval(p, i, at, s.delay[i])
    const lag = i === 3 ? 0 : s.lag * hour
    return {
      i,
      d,
      successAt: at + s.delay[i] * hour + lag,
      failedAt: at + lag,
      n: 0,
      failed: 0,
      confirmed: 0,
      hits: 0,
      failedHits: 0,
      confirmedHits: 0,
    }
  }
  const history: ReturnType<typeof cohort>[] = []
  const counts = ids.map(() => 0)
  let expected = 0,
    observed = 0,
    failures = 0,
    optimal = 0
  const series: Record<string, number>[] = []
  for (let b = 0; b < days * 4; b++) {
    const at = start + b * 6 * hour
    const cutoff = matureCutoff(at, modelWindow(p)),
      weight = (t: number) => timeWeight(t, cutoff)
    const stats: ExecutionCounts[] = []
    const cells = ids.map(() => ({ wins: 0, losses: 0 }))
    for (const h of history) {
      const { i, d } = h
      const failed = h.failedAt <= at ? h.failed : 0
      const confirmed = h.successAt <= at ? h.confirmed : 0
      if (tracked && i !== 3)
        stats.push({ action: ids[i], at: d.at, failed, confirmed, pending: h.n - confirmed - failed })
      if (d.end > at) continue
      // V1.3.0 also gets the old failed/blocked observation and removes
      // those rows once notified. It does not shift the window or the draw.
      const n = tracked ? confirmed : h.n - failed
      const wins = tracked
        ? h.successAt <= at
          ? h.confirmedHits
          : 0
        : h.hits - (h.failedAt <= at ? h.failedHits : 0)
      const w = weight(d.at)
      cells[i].wins += wins * w
      cells[i].losses += (n - wins) * w
    }
    const samples: Observation[] = []
    cells.forEach(({ wins, losses }, i) => {
      const row = { action: ids[i], features: {}, fold: false }
      if (wins) samples.push({ ...row, value: 1, weight: wins })
      if (losses) samples.push({ ...row, value: 0, weight: losses })
    })
    const model = {
      id: 'M' + b,
      ...fitModel(p, samples),
      reliability: tracked ? reliability(stats, at, weight) : undefined,
    }
    const buckets = ids.map((_, i) => cohort(i, at))
    for (let k = 0; k < batchSize; k++) {
      const selected = choose(p, {}, model, Math.floor(choice() * 2 ** 32))
      const i = ids.indexOf(probeChoice(probe(), probe(), ids)?.action ?? selected.action)
      const h = buckets[i],
        o = outcome(s, i, rng),
        win = Number(hit(h.d, o))
      h.n++
      h.hits += win
      if (!o.missing) {
        if (o.failed) {
          h.failed++
          h.failedHits += win
        } else {
          h.confirmed++
          h.confirmedHits += win
        }
      }
      counts[i]++
      optimal += Number(rates[i] === best)
      expected += rates[i]
      observed += Number(o.truth)
      failures += Number(o.failed)
    }
    history.push(...buckets)
    const day = (b + 1) / 4
    if ([1, 3, 7, 14].includes(day)) {
      const n = batchSize * (b + 1)
      series.push({
        expected: (100 * expected) / n,
        observed: (100 * observed) / n,
        best: (100 * optimal) / n,
        failedPer1000: (1000 * failures) / n,
        regretPer1000: 1000 * (best - expected / n),
        ...Object.fromEntries(ids.map((id, i) => [id, (100 * counts[i]) / n])),
      })
    }
  }
  return series
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
function compare(s: Scenario) {
  const [a, b] = [false, true].map((tracked) => {
    const p = policy(tracked)
    return {
      audit: audit(s, p, tracked),
      runs: Array.from({ length: repeats }, (_, i) => run(s, p, tracked, firstSeed + i)),
    }
  })
  if (s === clean) assert.deepEqual(b, a)
  return {
    assumptions: s,
    audit: { v130: a.audit, v131: b.audit },
    cumulative: Object.fromEntries(
      [1, 3, 7, 14].map((d, j) => [
        d,
        Object.fromEntries(
          Object.keys(a.runs[0][j]).map((k) => {
            const x = a.runs.map((r) => r[j][k]),
              y = b.runs.map((r) => r[j][k])
            const diff = y.map((v, i) => v - x[i]),
              delta = mean(diff)
            const h = 1.984 * Math.sqrt(mean(diff.map((v) => (v - delta) ** 2)) / (repeats - 1))
            return [k, { v130: mean(x), v131: mean(y), delta, ci95: [delta - h, delta + h] }]
          }),
        ),
      ]),
    ),
  }
}
console.log(
  JSON.stringify(
    {
      firstSeed,
      repeats,
      days,
      batchSize,
      auditSize,
      ids,
      windows,
      probeRate,
      scenarios: Object.fromEntries(Object.entries(scenarios).map(([k, s]) => [k, compare(s)])),
    },
    (_, v) => (typeof v === 'number' ? Number(v.toFixed(6)) : v),
    2,
  ),
)
