// Run with node scripts/run.mjs tsx scripts/replicate-lifetime.ts.
// Each replicate has its own roster, pretraining and model history. Evaluate
// each person only in the assigned group, including non-buyers and non-sends.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import {
  ai,
  baseline,
  begin,
  freshPeriods,
  profile,
  simulateWeek,
  study,
  value,
  weeklyInput,
  weeklyModels,
} from '../lib/coffee-lifetime'
import { segments } from '../lib/coffeebar-simulation'
import { randomGroups } from '../lib/evaluation'
import { arms, channels, type Channel } from '../lib/member-contract'

const config = {
  runs: 10,
  n: 15_000,
  warm: 80_000,
  weeks: study.weeks,
  days: 90,
  baseline,
  units: { net: '分', difference: '分/人', optout: '比例差' },
  comparison: 'vsRules 与 optout 为 AI 减人工规则，vsNone 与 optoutVsNone 为 AI 减本场景不触达。',
  weighting: '各入组阶段内先计算 AI 组与人工组的人均净差，再按本批三组全体会员入组时的阶段占比加权。',
  summary: '固定模拟假设，每批等权。正向批次数为差值大于零的次数，退订率差为正表示 AI 组退订更多。',
}
function balance() {
  return { n: 0, net: 0 }
}
function tally() {
  return { ...balance(), allowed: { push: 0, email: 0, sms: 0 }, out: { push: 0, email: 0, sms: 0 } }
}
function mean(g: ReturnType<typeof balance>) {
  assert(g.n > 0)
  return g.net / g.n
}
function byChannel<T>(f: (key: Channel) => T) {
  return { push: f('push'), email: f('email'), sms: f('sms') }
}
function replicate(seed: number, split: number) {
  const allocation = randomGroups(config.n, arms.length, split)
  const aiMembers = allocation.flatMap((k, i) => (arms[k] === 'ai' ? [i] : []))
  const { models, audit } = weeklyModels(seed, config.warm, aiMembers)
  const weeklyNet = models.map(() => 0)
  let pairedCents = 0
  const groups = { ai: tally(), rules: tally(), none: tally() }
  const byStage = Object.fromEntries(
    segments.map((s) => [s.name, { ai: balance(), rules: balance(), none: balance() }]),
  )
  for (let i = 0; i < config.n; i++) {
    const arm = arms[allocation[i]],
      group = groups[arm]
    const p = profile(i, seed),
      j = begin(p),
      obs = freshPeriods()
    for (let week = 0; week < config.weeks; week++) {
      const input = weeklyInput(p, j, week)
      const action =
        arm === 'ai'
          ? ai(p, input, models[week], week).action
          : arm === 'rules'
            ? input.rule
            : 'no_action'
      const x = simulateWeek(p, j, week, input, action, baseline, obs)
      if (arm === 'ai') weeklyNet[week] += x.gross - x.refund - x.bill - x.gift
    }
    const net = obs.reduce((s, w) => s + value(w), 0)
    // The same synthetic member under each fixed snapshot, never used to train.
    const replay = (strategy: 'ai' | 'rules') => {
      if (arm === strategy) return net
      const state = begin(p),
        period = freshPeriods()
      for (let k = 0; k < config.weeks; k++) {
        const input = weeklyInput(p, state, k)
        const choice = strategy === 'ai' ? ai(p, input, models[k], k).action : input.rule
        simulateWeek(p, state, k, input, choice, baseline, period)
      }
      return period.reduce((s, w) => s + value(w), 0)
    }
    pairedCents += replay('ai') - replay('rules')
    for (const g of [group, byStage[p.group.name][arm]]) {
      g.n++
      g.net += net
    }
    for (const ch of channels) {
      if (!p.initial[ch]) continue
      group.allowed[ch]++
      if (obs.some((w) => w.out[ch])) group.out[ch]++
    }
  }
  // Validate the AI arm against its own learning pass. Its 72-hour outcomes
  // are not used as substitutes for the 90-day evaluation or counted twice.
  assert.deepEqual(weeklyNet, audit)
  for (const arm of arms) {
    const g = groups[arm]
    assert.equal(g.n, config.n / arms.length)
    assert.equal(
      Object.values(byStage).reduce((s, t) => s + t[arm].net, 0),
      g.net,
    )
    for (const ch of channels) {
      assert(g.allowed[ch] > 0 && g.out[ch] <= g.allowed[ch])
      if (arm === 'none') assert.equal(g.out[ch], 0)
    }
  }
  const stages = Object.entries(byStage).map(([stage, g]) => {
    const n = g.ai.n + g.rules.n + g.none.n
    const vsRules = mean(g.ai) - mean(g.rules)
    return { stage, groups: g, n, weight: n / config.n, vsRules, weighted: (vsRules * n) / config.n }
  })
  assert.equal(
    stages.reduce((s, g) => s + g.n, 0),
    config.n,
  )
  const weighted = stages.reduce((s, g) => s + g.weighted, 0)
  const optoutDiff = (b: typeof groups.ai) =>
    byChannel((ch) => groups.ai.out[ch] / groups.ai.allowed[ch] - b.out[ch] / b.allowed[ch])
  return {
    seed,
    split,
    groups,
    stages,
    weeklyTrainingSamples: models.map((m) => m.trained),
    vsRules: mean(groups.ai) - mean(groups.rules),
    vsNone: mean(groups.ai) - mean(groups.none),
    weighted,
    paired: pairedCents / config.n,
    optout: optoutDiff(groups.rules),
    optoutVsNone: optoutDiff(groups.none),
  }
}

const started = performance.now()
// profile() constructs a stream by multiplying i+1 by an odd constant and
// XORing with seed. Changing only the upper 12 bits keeps all streams distinct:
// the evaluation and warm-up index ranges have disjoint residues modulo 2^20.
// Use a separate sequence for random allocation. Seeds are fixed before scoring.
const runs = Array.from({ length: config.runs }, (_, i) => {
  const seed = (study.seed + (i + 1) * 1319 * 2 ** 20) >>> 0
  const split = (230261227 + Math.imul(i + 1, 0x9e3779b1)) >>> 0
  return replicate(seed, split)
})
assert.equal(new Set([study.seed, ...runs.map((r) => r.seed)]).size, runs.length + 1)
assert.equal(new Set([study.split, ...runs.map((r) => r.split)]).size, runs.length + 1)
function describe(values: number[]) {
  assert.equal(values.length, config.runs)
  assert(values.every(Number.isFinite))
  return {
    mean: values.reduce((s, v) => s + v, 0) / values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    positive: values.filter((v) => v > 0).length,
  }
}
const summary = {
  vsRules: describe(runs.map((r) => r.vsRules)),
  vsNone: describe(runs.map((r) => r.vsNone)),
  weighted: describe(runs.map((r) => r.weighted)),
  paired: describe(runs.map((r) => r.paired)),
  optout: byChannel((ch) => describe(runs.map((r) => r.optout[ch]))),
  optoutVsNone: byChannel((ch) => describe(runs.map((r) => r.optoutVsNone[ch]))),
  stages: segments.map(({ name }, i) => ({
    stage: name,
    vsRules: describe(runs.map((r) => r.stages[i].vsRules)),
    weighted: describe(runs.map((r) => r.stages[i].weighted)),
  })),
}
writeFileSync(
  'docs/coffeebar-lifetime-replications.json',
  JSON.stringify({ config, runs, summary }, null, 2) + '\n',
)
console.log({ vsRules: summary.vsRules, paired: summary.paired })
console.log('Elapsed seconds', ((performance.now() - started) / 1000).toFixed(2))
