// Run with node scripts/run.mjs tsx scripts/coffeebar-uplift.ts > docs/coffeebar-uplift.json
// Optional sensitivity analysis: append --stress and save to docs/coffeebar-uplift-stress.json.
// All members are simulated. The original seed is a replay check, not a 21st replicate.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import {
  actionIds,
  coffeeSimulation,
  minSamples,
  personal,
  segments,
  test,
  train,
} from '../lib/coffeebar-simulation'

const originalSeed = 20261226
type Direction = -1 | 0 | 1
const policies = ['uplift', 'explore10', 'stage', 'personal', 'none'] as const
type Strategy = (typeof policies)[number]
const differences =
  process.argv.includes('--differences') && !process.argv.includes('--stress')
    ? [
        '种子,模拟会员,会员阶段,可选路径,分群最优,因果决策,因果所选路径预计增量（元）,分群净收益（元）,因果净收益（元）,因果减分群（元）',
      ]
    : undefined

function metrics() {
  return {
    n: 0,
    paid: 0,
    gross: 0,
    cost: 0,
    net: 0,
    allocation: Object.fromEntries(actionIds.map((id) => [id, 0])),
  }
}
type Metrics = ReturnType<typeof metrics>
function byPolicy<T>(fn: (key: Strategy) => T) {
  return Object.fromEntries(policies.map((k) => [k, fn(k)])) as Record<Strategy, T>
}
function trial(seed: number, direction: Direction) {
  const { usable, next } = coffeeSimulation(
    seed,
    direction === 1 ? 'higher' : direction === -1 ? 'lower' : 'base',
  )
  const totals = byPolicy(metrics)
  const groups = Object.fromEntries(segments.map((s) => [s.id, byPolicy(metrics)]))
  let explored = 0,
    forced = 0,
    changed = 0
  for (let i = 0; i < test; i++) {
    const { segment, main, choices, evaluate, explored: wasExplored } = next()
    if (main.blocked) forced++
    if (wasExplored) explored++
    const { stage } = choices
    if (stage !== main.action) changed++
    if (differences && seed !== originalSeed && stage !== main.action) {
      const estimate = main.scores.find((s) => s.id === main.action)!.uplift!.effectCents
      assert.ok(estimate != null && main.uplift)
      const a = evaluate(main.action).net,
        b = evaluate(stage).net
      differences.push(
        [
          seed,
          'SIMCB' + String(train + i + 1).padStart(6, '0'),
          segment.name,
          main.uplift.candidates.join('|'),
          stage,
          main.action,
          (estimate / 100).toFixed(4),
          (b / 100).toFixed(2),
          (a / 100).toFixed(2),
          ((a - b) / 100).toFixed(2),
        ].join(','),
      )
    }
    for (const k of policies) {
      const action = choices[k]
      const { gross, cost, net } = evaluate(action)
      for (const result of [totals[k], groups[segment.id][k]]) {
        result.n++
        result.paid += Number(gross > 0)
        result.gross += gross
        result.cost += cost
        result.net += net
        result.allocation[action]++
      }
    }
  }
  for (const m of Object.values(totals)) {
    assert.equal(m.n, test)
    assert.equal(m.net, m.gross - m.cost)
    assert.equal(
      Object.values(m.allocation).reduce((a, b) => a + b),
      test,
    )
  }
  return { seed, usable, explored, forced, changed, totals, groups }
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
const mean = (a: number[]) => sum(a) / a.length
function combine(batch: Record<Strategy, Metrics>[]) {
  const baseline = sum(batch.map((v) => v.none.net))
  return byPolicy((k) => {
    const total = (field: Exclude<keyof Metrics, 'allocation'>) => sum(batch.map((b) => b[k][field]))
    const n = total('n')
    const net = total('net')
    const paid = total('paid')
    const allocation = Object.fromEntries(
      actionIds.map((a) => [a, sum(batch.map((b) => b[k].allocation[a]))]),
    )
    return {
      n,
      paid,
      contacted: n - allocation.no_action,
      grossCents: total('gross'),
      costCents: total('cost'),
      netCents: net,
      incrementalCents: net - baseline,
      payRate: paid / n,
      incrementalCentsPerMember: (net - baseline) / n,
      allocation,
    }
  })
}
function summarize(trials: ReturnType<typeof trial>[]) {
  return {
    totals: combine(trials.map((r) => r.totals)),
    segments: Object.fromEntries(
      segments.map((s) => [s.name, combine(trials.map((r) => r.groups[s.id]))]),
    ),
  }
}
function compare(runs: ReturnType<typeof trial>[], a: Strategy, b: Strategy) {
  const deltas = runs.map(({ totals: m }) => m[a].net - m[b].net)
  const avg = mean(deltas)
  // Paired two-sided 95% t interval across seeds (df=19), cents per 20k.
  const half = 2.093024 * Math.sqrt(mean(deltas.map((x) => (x - avg) ** 2)) / (deltas.length - 1))
  const ref = combine(runs.map((r) => r.totals))[b]
  return {
    wins: deltas.filter((n) => n > 0).length,
    ties: deltas.filter((n) => n === 0).length,
    losses: deltas.filter((n) => n < 0).length,
    meanDeltaCents: avg,
    ci95Cents: [avg - half, avg + half],
    relativeNetChange: sum(deltas) / ref.netCents,
    relativeIncrementalChange: sum(deltas) / ref.incrementalCents,
  }
}
function report(direction: Direction) {
  const runs = Array.from({ length: 20 }, (_, i) => trial(originalSeed + 10007 * (i + 1), direction))
  let original
  if (!direction) {
    const replay = trial(originalSeed, 0)
    assert.equal(replay.usable, 75484)
    assert.equal(replay.totals.personal.net, 15231860)
    assert.equal(replay.totals.stage.net, 15267380)
    original = { seed: originalSeed, usable: replay.usable, ...summarize([replay]) }
    const archived = runs.map(({ seed, usable, totals: m }) => [
      seed,
      usable,
      m.personal,
      m.stage,
      m.none,
    ])
    // SHA-256 of these fields in .data/coffeebar/benchmark/results.json, kept here
    // so replay verification also works without the ignored local data directory.
    assert.equal(
      createHash('sha256').update(JSON.stringify(archived)).digest('hex'),
      '9661c48dd2136bb4396baef0c42ce7195b47e55d075988eb8c7c8ba49289282a',
    )
  }
  return {
    train,
    test,
    hours: personal.hours,
    minSamples,
    exploreBps: { uplift: 0, explore10: 1000 },
    ...(direction ? { direction } : { original }),
    summary: summarize(runs),
    upliftVsStage: compare(runs, 'uplift', 'stage'),
    explore10VsStage: compare(runs, 'explore10', 'stage'),
    upliftVsPersonal: compare(runs, 'uplift', 'personal'),
    runs: runs.map(({ groups: _, totals, ...r }) => ({ ...r, totals: combine([totals]) })),
  }
}
const output = process.argv.includes('--stress')
  ? {
      syntheticSensitivityOnly: true,
      addedProbability:
        'direction * (sms_allowed ? 0.54 : -0.46) * (stage === "沉默会员" ? 0.05 : 0.10)',
      higherBaselineWithSmsOptIn: report(1),
      lowerBaselineWithSmsOptIn: report(-1),
    }
  : report(0)
if (differences && 'runs' in output) {
  assert.equal(differences.length - 1, sum(output.runs.map((r) => r.changed)))
  mkdirSync('.data/coffeebar', { recursive: true })
  writeFileSync('.data/coffeebar/uplift-differences.csv', '\ufeff' + differences.join('\r\n') + '\r\n')
}
console.log(JSON.stringify(output, null, 2))
