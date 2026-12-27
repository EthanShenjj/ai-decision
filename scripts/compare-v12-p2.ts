// Local, paired closed-loop experiment. No DB, external calls or scheduled jobs.
import assert from 'node:assert/strict'
import {
  activeBoost,
  advanceAdaptation,
  decayWeight,
  explorationRate,
  type Adaptation,
} from '../lib/adaptation'
import { day, hour } from '../lib/domain'
import { detect, probeChoice, probeRate, wilson, type Observation } from '../lib/drift'
import { random, thompsonDraw, train, type Sample } from '../lib/engine'
import { matureCutoff } from '../lib/learning'

const start = Date.UTC(2026, 0, 1) - 8 * hour,
  hours = 72,
  firstSeed = 20310201,
  repeats = 100
const ids = ['webhook', 'email', 'in_app', 'no_action'],
  prices = [1, 2, 1, 0],
  pair = ids.slice(1, 3)
const initial = [0.1, 0.22, 0.12, 0.06],
  reversed = [0.1, 0.12, 0.22, 0.06]
type Version = 'v11' | 'p0' | 'p1' | 'p2'
type Scenario = 'boundary' | 'midweek' | 'stable' | 'weekend' | 'equal'
type Batch = {
  at: number
  samples: Sample[]
  loss: number
  expected: number
  probes: number
  extra: number
  offBest: number
  probeLoss: number
  fees: number
  totalFees: number
}
type Run = { batches: Batch[]; rows: Observation[]; adapt: Adaptation }
function fresh(): Run {
  return { batches: [], rows: [], adapt: { periods: [] } }
}
function fork(r: Run): Run {
  return { batches: r.batches.slice(), rows: r.rows.slice(), adapt: structuredClone(r.adapt) }
}
function rates(name: Scenario, d: number) {
  if (name === 'equal') return [0.16, 0.16, 0.16, 0.16]
  if (name === 'weekend' && (d + 3) % 7 >= 5) return initial.map((p) => p - 0.05)
  if ((name === 'boundary' && d >= 28) || (name === 'midweek' && d >= 31)) return reversed
  return initial
}

// Skip drawing only if the probability that ANY other arm wins is bounded
// by 6e-14 per decision. Chernoff on the ratio of two independent Gammas.
function certainWinner(a: number[], b: number[]) {
  const means = a.map((x, i) => x / (x + b[i]))
  const top = means.indexOf(Math.max(...means))
  function logTail(i: number, q: number) {
    return a[i] * Math.log(q / means[i]) + b[i] * Math.log((1 - q) / (1 - means[i]))
  }
  for (let i = 0; i < a.length; i++) {
    if (i === top) continue
    const q = (means[i] + means[top]) / 2
    if (Math.max(logTail(i, q), logTail(top, q)) > Math.log(1e-14)) return -1
  }
  return top
}

