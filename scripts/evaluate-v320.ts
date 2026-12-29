// Paired synthetic trials: do not attribute the simulated differences to real 1772 users.
import assert from 'node:assert/strict'
import { adaptiveCoffeebarExperiment, coffeebarExperiment } from '../lib/coffeebar-v310'
import type { Policy } from '../lib/domain'
import { probabilities, rounds, size, simulate, type Scene } from './coffeebar-simulation'

const args = process.argv.slice(2)
const positional = args.filter((arg) => arg !== '--stress')
assert.ok(positional.length <= 1, 'Use evaluate-v320.ts [seed] [--stress]')
const seed = Number(positional[0] ?? 1772)
const fixed = coffeebarExperiment()
const adaptive = adaptiveCoffeebarExperiment()
const { coldStart, ...allocation } = fixed.experiment!
const { coldStart: adaptiveGuard, ...adaptiveAllocation } = adaptive.experiment!
assert.deepEqual(allocation, adaptiveAllocation)
assert.deepEqual(fixed.features, adaptive.features)
assert.deepEqual(fixed.actions, adaptive.actions)
assert.ok(!coldStart?.adaptive && adaptiveGuard?.adaptive)

function counter() {
  return {
    counts: { ai: 0, manual: 0, holdout: 0 },
    hits: { ai: 0, manual: 0, holdout: 0 },
    modes: { baseline: 0, explore: 0, released: 0 },
    planned: 0,
  }
}

function summarize({ counts, hits, modes, planned }: ReturnType<typeof counter>) {
  // A released decision delegates to the model. It has no cold-start
  // exploration plan and does not belong in the protected-user denominator.
  const protectedCount = modes.baseline + modes.explore
  assert.equal(counts.ai, protectedCount + modes.released)
  return {
    counts,
    hits,
    modes,
    protected: protectedCount,
    planPercent: protectedCount ? planned / protectedCount : null,
    ai: hits.ai / counts.ai,
    manual: hits.manual / counts.manual,
    holdout: hits.holdout / counts.holdout,
  }
}

function trial(policy: Policy, scene: Scene) {
  const guard = policy.experiment!.coldStart!
  const total = counter()
  const rows = Array.from({ length: rounds }, counter)
  const assignments: string[] = []
  const result = simulate(policy, scene, seed, ({ n, arm, converted, audit }) => {
    // Compare individual assignments as well as the observed outcomes in both controls.
    assignments.push(arm === 'ai' ? arm : arm + Number(converted))
    const batch = rows[Math.floor(n / size)]
    if (audit && audit.mode !== 'released') {
      if (guard.adaptive) assert.ok(audit.adaptive)
      const plan = audit.adaptive?.explorePercent ?? guard.explorePercent
      assert.ok(Number.isFinite(plan) && plan >= 0 && plan <= 100)
      total.planned += plan
      batch.planned += plan
    }
    for (const c of [batch, total]) {
      c.counts[arm]++
      if (converted) c.hits[arm]++
      if (audit) c.modes[audit.mode]++
    }
  })
  const batches = rows.map((row, i) => ({ batch: i + 1, ...summarize(row) }))
  const overall = summarize(total)
  const first = batches[0]
  // Reconcile independent per-batch counters with the actual settled report.
  for (const [key, counts] of [
    ['first', first],
    ['overall', overall],
  ] as const) {
    assert.deepEqual(result[key].modes, counts.modes)
    for (const { arm, assigned, converted } of result[key].arms) {
      assert.equal(counts.counts[arm], assigned)
      assert.equal(counts.hits[arm], converted)
    }
  }
  return {
    assignments,
    summary: {
      first: { ...result.first, ...first },
      overall: { ...result.overall, ...overall },
      batches,
    },
  }
}

function compare(scene: Scene) {
  const before = trial(fixed, scene)
  const after = trial(adaptive, scene)
  assert.deepEqual(before.assignments, after.assignments)
  const v310 = before.summary,
    v320 = after.summary
  return {
    v310,
    v320,
    changeFirst: v320.first.ai - v310.first.ai,
    changeOverall: v320.overall.ai - v310.overall.ai,
  }
}

console.log(
  JSON.stringify(
    {
      source: 'synthetic-only',
      seed,
      rounds,
      size,
      probabilities,
      allocation,
      coldStart,
      adaptiveGuard,
      profile: compare('profile'),
      behavior: compare('behavior'),
      missing: compare('missing'),
      ...(args.includes('--stress') && { noise: compare('noise') }),
    },
    null,
    2,
  ),
)
