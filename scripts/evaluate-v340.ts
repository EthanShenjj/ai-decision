// Synthetic only. A shared random draw per user holds every potential response
// and purchase fixed across policy versions. Only selected outcomes are learned.
import assert from 'node:assert/strict'
import { upliftCoffeebarExperiment, verifiedCoffeebarExperiment } from '../lib/coffeebar-v310'
import { simulate, type Scene } from './coffeebar-simulation'

const scenes: Scene[] = ['behavior', 'noise', 'sparse', 'harm']
const scenario = process.argv[2] as Scene | undefined
const trials = Number(process.argv[3] ?? 1)
assert.ok(!scenario || scenes.includes(scenario))
assert.ok(Number.isInteger(trials) && trials >= 1 && trials <= 100)
const economics = { sendCostCents: 5, aiCostCents: 3 }
const synthetic = { orderCents: 3000, purchaseRate: 0.25 }

for (const scene of scenario ? [scenario] : scenes) {
  for (let seed = 1772; seed < 1772 + trials; seed++) {
    let previous: string[] | undefined
    for (const policy of [verifiedCoffeebarExperiment(), upliftCoffeebarExperiment()]) {
      const version = policy.experiment!.uplift ? 'v340' : 'v330'
      policy.experiment!.economics = economics
      const groups: string[] = []
      const { overall: o } = simulate(
        policy,
        scene,
        seed,
        ({ arm, converted }) => groups.push(arm === 'ai' ? arm : arm + Number(converted)),
        synthetic,
      )
      if (previous) assert.deepEqual(groups, previous)
      previous = groups
      assert.ok(o.impact)
      console.log(
        JSON.stringify({
          source: 'synthetic',
          version,
          seed,
          scene,
          economics,
          synthetic,
          ai: o.ai,
          manual: o.manual,
          holdout: o.holdout,
          delta: o.delta,
          expected: o.expected,
          training: o.training,
          released: o.modes!.released,
          suppressed: o.suppressed,
          impact: o.impact,
        }),
      )
    }
  }
}
