import assert from 'node:assert/strict'
import { test } from 'node:test'
import archive from '../docs/coffeebar-evaluation.json'
import previous from '../docs/coffeebar-uplift.json'
import {
  coffeeNames,
  defaultConfig,
  emptyArm,
  randomGroups,
  recordOutcome,
  validSeed,
  type CoffeeConfig,
  type Simulation,
} from '../lib/evaluation'
import { simulateCoffeeRound, type CoffeeArm } from '../lib/evaluation-coffee'
import { runCoffee } from '../lib/evaluation-run'

test('balanced labels cover each member once, including uint32 boundaries and short final blocks', () => {
  for (const seed of [0, 0xffffffff]) {
    assert.ok(validSeed(seed))
    for (const [n, count] of [
      [2, 2],
      [6, 6],
      [7, 6],
      [13, 5],
      [20000, 6],
    ]) {
      const labels = randomGroups(n, count, seed)
      assert.deepEqual(labels, randomGroups(n, count, seed))
      assert.equal(labels.length, n)
      const sizes = Array(count).fill(0)
      for (const label of labels) {
        assert.ok(Number.isInteger(label) && label >= 0 && label < count)
        sizes[label]++
      }
      assert.equal(Math.min(...sizes), Math.floor(n / count))
      assert.equal(Math.max(...sizes), Math.ceil(n / count))
      assert.equal(sizes.filter((v) => v > Math.floor(n / count)).length, n % count)
    }
  }
  const bonus = new Set<number>()
  for (let seed = 0; seed < 40; seed++) {
    const labels = randomGroups(7, 6, seed)
    bonus.add(labels.find((id, i) => labels.indexOf(id) !== i)!)
  }
  assert.equal(bonus.size, 6)
})

test('invalid assignments and configuration fail before simulation', () => {
  for (const seed of [-1, 2 ** 32, 1.5, Infinity, NaN]) {
    assert.equal(validSeed(seed), false)
    assert.throws(() => randomGroups(10, 2, seed), RangeError)
    assert.throws(() => runCoffee({ ...defaultConfig, seed }), RangeError)
  }
  for (const [n, count] of [
    [5, 6],
    [10, 1],
    [10, 7],
    [10, 2.5],
    [2.5, 2],
    [Infinity, 2],
  ])
    assert.throws(() => randomGroups(n, count, 0), RangeError)
  for (const rounds of [0, -1, 1.1, 101])
    assert.throws(() => runCoffee({ ...defaultConfig, rounds }), RangeError)
  for (const bad of [
    { ids: [] },
    { ids: ['stage'] },
    { ids: ['none', 'stage', 'none'] },
    { ids: [...defaultConfig.ids, 'protected', 'adaptive'] },
    { ids: ['rules', 'toString'] },
    { ids: ['uplift', 'other'] },
    { scenario: '__proto__' },
    { scenario: 'other' },
  ])
    assert.throws(() => runCoffee({ ...defaultConfig, ...bad } as CoffeeConfig), RangeError)
})

test('both optimized strategies can enter the same randomized run without changing default arms', () => {
  const ids: CoffeeArm[] = ['adaptive', 'stage', 'rules', 'none', 'explore10', 'protected']
  const out = runCoffee({ ...defaultConfig, rounds: 1, ids })
  assert.equal(out.kind, 'coffee')
  assert.deepEqual(
    out.arms.map((a) => a.id),
    ids,
  )
  assert.equal(out.arms[0].name, '优化 AI（自适应探索）')
  assert.equal(out.arms[5].name, '优化 AI（关闭探索）')
  assert.equal(
    out.arms.reduce((n, a) => n + a.n, 0),
    previous.test,
  )
  const { replay, sameAction } = out.simulation
  assert.deepEqual(
    replay.map((a) => a.id),
    ids,
  )
  for (const arm of replay) {
    assert.equal(arm.n, previous.test)
    assert.equal(arm.eligible, previous.test - previous.runs[0].forced)
  }
  assert.ok(sameAction[0][5] < previous.test)
  assert.deepEqual(defaultConfig.ids, ['uplift', 'stage', 'rules', 'none', 'explore10'])
})

test('per-member second moment includes unpaid contacts and costly conversions', () => {
  const a = emptyArm('rules', '规则')
  recordOutcome(a, 0, 6)
  recordOutcome(a, 500, 906)
  recordOutcome(a, 3400, 1)
  assert.deepEqual(a, {
    id: 'rules',
    name: '规则',
    n: 3,
    sum: 2987,
    sumSquares: 6 ** 2 + 406 ** 2 + 3399 ** 2,
    paid: 2,
    gross: 3900,
    cost: 913,
  })
})

