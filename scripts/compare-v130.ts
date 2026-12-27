// Same users and random draws on both sides. Ground truth is only for scoring.
// All users are eligible, one decision and at most one event per user.
import assert from 'node:assert/strict'
import { attributionEnd, hour, modelWindow, schema, template, type Policy } from '../lib/domain'
import { inWindow } from '../lib/feedback'
import { choose, random, fitModel, type Observation } from '../lib/engine'
import { probeChoice, probeRate } from '../lib/drift'
import { matureCutoff, timeWeight } from '../lib/learning'

const ids = ['email', 'push', 'in_app', 'no_action']
const windows = [72, 24, 6, 72]
const firstSeed = 20330101,
  repeats = 100,
  batchSize = 250,
  days = 14,
  auditSize = 100000
const start = Date.UTC(2026, 5, 1) - 8 * hour
const arms = ['uniform72', 'uniform24', 'windowsOnly', 'perPath'] as const
type Arm = (typeof arms)[number] | 'push48'
function policy(arm: Arm, personal: boolean): Policy {
  return schema.parse({
    ...template,
    hours: arm === 'uniform24' ? 24 : 72,
    algorithm: personal ? 'contextual' : 'thompson',
    learning: 'recent',
    features: personal
      ? [{ name: 'segment', type: 'enum', values: ['A', 'B'], max: 1, required: true }]
      : [],
    monitor: { pair: ['email', 'push'], candidates: ids, dailyLimit: 10000 },
    actions: ids.map((id, i) => ({
      id,
      name: id,
      condition: '',
      ...(!arm.startsWith('uniform') && i !== 3
        ? { attributionHours: arm === 'push48' && id === 'push' ? 48 : windows[i] }
        : {}),
    })),
  })
}
const scenarios = {
  lateNoise: { rates: [0.17, 0.15, 0.12, 0], extra: [0, 0.04, 0.1, 0], tail: [0.05, 0.05, 0.05, 0] },
  backgroundOnly: { rates: [0.17, 0.15, 0.12, 0], extra: [0, 0, 0, 0], tail: [0.05, 0.05, 0.05, 0] },
  fastLeader: { rates: [0.12, 0.15, 0.22, 0], extra: [0, 0, 0, 0], tail: [0.05, 0.05, 0.05, 0] },
  slowPush: { rates: [0.14, 0.2, 0.12, 0], extra: [0, 0, 0, 0], tail: [0.05, 0.45, 0.05, 0] },
  personal: {
    rates: [0.2, 0.12, 0.14, 0],
    segmentB: [0.11, 0.19, 0.13, 0],
    extra: [0, 0.04, 0.1, 0],
    tail: [0.05, 0.05, 0.05, 0],
  },
}
type Scenario = typeof scenarios.lateNoise & { segmentB?: number[] }
const background = 0.04
// Mutually exclusive response, background, other untracked campaign, or no event.
function event(s: Scenario, i: number, u: number, t: number, rate: number) {
  const w = windows[i],
    tail = s.tail[i]
  if (u < rate)
    return { truth: true, delay: t < 1 - tail ? (w * t) / (1 - tail) : w + (24 * (t - 1 + tail)) / tail }
  if (u < rate + background) return { truth: false, delay: t * 72 }
  if (u < rate + background + s.extra[i]) return { truth: false, delay: w + t * (72 - w) }
  return { truth: false, delay: Infinity }
}
function audit(s: Scenario, p: Policy) {
  return Object.fromEntries(
    ids.slice(0, 3).map((id, i) => {
      const rng = random(0x135718 + i)
      const window = { at: start, end: attributionEnd(p, id, start) }
      let tp = 0,
        fp = 0,
        fn = 0,
        tn = 0
      for (let k = 0; k < auditSize; k++) {
        const { truth, delay } = event(
          s,
          i,
          rng(),
          rng(),
          (k % 2 && s.segmentB ? s.segmentB : s.rates)[i],
        )
        const hit = inWindow(window, start + delay * hour)
        if (hit) truth ? tp++ : fp++
        else truth ? fn++ : tn++
      }
      return [
        id,
        {
          tp,
          fp,
          fn,
          tn,
          accuracyPct: (100 * (tp + tn)) / auditSize,
          precisionPct: (100 * tp) / (tp + fp),
          recallPct: (100 * tp) / (tp + fn),
          f1Pct: (200 * tp) / (2 * tp + fp + fn),
        },
      ]
    }),
  )
}
type Bucket = { at: number; end: number; hits: number; n: number }
function run(s: Scenario, p: Policy, seed: number, scoring: Policy) {
  const choice = random(seed),
    probes = random(seed ^ 0x45f281),
    response = random(seed ^ 0xa02c1b)
  const groups = s.segmentB ? [s.rates, s.segmentB] : [s.rates]
  const optimal = mean(groups.map((g) => Math.max(...g)))
  const cells = groups.flatMap((_, j) =>
    ids.map((action) => ({
      action,
      features: { segment: j ? 'B' : 'A' },
      history: [] as Bucket[],
    })),
  )
  const counts = ids.map(() => 0)
  let best = 0,
    expected = 0,
    caused = 0,
    hits = 0
  const series = []
  for (let b = 0; b < days * 4; b++) {
    const at = start + b * 6 * hour
    const cutoff = matureCutoff(at, modelWindow(p))
    // Identical Bernoulli sufficient statistics to one training row per user.
    const samples: Observation[] = []
    for (const { action, features, history } of cells) {
      let wins = 0,
        losses = 0
      for (const h of history) {
        if (h.end > at || !h.n) continue
        const w = timeWeight(h.at, cutoff)
        wins += w * h.hits
        losses += w * (h.n - h.hits)
      }
      if (wins) samples.push({ action, features, fold: false, value: 1, weight: wins })
      if (losses) samples.push({ action, features, fold: false, value: 0, weight: losses })
    }
    const model = { id: 'M' + b, ...fitModel(p, samples) }
    const buckets = cells.map(({ action }) => ({
      at,
      end: attributionEnd(p, action, at),
      hits: 0,
      n: 0,
    }))
    for (let k = 0; k < batchSize; k++) {
      const group = k % groups.length,
        offset = group * ids.length,
        rates = groups[group]
      const evaluation = choose(scoring, cells[offset].features, model, Math.floor(choice() * 2 ** 32))
      const probe = probeChoice(probes(), probes(), ids)
      const i = ids.indexOf(probe?.action ?? evaluation.action)
      const { truth, delay } = event(s, i, response(), response(), rates[i])
      const bucket = buckets[offset + i]
      const hit = Number(inWindow(bucket, at + delay * hour))
      bucket.n++
      bucket.hits += hit
      counts[i]++
      hits += hit
      expected += rates[i]
      best += Number(rates[i] === Math.max(...rates))
      caused += Number(truth)
    }
    buckets.forEach((bucket, i) => cells[i].history.push(bucket))
    if ([1, 3, 7, 14].includes((b + 1) / 4)) {
      const n = (b + 1) * batchSize
      series.push({
        expectedPct: (expected / n) * 100,
        observedCausedPct: (caused / n) * 100,
        attributedPct: (hits / n) * 100,
        bestPct: (best / n) * 100,
        regretPer1000: (optimal - expected / n) * 1000,
        ...Object.fromEntries(ids.map((id, i) => [id + 'Pct', (100 * counts[i]) / n])),
      })
    }
  }
  return series
}
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
function compare(s: Scenario) {
  const selected: Arm[] = [...arms]
  if (s === scenarios.slowPush) selected.push('push48')
  const results = selected.map((arm) => {
    const p = policy(arm, !!s.segmentB)
    // Ablation uses V1.2.1 selection with the new deadlines, no startup guard.
    const scoring = arm === 'windowsOnly' ? policy('uniform72', !!s.segmentB) : p
    return {
      arm,
      audit: audit(s, p),
      runs: Array.from({ length: repeats }, (_, i) => run(s, p, firstSeed + i, scoring)),
    }
  })
  assert.deepEqual(results[0].audit.email, results[3].audit.email)
  assert.deepEqual(results[2].audit, results[3].audit)
  return Object.fromEntries(
    results.map(({ arm, audit, runs }) => [
      arm,
      {
        audit,
        cumulative: Object.fromEntries(
          [1, 3, 7, 14].map((d, j) => [
            d,
            Object.fromEntries(
              Object.keys(runs[0][j]).map((key) => {
                const values = runs.map((r) => (r[j] as Record<string, number>)[key])
                const diff = values.map(
                  (v, i) => v - (results[0].runs[i][j] as Record<string, number>)[key],
                )
                const delta = mean(diff)
                const h = 1.984 * Math.sqrt(mean(diff.map((v) => (v - delta) ** 2)) / (repeats - 1))
                return [
                  key,
                  {
                    mean: mean(values),
                    ...(arm === 'uniform72' ? {} : { delta, ci95: [delta - h, delta + h] }),
                  },
                ]
              }),
            ),
          ]),
        ),
      },
    ]),
  )
}
console.log(
  JSON.stringify(
    {
      firstSeed,
      repeats,
      batchSize,
      days,
      probeRate,
      ids,
      windows,
      background,
      auditSize,
      scenarios: Object.fromEntries(
        Object.entries(scenarios).map(([name, s]) => [name, { ...s, ...compare(s) }]),
      ),
    },
    (_, v) => (typeof v === 'number' ? Number(v.toFixed(6)) : v),
    2,
  ),
)
