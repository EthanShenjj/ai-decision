import assert from 'node:assert/strict'
import { test } from 'node:test'
import oldOriginal from '../docs/coffeebar-adaptive-original.json'
import oldValidation from '../docs/coffeebar-adaptive-validation.json'
import historical from '../docs/coffeebar-individual-historical.json'
import original from '../docs/coffeebar-individual-original.json'
import placebo from '../docs/coffeebar-individual-placebo.json'
import validation from '../docs/coffeebar-individual-validation.json'
import weak from '../docs/coffeebar-individual-weak.json'
import { actionIds, segments, test as testSize, train } from '../lib/coffeebar-simulation'
import type { CoffeeConfig, EvaluationRun } from '../lib/evaluation'
import type { CoffeeRow } from '../lib/evaluation-coffee'
import { runCoffee } from '../lib/evaluation-run'
import { studies, trackIndividual } from '../lib/individual-study'

type CoffeeRun = Extract<EvaluationRun, { kind: 'coffee' }>
const archives = { validation, historical, weak, placebo, original }
const ids = ['individual', 'stage', 'adaptive', 'fine', 'individualOff', 'protected']

function checkRun(run: CoffeeRun, config: CoffeeConfig) {
  const { arms, simulation: s } = run
  const { rounds, seed, scenario } = config
  const n = rounds * testSize
  assert.deepEqual([run.kind, run.seed, s.rounds, s.scenario], ['coffee', seed, rounds, scenario])
  assert.equal(s.trained, rounds * train)
  assert.ok(s.usable > 0 && s.usable <= s.trained)
  assert.deepEqual(config.ids, ids)
  assert.deepEqual(
    arms.map((a) => a.id),
    ids,
  )
  assert.deepEqual(
    s.replay.map((a) => a.id),
    ids,
  )
  // Each round's randomized split has two remainder members, assigned afresh.
  assert.equal(
    arms.reduce((sum, a) => sum + a.n, 0),
    n,
  )
  for (const a of arms) {
    assert.ok(a.n >= rounds * Math.floor(testSize / ids.length))
    assert.ok(a.n <= rounds * Math.ceil(testSize / ids.length))
    assert.equal(a.sum, a.gross - a.cost)
  }
  assert.ok(s.roundNet)
  assert.equal(s.roundNet.length, rounds)
  for (const row of s.roundNet) {
    assert.equal(row.length, ids.length)
    assert.ok(row.every(Number.isSafeInteger))
  }
  const groups = Object.values(s.segments)
  for (const group of groups)
    assert.deepEqual(
      group.map((a) => a.id),
      ids,
    )
  for (const [i, arm] of s.replay.entries()) {
    assert.equal(arm.n, n)
    assert.equal(arm.sum, arm.gross - arm.cost)
    assert.equal(
      arm.sum,
      s.roundNet.reduce((sum, row) => sum + row[i], 0),
    )
    for (const key of ['n', 'eligible', 'sum', 'cost', 'gross'] as const)
      assert.equal(
        arm[key],
        groups.reduce((sum, group) => sum + group[i][key], 0),
      )
  }

  // Attribution compares the two frozen policies on eligible members only.
  const i = ids.indexOf('individualOff')
  const j = ids.indexOf('protected')
  assert.ok(s.individual)
  const changes = s.individual.segments
  const names = segments.map((group) => group.name).sort()
  assert.deepEqual(Object.keys(changes).sort(), names)
  assert.deepEqual(Object.keys(s.segments).sort(), names)
  let changed = 0,
    net = 0,
    expected = 0
  for (const [name, value] of Object.entries(changes)) {
    const group = s.segments[name]
    assert.equal(value.n, group[i].eligible)
    assert.equal(value.n, group[j].eligible)
    assert.ok(Number.isInteger(value.changed) && value.changed >= 0 && value.changed <= value.n)
    assert.equal(value.net, group[i].sum - group[j].sum)
    assert.ok(Math.abs(value.expected - (group[i].expected - group[j].expected)) < 0.001)
    changed += value.changed
    net += value.net
    expected += value.expected
  }
  assert.equal(changed, n - s.sameAction[i][j])
  assert.equal(net, s.replay[i].sum - s.replay[j].sum)
  assert.ok(Math.abs(expected - (s.replay[i].expected - s.replay[j].expected)) < 0.001)

  const example = s.individual.example
  assert.ok(example && changes[example.segment].changed > 0)
  const { candidates, previous, members } = example
  assert.ok(candidates.every((id) => actionIds.includes(id)))
  assert.ok(candidates.includes('no_action') && candidates.includes(previous))
  assert.equal(members.length, 2)
  assert.notEqual(members[0].action, members[1].action)
  const behaviors = members.map(({ action, views, coupon, engagement }) => {
    assert.ok(candidates.includes(action))
    assert.ok(views >= 0 && views < 20)
    assert.ok(coupon >= 0 && coupon < 100 && engagement >= 0 && engagement < 100)
    return [views, coupon, engagement]
  })
  assert.notDeepEqual(behaviors[0], behaviors[1])
}