function batch(r: Run, version: Version, seed: number, size: number, d: number, truth: number[]) {
  const at = start + d * day,
    cutoff = matureCutoff(at, hours)
  const samples: Sample[] = []
  for (const old of r.batches) {
    if (old.at + hours * hour > at) continue
    const weight =
      version === 'v11' ? 1 : decayWeight(old.at, cutoff, version === 'p2' ? r.adapt.periods : [])
    for (const s of old.samples) samples.push({ ...s, weight: s.weight! * weight })
  }
  const params = train('thompson', samples)
  const a = ids.map((id) => 1 + (params[id]?.s ?? 0)),
    b = ids.map((id) => 1 + (params[id]?.f ?? 0))
  const winner = certainWinner(a, b)
  const n = ids.map(() => 0),
    hits = n.slice()
  const base = (Math.imul(seed, 1009) + d) >>> 0
  const split = random(base),
    group = random(base ^ 0x71bd2471),
    path = random(base ^ 0x3ac9f632),
    response = random(base ^ 0x5b34e3c1)
  const rate = version === 'p2' ? explorationRate(r.adapt, at) : version === 'p1' ? probeRate : 0
  const best = Math.max(...truth)
  let probes = 0,
    extra = 0,
    offBest = 0,
    probeLoss = 0,
    fees = 0
  for (let i = 0; i < size; i++) {
    const choiceSeed = Math.floor(split() * 2 ** 32),
      g = group(),
      u = path()
    const probe = probeChoice(g, u, ids, rate)
    let j = winner
    if (probe) {
      j = ids.indexOf(probe.action)
      probes++
      if (probe.baseline === false) extra++
      if (truth[j] < best) offBest++
      probeLoss += best - truth[j]
      fees += prices[j]
    } else if (j < 0) {
      const draw = random(choiceSeed)
      let high = -1
      for (let k = 0; k < ids.length; k++) {
        const score = thompsonDraw(a[k], b[k], draw)
        if (score > high) {
          j = k
          high = score
        }
      }
    }
    const value = Number(response() < truth[j])
    n[j]++
    hits[j] += value
    if (probe && probe.baseline !== false && pair.includes(probe.action))
      r.rows.push({ at, player: String(d * size + i), action: probe.action, value })
  }
  assert(probes <= 10000 && fees <= 20000)
  const expected = n.reduce((s, v, j) => s + v * truth[j], 0) / size
  r.batches.push({
    at,
    expected,
    loss: best - expected,
    probes,
    extra,
    offBest,
    probeLoss,
    fees,
    totalFees: n.reduce((s, v, j) => s + v * prices[j], 0),
    samples: ids
      .flatMap((action, j) => [
        { action, x: [], value: 1, weight: hits[j] },
        { action, x: [], value: 0, weight: n[j] - hits[j] },
      ])
      .filter((s) => s.weight),
  })
}

