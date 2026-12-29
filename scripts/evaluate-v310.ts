// Original V3.0 / V3.1 paired simulation. Keep its JSON output stable.
import assert from 'node:assert/strict'
import base from '../examples/coffeebar-0682.json'
import { coffeebarExperiment } from '../lib/coffeebar-v310'
import { schema, type Policy } from '../lib/domain'
import { simulate as run, type Scene, probabilities, size, rounds } from './coffeebar-simulation'

const seed = Number(process.argv[2] ?? 1772)
const simulate = (p: Policy, scene: Scene) => run(p, scene, seed)
const v310 = coffeebarExperiment()
const { coldStart, ...allocation } = v310.experiment!
const v300 = schema.parse({ ...base, experiment: allocation })

function compare(before: ReturnType<typeof simulate>, after: ReturnType<typeof simulate>) {
  for (const key of ['first', 'overall'] as const) {
    assert.equal(before[key].arms[0].assigned, after[key].arms[0].assigned)
    assert.deepEqual(before[key].arms.slice(1), after[key].arms.slice(1))
  }
  return {
    v300: before,
    v310: after,
    changeFirst: after.first.ai - before.first.ai,
    changeOverall: after.overall.ai - before.overall.ai,
  }
}

// V3.0 has no login-history inputs, so it sees the two sparse scenarios identically.
const sparse = simulate(v300, 'missing')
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
      profile: compare(simulate(v300, 'profile'), simulate(v310, 'profile')),
      behavior: compare(sparse, simulate(v310, 'behavior')),
      missing: compare(sparse, simulate(v310, 'missing')),
    },
    null,
    2,
  ),
)