// Floating-point expected values have sub-cent rounding error across partitions.
function checkReplay(
  s: Pick<Simulation, 'segments' | 'replay' | 'sameAction'>,
  n: number,
  forced: number,
  reference: typeof previous.summary.totals,
  rulesNet: number,
) {
  const groups = Object.values(s.segments)
  assert.equal(groups.length, 5)
  const oracle = s.replay[0].expected + s.replay[0].regret
  const none = s.replay.findIndex((a) => a.id === 'none')
  for (const [i, arm] of s.replay.entries()) {
    if (arm.id === 'rules') assert.equal(arm.sum, rulesNet)
    else {
      const ref = reference[arm.id as keyof typeof reference]
      assert.deepEqual(
        [arm.sum, arm.gross, arm.cost, arm.paid],
        [ref.netCents, ref.grossCents, ref.costCents, ref.paid],
      )
      assert.equal(s.sameAction[i][none], n - ref.contacted)
    }
    assert.equal(arm.n, n)
    assert.equal(arm.eligible, n - forced)
    assert.ok(arm.hits <= arm.eligible && arm.regret >= 0)
    assert.ok(Math.abs(arm.expected + arm.regret - oracle) < 0.001)
    assert.equal(s.sameAction[i][i], n)
    for (const [j, amount] of s.sameAction[i].entries()) {
      assert.equal(amount, s.sameAction[j][i])
      assert.ok(amount >= forced && amount <= n)
    }
    for (const group of groups) assert.equal(group[i].id, arm.id)
    for (const key of [
      'n',
      'sum',
      'sumSquares',
      'paid',
      'gross',
      'cost',
      'eligible',
      'hits',
      'expected',
      'regret',
    ] as const) {
      const subtotal = groups.reduce((x, g) => x + g[i][key], 0)
      assert.ok(Math.abs(subtotal - arm[key]) < 0.001, arm.id + ' ' + key)
    }
  }
  const regular = s.segments['高频熟客'].find((a) => a.id === 'none')!
  assert.ok(regular.n > regular.eligible)
  assert.equal(regular.hits, regular.eligible)
  assert.equal(regular.regret, 0)
}

test('reordered six-arm run observes just one randomized outcome and replays all arms separately', () => {
  const ids: CoffeeArm[] = ['none', 'personal', 'stage', 'explore10', 'rules', 'uplift']
  const progress: number[] = []
  const out = runCoffee({ ...defaultConfig, rounds: 1, ids }, (n) => progress.push(n))
  assert.equal(out.kind, 'coffee')
  assert.deepEqual(progress, [1])
  const s = out.simulation
  const first = previous.runs[0]
  assert.equal(s.trained, previous.train)
  assert.equal(s.usable, first.usable)
  checkReplay(s, previous.test, first.forced, first.totals, 14361930)
  assert.equal(s.sameAction[ids.indexOf('uplift')][ids.indexOf('stage')], previous.test - first.changed)
  assert.deepEqual(
    s.replay.map((a) => a.id),
    ids,
  )

  // Reconstruct each arm from disjoint indices on a fresh copy of the first
  // stream, so leaking replay rows or excluding forced skips changes the result.
  const groups = randomGroups(previous.test, ids.length, (first.seed ^ 0x91e10da5) >>> 0)
  const expected = ids.map((id) => emptyArm(id, coffeeNames[id]))
  let i = 0
  simulateCoffeeRound(first.seed, 'base', (row) => {
    const arm = groups[i++]
    const o = row.byArm[ids[arm]]
    assert.ok(o)
    recordOutcome(expected[arm], o.grossCents, o.costCents)
  })
  assert.equal(i, previous.test)
  assert.deepEqual(out.arms, expected)
  assert.equal(
    out.arms.reduce((n, a) => n + a.n, 0),
    previous.test,
  )
})

test('five-arm archive preserves the 20 paired CoffeeBar baselines without pooling randomized arms', () => {
  const { simulation: s, arms } = archive
  const n = previous.runs.length * previous.test
  assert.equal(archive.seed, defaultConfig.seed)
  assert.equal(s.scenario, defaultConfig.scenario)
  assert.deepEqual(
    arms.map((a) => a.id),
    defaultConfig.ids,
  )
  assert.deepEqual(
    s.replay.map((a) => a.id),
    defaultConfig.ids,
  )
  assert.equal(s.rounds, previous.runs.length)
  assert.equal(s.trained, previous.train * s.rounds)
  assert.equal(
    s.usable,
    previous.runs.reduce((sum, r) => sum + r.usable, 0),
  )
  checkReplay(
    s,
    n,
    previous.runs.reduce((sum, r) => sum + r.forced, 0),
    previous.summary.totals,
    294739442,
  )
  assert.equal(s.sameAction[0][1], n - previous.runs.reduce((sum, r) => sum + r.changed, 0))
  for (const a of arms) {
    assert.equal(a.n, n / arms.length)
    assert.equal(a.sum, a.gross - a.cost)
    assert.ok(a.paid <= a.n && a.sumSquares >= a.sum ** 2 / a.n)
  }
})
