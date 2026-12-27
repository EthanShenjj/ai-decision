import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import previous from '../docs/learning-v203.json'
import { DEFAULT_ADAPTIVE_CEILING_BPS } from '../lib/domain'
import { probeRate } from '../lib/drift'
import { run, pace, budget, ceiling, scenarios, type Name } from './pay-comparison'
export { scenarios }

function pair(name: Name, seed: number) {
  const fixed = run(name, seed, false)
  const dynamic = run(name, seed, true)
  return { name, seed, fixed, dynamic }
}
export type Pair = ReturnType<typeof pair>

assert.equal(DEFAULT_ADAPTIVE_CEILING_BPS, ceiling)
assert.equal(probeRate, previous.probeRate)
const offset = Number(process.env.V205_START ?? 0)
assert.ok(Number.isInteger(offset) && offset >= 0)
let index = 0
for (const name of Object.keys(scenarios) as Name[]) {
  const s = scenarios[name]
  for (let i = 0; i < s.n; i++) {
    if (index++ < offset) continue
    const result = pair(name, s.firstSeed + i)
    console.log(JSON.stringify(result))
    const usage = pace()
    if (i === 0 || (i + 1) % 5 === 0)
      console.error(
        JSON.stringify({ name, completed: i + 1, budget, cores: availableParallelism(), ...usage }),
      )
  }
}
