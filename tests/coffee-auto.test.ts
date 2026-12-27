import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coffeeSimulation, test as testMembers } from '../lib/coffeebar-simulation'
import type { SegmentGate } from '../lib/domain'
import { simulateCoffeeRound, type CoffeeArm } from '../lib/evaluation-coffee'

const seed = 20271233

test('mixed changes only the response strength, using the original streams and formulas', () => {
  const mixed = coffeeSimulation(seed, 'mixed')
  const strong = coffeeSimulation(seed, 'heterogeneous')
  const weak = coffeeSimulation(seed, 'weak')
  const zero = coffeeSimulation(seed, 'placebo')
  const stages = new Set<string>()
  for (let i = 0; i < 1000; i++) {
    const row = mixed.next()
    const high = strong.next(),
      low = weak.next(),
      none = zero.next()
    const { id } = row.segment
    stages.add(id)
    const reference = id === 'basket' ? none : id === 'sleep' || id === 'regular' ? low : high
    assert.equal(row.segment.id, reference.segment.id)
    assert.deepEqual(row.candidates, reference.candidates)
    assert.deepEqual(row.behavior, reference.behavior)
    assert.equal(row.choices.stage, reference.choices.stage)
    assert.equal(row.choices.fine, reference.choices.fine)
    for (const action of row.candidates) {
      assert.equal(row.expected(action), reference.expected(action))
      assert.deepEqual(row.evaluate(action), reference.evaluate(action))
    }
  }
  assert.equal(stages.size, 5)
})

test('auto adds gated decisions on the same members without changing individual or earlier outcomes', () => {
  const previous = coffeeSimulation(seed, 'mixed', true)
  const gates = new Map<string, SegmentGate>()
  let forced = 0,
    draws = 0,
    members = 0
  const usable = simulateCoffeeRound(
    seed,
    'mixed',
    ({ segment, behavior, gate, autoRate, byArm, eligible }) => {
      members++
      const row = previous.next()
      assert.ok(behavior && byArm.individual && byArm.individualOff && byArm.auto && byArm.autoOff)
      assert.equal(row.segment.name, segment)
      assert.deepEqual(behavior.candidates, row.candidates)
      assert.equal(row.choices.auto, undefined)
      assert.equal(row.choices.autoOff, undefined)
      assert.equal(row.gate, undefined)
      assert.equal(row.autoRate, undefined)
      for (const [key, action] of Object.entries(row.choices)) {
        assert.equal(byArm[key as CoffeeArm]!.action, action)
      }
      assert.equal(byArm.individual.exploring, row.individualExplored)
      for (const outcome of [byArm.auto, byArm.autoOff]) {
        assert.ok(row.candidates.includes(outcome.action))
        const observed = row.evaluate(outcome.action)
        assert.equal(outcome.expectedCents, row.expected(outcome.action))
        assert.equal(outcome.costCents, observed.cost)
        assert.equal(outcome.grossCents, observed.gross)
      }
      assert.ok(autoRate !== undefined && autoRate >= 0 && autoRate <= 0.1)
      assert.equal(typeof byArm.auto.exploring, 'boolean')
      if (byArm.auto.exploring) {
        draws++
        assert.ok(autoRate > 0)
      } else assert.equal(byArm.auto.action, byArm.autoOff.action)
      if (!eligible) {
        forced++
        assert.equal(gate, undefined)
        assert.equal(autoRate, 0)
        assert.equal(byArm.auto.action, 'no_action')
      } else {
        assert.ok(gate)
        assert.equal(gate.enabled, gate.reason === 'gain')
        if (!gates.has(segment)) gates.set(segment, gate)
        assert.deepEqual(gate, gates.get(segment))
        const policy = gate.enabled ? byArm.individualOff : byArm.protected
        assert.equal(byArm.autoOff.action, policy.action)
      }
    },
    false,
    true,
  )
  assert.equal(usable, previous.usable)
  assert.equal(members, testMembers)
  assert.equal(forced, 1161)
  assert.equal(gates.size, 5)
  assert.ok(draws > 0)
})
