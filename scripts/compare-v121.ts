// Reproducible paired cold-start experiments. Every store is SQLite :memory:.
import assert from 'node:assert/strict'
import {
  day,
  example,
  hour,
  type Binding,
  type Decision,
  type Evaluation,
  type Policy,
} from '../lib/domain'
import { choose, random } from '../lib/engine'
import { probeChoice } from '../lib/drift'
import { rebuildModels } from '../lib/learning'
import { journeyPolicy, type LearningMode } from '../lib/paths'
import { publish, save } from '../lib/service'
import { Store } from '../lib/store'

const start = Date.UTC(2026, 5, 1) - 8 * hour
const firstSeed = 20320101,
  repeats = 100,
  hours = 72
const ids = ['webhook', 'email', 'in_app', 'no_action'],
  prices = [1, 2, 1, 0]
const base = [0.1, 0.22, 0.12, 0.06],
  swapped = [0.1, 0.12, 0.22, 0.06]
const scenarios = [
  'aligned',
  'small',
  'personal',
  'globalFallback',
  'weaker',
  'reversed',
  'mismatch',
  'empty',
  'collapse',
] as const
type Scenario = (typeof scenarios)[number]
const mean = (a: number[]) => a.reduce((s, n) => s + n, 0) / a.length
function paired(xs: number[]) {
  const delta = mean(xs)
  const h = 1.984 * Math.sqrt(xs.reduce((v, x) => v + (x - delta) ** 2, 0) / (xs.length - 1) / xs.length)
  return { delta, ci95: [delta - h, delta + h] }
}
function config(algorithm: LearningMode, id: string): Policy {
  return {
    ...journeyPolicy(algorithm),
    id,
    population: id + '_R01',
    property: id + '_route',
    source: 'shop',
    hours,
    learning: 'recent',
    monitor: { pair: ['email', 'in_app'], candidates: ids, dailyLimit: 10000, dailyCents: 20000 },
    rules: {
      frequency: null,
      audience: [],
      budgets: ids
        .slice(0, 3)
        .map((action, i) => ({ action, unitCents: prices[i], dailyCents: 100000 })),
    },
  }
}
const launch = (s: Store, p: Policy) => publish(s, p.id, save(s, p, 0).revision, example(p))
function decision(b: Binding, at: number, player: string, e: Evaluation, value: number): Decision {
  const end = at + hours * hour
  return {
    id: 'D' + player,
    player,
    binding: b.id,
    at,
    end,
    eval: e,
    route: b.config.run + '|' + e.action,
    write: 'accepted',
    attempts: 1,
    accepted: at,
    gaps: [],
    rewards: [{ at: end, value, model: 'simulation' }],
  }
}
// An independent launch batch. The learner sees only selected-arm outcomes.
function seedHistory(s: Store, seed: number, kind: LearningMode) {
  const at = start - 7 * day
  s.put('clock', 'time', at)
  const p = config(kind, 'donor'),
    b = launch(s, p)
  const rng = random(seed ^ 0x796e51),
    response = random(seed ^ 0x114c3)
  const row = example(p)
  s.tx(() => {
    for (let i = 0; i < 1000; i++) {
      row.segment = i % 2 ? 'B' : 'A'
      const e = choose(p, row, { id: 'M000', params: {} }, Math.floor(rng() * 2 ** 32))
      const rates = kind === 'contextual' && i % 2 ? swapped : base
      const d = decision(b, at, 'source_' + i, e, Number(response() < rates[ids.indexOf(e.action)]))
      s.put('decision', d.player, d, b.id)
    }
  })
  s.put('clock', 'time', start)
  rebuildModels(s, [{ b, rows: s.all('decision', b.id) }])
}
type Metric = {
  expectedPct: number
  observedPct: number
  regret: number
  offBest: number
  random: number
  randomYuan: number
  allYuan: number
}
function run(name: Scenario, seed: number) {
  const s = new Store('simulation', ':memory:')
  try {
    const size = name === 'small' ? 50 : 1000
    const kind = name === 'personal' || name === 'globalFallback' ? 'contextual' : 'thompson'
    if (name !== 'empty') seedHistory(s, seed, name === 'personal' ? 'contextual' : 'thompson')
    s.put('clock', 'time', start)
    function arm(warm: boolean) {
      const p = config(kind, warm ? 'newWarm' : 'newBase')
      if (name === 'mismatch') p.event = 'purchase'
      if (warm) p.warmStart = {}
      const b = launch(s, p)
      assert.equal(!!b.warmStart, warm && name !== 'empty' && name !== 'mismatch')
      const pending: Decision[][] = [],
        mature: Decision[] = [],
        daily: Metric[] = []
      const weights: number[] = []
      const row = example(p)
      return {
        daily,
        weights,
        step: (d: number) => {
          const at = start + d * day
          if (d >= 3) {
            mature.push(...pending[d - 3])
            rebuildModels(s, [{ b, rows: mature }], b.id)
          }
          const model = s.model(b.id)
          assert.equal(model.n, mature.length)
          weights.push(model.warm?.weight ?? 0)
          const id = (Math.imul(seed, 1237) + d) >>> 0
          const split = random(id),
            response = random(id ^ 0x591433),
            group = random(id ^ 0x7bd5342),
            route = random(id ^ 0x4723a)
          let expected = 0,
            observed = 0,
            loss = 0,
            sub = 0,
            probes = 0,
            probeFee = 0,
            total = 0
          const next: Decision[] = []
          for (let i = 0; i < size; i++) {
            row.segment = i % 2 ? 'B' : 'A'
            const e = choose(p, row, model, Math.floor(split() * 2 ** 32))
            const probe = probeChoice(group(), route(), ids)
            if (probe) {
              e.probe = probe
              e.action = probe.action
              probes++
            }
            const j = ids.indexOf(e.action)
            const truth =
              name === 'collapse'
                ? [0.1, 0.04, 0.22, 0.06]
                : name === 'reversed'
                  ? swapped
                  : name === 'weaker'
                    ? [0.1, 0.17, 0.15, 0.06]
                    : name === 'personal' && i % 2
                      ? swapped
                      : base
            const best = Math.max(...truth),
              prob = truth[j],
              hit = Number(response() < prob)
            expected += prob
            observed += hit
            loss += best - prob
            sub += Number(prob < best)
            total += prices[j]
            if (probe) probeFee += prices[j]
            next.push(decision(b, at, 'u' + d + '_' + i, e, hit))
          }
          pending.push(next)
          assert(probes <= 10000 && probeFee <= 20000 && total <= 100000)
          daily.push({
            expectedPct: (100 * expected) / size,
            observedPct: (100 * observed) / size,
            regret: (1000 * loss) / size,
            offBest: (1000 * sub) / size,
            random: (1000 * probes) / size,
            randomYuan: (10 * probeFee) / size,
            allYuan: (10 * total) / size,
          })
        },
      }
    }
    const a = arm(false),
      b = arm(true)
    for (let d = 0; d < 7; d++) {
      s.put('clock', 'time', start + d * day)
      a.step(d)
      b.step(d)
      assert.equal(a.daily[d].random, b.daily[d].random)
    }
    if (name === 'empty' || name === 'mismatch') assert.deepEqual(a.daily, b.daily)
    return { size, control: a.daily, warm: b.daily, weights: b.weights }
  } finally {
    s.db.close()
  }
}
function experiment(name: Scenario) {
  const trials = Array.from({ length: repeats }, (_, i) => run(name, firstSeed + i))
  const metrics = Object.keys(trials[0].control[0]) as (keyof Metric)[]
  function window(from: number, to: number) {
    return Object.fromEntries(
      metrics.map((k) => {
        const samples = (arm: 'control' | 'warm') =>
          trials.map((t) => mean(t[arm].slice(from, to).map((x) => x[k])))
        const a = samples('control'),
          b = samples('warm')
        return [k, { v12: mean(a), v121: mean(b), ...paired(b.map((x, i) => x - a[i])) }]
      }),
    )
  }
  console.error(name, 'complete')
  return {
    name,
    dailyUsers: trials[0].size,
    day1: window(0, 1),
    first3: window(0, 3),
    first7: window(0, 7),
    day7: window(6, 7),
    daily: Array.from({ length: 7 }, (_, i) => ({
      day: i + 1,
      weight: mean(trials.map((t) => t.weights[i])),
      expectedPct: window(i, i + 1).expectedPct,
    })),
  }
}
const all = scenarios.filter((n) => !process.argv[2] || process.argv[2] === n).map(experiment)
assert(all.length)
console.log(
  JSON.stringify(
    { firstSeed, repeats, hours, ids, prices, base, swapped, all },
    (_, v) => (typeof v === 'number' ? +v.toFixed(6) : v),
    2,
  ),
)
