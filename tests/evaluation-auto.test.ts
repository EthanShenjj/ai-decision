import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import original from '../docs/coffeebar-individual-original.json'
import { autoStudies } from '../lib/auto-study'
import { segments, test as size, train } from '../lib/coffeebar-simulation'
import { randomGroups, type EvaluationRun } from '../lib/evaluation'
import { runCoffee, runCoffeePaced } from '../lib/evaluation-run'

type Study = keyof typeof autoStudies
const ids = ['auto', 'stage', 'individual', 'fine', 'autoOff', 'individualOff']
const names = segments.map((s) => s.name).sort()

function archive(key: Study) {
  const run: EvaluationRun = JSON.parse(readFileSync('docs/coffeebar-auto-' + key + '.json', 'utf8'))
  assert.equal(run.kind, 'coffee')
  return run
}

test('paced replay with the shared response model reproduces the independently fitted archive', async () => {
  const progress: number[] = []
  const result = await runCoffeePaced({ ...autoStudies.mixed, rounds: 2 }, (n) => progress.push(n))
  const saved = archive('mixed').simulation
  assert.deepEqual(progress, [1, 2])
  assert.deepEqual(result.simulation?.roundNet, saved.roundNet!.slice(0, 2))
  assert.deepEqual(result.simulation?.auto?.enabledByRound, saved.auto!.enabledByRound.slice(0, 2))
})

for (const key of Object.keys(autoStudies) as Study[]) {
  test(
    'auto ' + key + ': randomized totals, paired rounds, gates and exploration losses reconcile',
    () => {
      const run = archive(key)
      const { seed, scenario, rounds } = autoStudies[key]
      const { arms, simulation: s } = run
      const n = rounds * size
      assert.deepEqual(
        [run.seed, s.scenario, s.rounds, s.trained],
        [seed, scenario, rounds, train * rounds],
      )
      assert.ok(s.usable > 0 && s.usable <= s.trained)
      assert.deepEqual(autoStudies[key].ids, ids)
      assert.deepEqual(
        arms.map((a) => a.id),
        ids,
      )
      assert.deepEqual(
        s.replay.map((a) => a.id),
        ids,
      )
      assert.ok(s.auto && s.roundNet)
      assert.equal(s.roundNet.length, rounds)
      assert.equal(s.auto.enabledByRound.length, rounds)
      assert.deepEqual(Object.keys(s.auto.segments).sort(), names)
      assert.deepEqual(Object.keys(s.segments).sort(), names)

      // Reconstruct only the random labels, without fitting any models.
      const sizes = ids.map(() => 0)
      for (const [r, values] of s.roundNet.entries()) {
        assert.equal(values.length, ids.length)
        assert.ok(values.every(Number.isSafeInteger))
        const trial = seed + 10007 * (r + 1)
        for (const group of randomGroups(size, ids.length, (trial ^ 0x91e10da5) >>> 0)) sizes[group]++
        const enabled: string[] = s.auto.enabledByRound[r]
        assert.equal(new Set(enabled).size, enabled.length)
        assert.ok(enabled.every((name) => names.includes(name)))
      }
      assert.deepEqual(
        arms.map((a) => a.n),
        sizes,
      )
      assert.equal(
        arms.reduce((sum, a) => sum + a.n, 0),
        n,
      )
      const groups = Object.values(s.segments)
      for (const [i, arm] of s.replay.entries()) {
        const assigned = arms[i]
        assert.equal(assigned.sum, assigned.gross - assigned.cost)
        assert.equal(arm.n, n)
        assert.equal(arm.sum, arm.gross - arm.cost)
        assert.equal(
          arm.sum,
          s.roundNet.reduce((sum, row) => sum + row[i], 0),
        )
        for (const k of ['paid', 'gross', 'cost', 'sumSquares'] as const)
          assert.ok(assigned[k] >= 0 && assigned[k] <= arm[k])
        for (const k of [
          'n',
          'sum',
          'sumSquares',
          'paid',
          'gross',
          'cost',
          'contacts',
          'eligible',
          'hits',
          'explorations',
          'explorationCost',
        ] as const)
          assert.equal(
            arm[k] ?? 0,
            groups.reduce((sum, group) => sum + (group[i][k] ?? 0), 0),
          )
        assert.equal(s.sameAction[i][i], n)
        for (const [j, same] of s.sameAction[i].entries()) {
          assert.equal(same, s.sameAction[j][i])
          assert.ok(same >= n - arm.eligible && same <= n)
        }
      }

      let active = 0
      for (const [name, stats] of Object.entries(s.auto.segments)) {
        const group = s.segments[name]
        assert.deepEqual(
          group.map((a) => a.id),
          ids,
        )
        const [auto, stage, individual, , autoOff, individualOff] = group
        const enabled: number = s.auto.enabledByRound.filter((list) => list.includes(name)).length
        assert.equal(stats.enabledRounds, enabled)
        assert.ok(stats.replicatedRounds >= 0 && stats.replicatedRounds <= enabled)
        assert.ok(stats.insufficientRounds >= 0 && stats.insufficientRounds <= rounds - enabled)
        assert.ok(group.every((arm) => arm.eligible === stats.eligible && arm.n === auto.n))
        assert.ok(stats.active >= enabled && stats.active <= stats.eligible)
        if (!enabled) assert.equal(stats.active, 0)
        if (enabled === rounds) assert.equal(stats.active, stats.eligible)
        assert.ok(stats.changed >= 0 && stats.changed <= stats.active)
        active += stats.active
        assert.equal(stats.stageNet, auto.sum - stage.sum)
        assert.equal(stats.gateNet, autoOff.sum - individualOff.sum)
        // Expected net can have fractional cents, accumulated in different orders.
        assert.ok(Math.abs(stats.gateExpected - (autoOff.expected - individualOff.expected)) < 0.01)
        assert.equal(stats.priorLoss, individualOff.sum - individual.sum)
        assert.equal(stats.exploreLoss, autoOff.sum - auto.sum)
        assert.equal(auto.sum - individual.sum, stats.gateNet + stats.priorLoss - stats.exploreLoss)
      }
      // Frozen policies can only differ when personalization is disabled.
      assert.ok(n - s.sameAction[4][5] <= s.replay[4].eligible - active)
      for (const [live, frozen] of [
        [0, 4],
        [2, 5],
      ])
        assert.ok(n - s.sameAction[live][frozen] <= s.replay[live].explorations!)
    },
  )
}

