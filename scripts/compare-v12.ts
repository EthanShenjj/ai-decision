// Synthetic closed-loop comparison. No store, channel connections or real feedback.
import assert from 'node:assert/strict'
import { day, example, halfLifeDays, hour } from '../lib/domain'
import { choose, random, thompsonDraw, train, type Sample } from '../lib/engine'
import { matureCutoff, timeWeight } from '../lib/learning'
import { journeyPolicy } from '../lib/paths'

const policy = { ...journeyPolicy('thompson'), hours: 72 }
const actions = policy.actions.map((a) => a.id)
assert.deepEqual(actions, ['webhook', 'email', 'in_app', 'no_action'])
const initial = [0.1, 0.22, 0.12, 0.06]
const reversed = [0.1, 0.12, 0.22, 0.06]
const start = Date.UTC(2026, 0, 1) - 8 * hour
const change = 28,
  horizon = 28
const development = process.argv.includes('--dev')
const firstSeed = development ? 20261225 : 20271225
const repeats = development ? 10 : 100
const daily = 10000
type Round = { at: number; samples: Sample[] }
type Scenario = 'stable' | 'reversal' | 'temporary' | 'gradual'
type Arm = { name: string; days?: number; reset?: boolean }
const baseline: Arm = { name: 'v11' }
const recent: Arm = { name: 'recent', days: halfLifeDays }
const reset: Arm = { ...recent, name: 'reset', reset: true }
const arms = development
  ? [baseline, ...[14, 28, 56].map((days) => ({ name: 'days' + days, days }))]
  : [baseline, recent]

// Within a batch all timestamps are equal. A weighted row for the successes
// and one for the failures of each action suffice for the Beta posterior.
function modelAt(rounds: Round[], now: number, arm: Arm) {
  const cutoff = matureCutoff(now, policy.hours)
  const samples: Sample[] = []
  for (const r of rounds) {
    if (r.at + policy.hours * hour > now) continue
    const weight = arm.days ? timeWeight(r.at, cutoff, arm.days) : 1
    for (const s of r.samples) samples.push({ ...s, weight: s.weight! * weight })
  }
  return train('thompson', samples)
}

function batch(rounds: Round[], d: number, seed: number, arm: Arm, rates: number[], size: number) {
  const at = start + d * day
  const params = modelAt(rounds, at, arm)
  const a = actions.map((id) => 1 + (params[id]?.s ?? 0))
  const b = actions.map((id) => 1 + (params[id]?.f ?? 0))
  const n = actions.map(() => 0),
    hits = actions.map(() => 0)
  const daySeed = (Math.imul(seed, 1009) + d) >>> 0
  const split = random(daySeed)
  const response = random(daySeed ^ 0x5b34e3c1)
  for (let i = 0; i < size; i++) {
    const choiceSeed = Math.floor(split() * 2 ** 32)
    const draw = random(choiceSeed)
    // All four paths are eligible. Skip the allocation of per-user trace
    // objects here, and cross-check the fast path against production choose.
    let best = -1,
      chosen = 0
    for (let j = 0; j < actions.length; j++) {
      const score = thompsonDraw(a[j], b[j], draw)
      if (score > best) {
        best = score
        chosen = j
      }
    }
    if (i === 0)
      assert.equal(
        choose(policy, example(policy), { id: 'test', params }, choiceSeed).action,
        actions[chosen],
      )
    n[chosen]++
    if (response() < rates[chosen]) hits[chosen]++
  }
  const samples = actions
    .flatMap((action, j) => [
      { action, x: [], value: 1, weight: hits[j] },
      { action, x: [], value: 0, weight: n[j] - hits[j] },
    ])
    .filter((s) => s.weight)
  rounds.push({ at, samples })
  const expected = n.reduce((sum, v, j) => sum + v * rates[j], 0) / size
  return { expected, loss: Math.max(...rates) - expected }
}