for (const key of Object.keys(archives) as (keyof typeof archives)[]) {
  test(
    'individual ' + key + ': randomized sample, six matched policies and attribution reconcile',
    () => {
      checkRun(archives[key] as CoffeeRun, studies[key])
    },
  )
}

test('one fresh validation round reproduces archived net values and the first matched example', () => {
  const config = { ...studies.validation, rounds: 1 }
  const run = runCoffee(config)
  assert.ok(run.kind === 'coffee')
  checkRun(run, config)
  assert.deepEqual(run.simulation.roundNet![0], validation.simulation.roundNet[0])
  assert.deepEqual(run.simulation.individual!.example, validation.simulation.individual.example)
})

test('a matched example must share round, stage and eligible actions', () => {
  const study = trackIndividual()
  function visit(views: number, action: string, segment = 'A', candidates = ['menu', 'no_action']) {
    const baseline = { action: 'no_action', grossCents: 0, costCents: 0, expectedCents: 0 }
    study.visit({
      segment,
      eligible: candidates.length > 1,
      oracleCents: 0,
      behavior: { views, coupon: 0, engagement: 0, candidates },
      byArm: { protected: baseline, individualOff: { ...baseline, action } } as CoffeeRow['byArm'],
    })
  }
  visit(1, 'menu')
  study.nextRound()
  visit(2, 'no_action')
  visit(3, 'menu', 'B')
  visit(4, 'menu', 'A', ['menu', 'gift', 'no_action'])
  visit(5, 'no_action', 'A', ['no_action'])
  assert.equal(study.result.segments.A.n, 3)
  assert.equal(Boolean(study.result.example), false)
  visit(6, 'menu')
  const { example } = study.result
  assert.deepEqual(
    example?.members.map((member) => member.views),
    [2, 6],
  )
})

test('both base scenarios preserve the previous per-round returns of every shared policy', () => {
  for (const [current, prior] of [
    [original, oldOriginal],
    [historical, oldValidation],
  ] as const) {
    assert.equal(current.seed, prior.seed)
    const a = current.simulation,
      b = prior.simulation
    assert.deepEqual([a.scenario, a.rounds, a.usable], [b.scenario, b.rounds, b.usable])
    // Randomized groups have changed size. Only the full matched replays are comparable.
    for (const id of ['adaptive', 'stage', 'protected']) {
      const i = a.replay.findIndex((arm) => arm.id === id)
      const j = b.replay.findIndex((arm) => arm.id === id)
      assert.deepEqual(
        a.roundNet.map((row) => row[i]),
        b.roundNet.map((row) => row[j]),
        id,
      )
      assert.deepEqual(a.replay[i], b.replay[j])
    }
  }
})