function evaluate(r: Run, size: number, shift: number, days: number) {
  const curve = r.batches.slice(shift, shift + days)
  const i = curve.findIndex((_, i) => i >= 2 && curve.slice(i - 2, i + 1).every((b) => b.loss <= 0.01))
  const window = curve.slice(0, 28)
  const per10k = (f: (b: Batch) => number) => (mean(window.map(f)) * 10000) / size
  return {
    recovery: i < 0 ? null : i + 1,
    expectedPct: 100 * mean(window.map((b) => b.expected)),
    regret: window.reduce((s, b) => s + b.loss * size, 0),
    probes: per10k((b) => b.probes),
    extra: per10k((b) => b.extra),
    offBest: per10k((b) => b.offBest),
    probeLoss: per10k((b) => b.probeLoss),
    probeYuan: per10k((b) => b.fees / 100),
    totalYuan: per10k((b) => b.totalFees / 100),
    curve: curve.map((b) => b.expected * 100),
  }
}
type Result = ReturnType<typeof evaluate>
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
function paired(xs: number[]) {
  const avg = mean(xs),
    margin = 1.984 * Math.sqrt(xs.reduce((s, x) => s + (x - avg) ** 2, 0) / (xs.length - 1) / xs.length)
  return { mean: avg, ci95: [avg - margin, avg + margin] }
}
function distribution(xs: (number | null)[]) {
  const ok = xs.flatMap((x) => x ?? []).sort((a, b) => a - b)
  return {
    median: ok[Math.ceil(xs.length * 0.5) - 1] ?? null,
    p90: ok[Math.ceil(xs.length * 0.9) - 1] ?? null,
    missed28: xs.filter((x) => x === null || x > 28).length,
    missed: xs.length - ok.length,
    meanRecovered: ok.length ? mean(ok) : null,
  }
}
function summarize(xs: Result[]) {
  const average = (key: Exclude<keyof Result, 'curve' | 'recovery'>) => mean(xs.map((x) => x[key]))
  return {
    recovery: distribution(xs.map((x) => x.recovery)),
    expectedPct: average('expectedPct'),
    regret: average('regret'),
    per10k: {
      random: average('probes'),
      extra: average('extra'),
      suboptimalRandom: average('offBest'),
      randomRegret: average('probeLoss'),
      randomYuan: average('probeYuan'),
      allYuan: average('totalYuan'),
    },
    dailyPct: xs[0].curve.map((_, i) => mean(xs.map((x) => x.curve[i]))),
  }
}
function experiment(size: number, name: Scenario) {
  const shift = name === 'midweek' ? 31 : 28,
    days = ['midweek', 'boundary'].includes(name) ? 56 : 28
  const versions: Version[] = size === 10000 ? ['v11', 'p0', 'p1'] : ['p1']
  const results: Record<Version, Result[]> = { v11: [], p0: [], p1: [], p2: [] }
  const confirmations: (number | null)[] = []
  for (let seed = firstSeed; seed < firstSeed + repeats; seed++) {
    const p1 = fresh()
    let p2: Run | undefined
    for (let d = 0; d < shift + days; d++) {
      const now = start + d * day,
        cutoff = matureCutoff(now, hours)
      if (d >= 24 && (d - 3) % 7 === 0) {
        // Unique users, no cap binds. P1 and P2 share the same independent
        // baseline assignments. Fork only once their allocations diverge.
        const checks = detect(pair, p1.rows, start, cutoff, hours).checks
        const adapt = (p2 ?? p1).adapt
        advanceAdaptation(adapt, checks, now, cutoff)
        if (!p2 && activeBoost(adapt, now)) p2 = fork(p1)
      }
      const truth = rates(name, d)
      batch(p1, 'p1', seed, size, d, truth)
      if (p2) batch(p2, 'p2', seed, size, d, truth)
    }
    if (p2) assert.deepEqual(p1.rows, p2.rows)
    confirmations.push(p2 ? (p2.adapt.periods[0].start - start) / day - shift : null)
    results.p1.push(evaluate(p1, size, shift, days))
    results.p2.push(evaluate(p2 ?? p1, size, shift, days))
    for (const v of versions) {
      if (v === 'p1') continue
      const r = fresh()
      for (let d = 0; d < shift + days; d++) batch(r, v, seed, size, d, rates(name, d))
      results[v].push(evaluate(r, size, shift, days))
    }
    if ((seed - firstSeed + 1) % 20 === 0) console.error(size, name, seed - firstSeed + 1)
  }
  const count = confirmations.filter((x) => x !== null).length
  const pending = confirmations.flatMap((c, i) =>
    c !== null && (results.p1[i].recovery ?? Infinity) > c ? [i] : [],
  )
  function after(v: Version) {
    return distribution(
      pending.map((i) =>
        results[v][i].recovery === null ? null : results[v][i].recovery! - confirmations[i]!,
      ),
    )
  }
  const changes = results.p2.map(
    (x, i) => (x.recovery ?? days + 1) - (results.p1[i].recovery ?? days + 1),
  )
  return {
    size,
    name,
    shift,
    days,
    boosts: count,
    boostRate95: wilson(count, repeats),
    confirmation: distribution(confirmations),
    alreadyRecovered: count - pending.length,
    pending: pending.length,
    afterConfirmPending: pending.length ? { p1: after('p1'), p2: after('p2') } : null,
    faster: changes.filter((x) => x < 0).length,
    slower: changes.filter((x) => x > 0).length,
    same: changes.filter((x) => x === 0).length,
    recoveryDeltaCapped: paired(changes),
    ...Object.fromEntries([...versions, 'p2' as const].map((v) => [v, summarize(results[v])])),
    p2Minus: Object.fromEntries(
      versions.map((v) => [
        v,
        Object.fromEntries(
          (['expectedPct', 'regret', 'probes', 'totalYuan'] as const).map((k) => [
            k,
            paired(results.p2.map((r, i) => r[k] - results[v][i][k])),
          ]),
        ),
      ]),
    ),
  }
}

const scenarios: [number, Scenario][] = [
  [10000, 'boundary'],
  [10000, 'midweek'],
  [10000, 'stable'],
  [50000, 'boundary'],
  [10000, 'weekend'],
  [10000, 'equal'],
  [50000, 'midweek'],
]
const selected = process.argv[2]
const all = scenarios
  .filter(([size, name]) => !selected || selected === size + '-' + name)
  .map(([size, name]) => experiment(size, name))
assert(all.length, 'Unknown scenario')
console.log(
  JSON.stringify(
    { firstSeed, repeats, hours, prices, ids, initial, reversed, all },
    (_, v) => (typeof v === 'number' ? +v.toFixed(6) : v),
    2,
  ),
)