function rates(scenario: Scenario, d: number) {
  if (scenario === 'stable' || (scenario === 'temporary' && d >= 7)) return initial
  if (scenario === 'gradual')
    return initial.map((v, j) => v + (reversed[j] - v) * Math.min(1, (d + 1) / 14))
  return reversed
}
function run(seed: number, scenario: Scenario, arm: Arm, warm: Round[], size: number) {
  const rounds = arm.reset ? [] : [...warm]
  const days = Array.from({ length: horizon }, (_, i) =>
    batch(rounds, change + i, seed, arm, rates(scenario, i), size),
  )
  const recovered = days.findIndex(
    (_, i) => i >= 2 && days.slice(i - 2, i + 1).every((r) => r.loss <= 0.01),
  )
  return {
    expectedPct: 100 * mean(days.map((d) => d.expected)),
    loss: size * days.reduce((sum, d) => sum + d.loss, 0),
    recoveryDay: recovered < 0 ? null : recovered + 1,
    curve: days.map((d) => d.expected * 100),
  }
}
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length
const round = (v: number) => Number(v.toFixed(5))
function summarize(trials: ReturnType<typeof run>[], control: ReturnType<typeof run>[]) {
  const paired = trials.map((t, i) => t.expectedPct - control[i].expectedPct)
  const delta = mean(paired)
  const margin =
    1.96 *
    Math.sqrt(paired.reduce((s, x) => s + (x - delta) ** 2, 0) / (paired.length - 1) / paired.length)
  const loss = mean(trials.map((t) => t.loss)),
    before = mean(control.map((t) => t.loss))
  const recovered = trials.flatMap((t) => t.recoveryDay ?? []).sort((a, b) => a - b)
  return {
    meanPct: round(mean(trials.map((t) => t.expectedPct))),
    deltaPoints: round(delta),
    paired95: [round(delta - margin), round(delta + margin)],
    meanLoss: round(loss),
    lossReductionPct: before > 1e-9 ? round(100 * (1 - loss / before)) : null,
    unrecovered: trials.length - recovered.length,
    medianDayAmongRecovered: recovered.length
      ? (recovered[Math.floor((recovered.length - 1) / 2)] +
          recovered[Math.floor(recovered.length / 2)]) /
        2
      : null,
    meanDailyPct: trials[0].curve.map((_, i) => round(mean(trials.map((t) => t.curve[i])))),
    expectedPct: trials.map((t) => round(t.expectedPct)),
  }
}
function experiment(size: number, scenarios: Scenario[]) {
  const results = new Map<string, ReturnType<typeof run>[]>()
  for (let seed = firstSeed; seed < firstSeed + repeats; seed++) {
    for (const arm of arms) {
      const warm: Round[] = []
      for (let d = 0; d < change; d++) batch(warm, d, seed, arm, initial, size)
      for (const scenario of scenarios) {
        const key = scenario + '_' + arm.name
        if (!results.has(key)) results.set(key, [])
        results.get(key)!.push(run(seed, scenario, arm, warm, size))
      }
    }
    if (!development)
      for (const scenario of ['stable', 'reversal'] as const) {
        const key = scenario + '_reset'
        if (!results.has(key)) results.set(key, [])
        results.get(key)!.push(run(seed, scenario, reset, [], size))
      }
  }
  return Object.fromEntries(
    Array.from(results, ([name, trials]) => [
      name,
      summarize(trials, results.get(name.split('_')[0] + '_v11')!),
    ]),
  )
}
console.log(
  JSON.stringify(
    {
      source: 'synthetic-only',
      firstSeed,
      repeats,
      halfLifeDays,
      observationHours: policy.hours,
      change,
      horizon,
      daily,
      main: experiment(daily, ['stable', 'reversal']),
      smallDaily: 100,
      small: experiment(100, ['stable', 'reversal', 'temporary', 'gradual']),
    },
    null,
    2,
  ),
)
