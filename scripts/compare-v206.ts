// Paired replay. Optionally supply the original V2.0.5 JSONL to avoid
// repeating 6.3M decisions. The report checks the baseline against the archive.
import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import { readFileSync } from 'node:fs'
import previous from '../docs/learning-v203.json'
import { DEFAULT_ADAPTIVE_CEILING_BPS } from '../lib/domain'
import { probeRate } from '../lib/drift'
import type { Pair as OldPair } from './compare-v205'
import { run, pace, budget, ceiling, scenarios } from './pay-comparison'

type Run = ReturnType<typeof run>
export type Pair = { name: 'stable' | 'drop' | 'holdout'; seed: number; v205: Run; v206: Run }
const archived = new Map<string, Run>()
if (process.env.V205_PAIRS) {
  const lines = readFileSync(process.env.V205_PAIRS, 'utf8').trim().split('\n')
  for (const line of lines) {
    const { name, seed, dynamic }: OldPair = JSON.parse(line)
    for (const d of dynamic.daily) d.shocks = 0
    archived.set(name + seed, dynamic)
  }
  assert.equal(archived.size, scenarios.stable.n + scenarios.drop.n)
}
assert.equal(DEFAULT_ADAPTIVE_CEILING_BPS, ceiling)
assert.equal(probeRate, previous.probeRate)
const offset = Number(process.env.V206_START ?? 0)
assert.ok(Number.isInteger(offset) && offset >= 0)
let index = 0
for (const name of ['drop', 'stable', 'holdout'] as const) {
  const source = name === 'holdout' ? previous.holdout.drop : scenarios[name]
  const scenario = name === 'holdout' ? 'drop' : name
  for (let i = 0; i < source.n; i++) {
    if (index++ < offset) continue
    const seed = source.firstSeed + i
    const cached = archived.get(name + seed)
    // Replay one seed per scenario to check that the trial code is unchanged.
    const v205 = cached && i > 0 ? cached : run(scenario, seed, true)
    if (cached && i === 0) assert.deepEqual(v205, cached)
    const v206 = run(scenario, seed, true, true)
    // Until the first confirmed drop, behavior must match exactly.
    const day = v206.daily.findIndex((r) => r.shocks > 0)
    if (day < 0) assert.deepEqual(v206, v205)
    else assert.deepEqual(v206.daily.slice(0, day), v205.daily.slice(0, day))
    const pair: Pair = { name, seed, v205, v206 }
    console.log(JSON.stringify(pair))
    const usage = pace()
    if (i === 0 || (i + 1) % 5 === 0)
      console.error(
        JSON.stringify({ name, completed: i + 1, budget, cores: availableParallelism(), ...usage }),
      )
  }
}
