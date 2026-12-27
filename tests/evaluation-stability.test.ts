import assert from 'node:assert/strict'
import { test } from 'node:test'
import fresh from '../docs/coffeebar-adaptive-validation.json'
import reference from '../docs/coffeebar-adaptive-original.json'
import original from '../docs/coffeebar-evaluation.json'
import { type EvaluationRun, adaptiveConfig } from '../lib/evaluation'
import { pairedReplay, analyze, evaluationRows } from '../lib/evaluation-report'

test('validation is disjoint from prior seeds and both aggregate and round data reconcile', () => {
  const run = fresh as EvaluationRun
  const s = run.simulation!
  assert.equal(s.rounds, 100)
  assert.equal(s.roundNet!.length, s.rounds)
  assert.equal(run.seed, adaptiveConfig.seed)
  assert.ok(original.seed + 10007 * original.simulation.rounds < run.seed)
  assert.deepEqual(
    run.arms.map((a) => a.id),
    adaptiveConfig.ids,
  )
  for (const [i, arm] of s.replay.entries()) {
    assert.equal(
      arm.sum,
      s.roundNet!.reduce((sum, row) => sum + row[i], 0),
    )
    assert.equal(arm.n, 2_000_000)
    assert.equal(run.arms[i].n, 400_000)
    assert.equal(
      Object.values(s.segments).reduce((sum, row) => sum + row[i].contacts!, 0),
      arm.contacts,
    )
    assert.equal(
      Object.values(s.segments).reduce((sum, row) => sum + (row[i].explorationCost ?? 0), 0),
      arm.explorationCost ?? 0,
    )
    assert.ok((arm.explorationCost ?? 0) <= arm.cost)
  }
  assert.ok(s.replay[0].explorations! > 0 && s.replay[0].explorations! < s.replay[3].explorations!)
  const csv = evaluationRows(run, analyze(run, 0, 1, 0.95))
  assert.equal(csv.at(-1)![0], 100)
  assert.equal(csv.at(-1)![1], run.seed + 100 * 10007)
})

test('a positive paired mean does not imply a stable advantage, ties stay in the denominator', () => {
  const s = (fresh as EvaluationRun).simulation!
  const guarded = pairedReplay(s, 2, 1, 0.95)
  assert.deepEqual([guarded.wins, guarded.ties, guarded.losses], [17, 69, 14])
  assert.ok(guarded.mean > 0 && guarded.test!.low < 0 && !guarded.stable)
  const adaptive = pairedReplay(s, 0, 1, 0.95)
  assert.equal(adaptive.wins, 10)
  assert.ok(adaptive.test!.high < 0 && !adaptive.stable)
  assert.ok(pairedReplay(s, 0, 3, 0.95).stable)
  const fewWins = pairedReplay(s, 2, 4, 0.95)
  assert.ok(fewWins.test!.low > 0 && !fewWins.stable)
  assert.equal(pairedReplay({ ...s, rounds: 1, roundNet: [s.roundNet![0]] }, 0, 1, 0.95).test, null)
})

test('old-seed comparison keeps segment and both original AI baselines unchanged', () => {
  for (const arm of original.simulation.replay.filter((x) =>
    ['stage', 'uplift', 'explore10'].includes(x.id),
  )) {
    const other = reference.simulation.replay.find((x) => x.id === arm.id)!
    for (const key of ['sum', 'cost', 'paid', 'n', 'hits'] as const) assert.equal(other[key], arm[key])
  }
})