test('mixed reuses the matching stage from the strong, weak and zero-effect runs', () => {
  const mixed = archive('mixed').simulation
  const strong = archive('strong').simulation
  const weak = archive('weak').simulation
  const base = archive('base').simulation
  for (const { id, name } of segments) {
    const source = id === 'basket' ? base : id === 'sleep' || id === 'regular' ? weak : strong
    assert.deepEqual(mixed.segments[name], source.segments[name])
    assert.deepEqual(mixed.auto!.segments[name], source.auto!.segments[name])
    assert.deepEqual(
      mixed.auto!.enabledByRound.map((list) => list.includes(name)),
      source.auto!.enabledByRound.map((list) => list.includes(name)),
    )
  }
})

test('the six report rows separate exploration losses from amounts paid for exploration', async () => {
  const { autoComparisons } = await import('../lib/auto-archive')
  const reports = autoComparisons(0, 2, 0.95)
  assert.deepEqual(
    reports.map(({ run }) => run.simulation.scenario).sort(),
    Object.values(autoStudies)
      .map((s) => s.scenario)
      .sort(),
  )
  for (const { run, paired, trial, gateDelta, priorLoss, loss, cost, priorCost } of reports) {
    const { replay, roundNet, rounds } = run.simulation
    const [a, , b] = run.arms
    assert.equal(trial.delta, a.sum / a.n - b.sum / b.n)
    assert.deepEqual(
      paired.deltas,
      roundNet!.map((r) => r[0] - r[2]),
    )
    assert.ok(Math.abs(paired.mean - (gateDelta + priorLoss - loss)) < 1e-7)
    assert.equal(cost, replay[0].explorationCost! / rounds)
    assert.equal(priorCost, replay[2].explorationCost! / rounds)
  }
})

test('two frozen arms in reversed order preserve the first historical base round', () => {
  const run = runCoffee({
    seed: original.seed,
    scenario: 'base',
    rounds: 1,
    ids: ['individualOff', 'autoOff'],
  })
  assert.equal(run.kind, 'coffee')
  const s = run.simulation
  assert.deepEqual(
    run.arms.map((a) => [a.id, a.n]),
    [
      ['individualOff', size / 2],
      ['autoOff', size / 2],
    ],
  )
  const old = original.simulation
  const first = (id: string) => old.roundNet[0][old.replay.findIndex((a) => a.id === id)]
  assert.deepEqual(s.roundNet, [[first('individualOff'), first('protected')]])
  assert.ok(s.auto && !s.individual)
  assert.ok(s.replay.every((arm) => arm.n === size && arm.explorations === undefined))
})
