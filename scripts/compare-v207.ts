// Paired replay. Optionally supply the original V2.0.6 JSONL to avoid
// repeating 8.4M decisions. The report checks the baseline against the archive.
import assert from 'node:assert/strict'
import { availableParallelism } from 'node:os'
import { readFileSync } from 'node:fs'
import previous from '../docs/learning-v203.json'
import { DEFAULT_ADAPTIVE_CEILING_BPS } from '../lib/domain'
import { probeRate } from '../lib/drift'
import type { Pair as OldPair } from './compare-v206'
import { run, pace, budget, ceiling, scenarios, type RecoveryDay } from './pay-comparison'

type Run = ReturnType<typeof run>
export type Pair = {
  name: 'stable' | 'drop' | 'holdout'
  seed: number
  v206: Run
  v207: Run
  recovery: RecoveryDay[]
}
const archived = new Map<string, Run>()
if (process.env.V206_PAIRS) {
  const lines = readFileSync(process.env.V206_PAIRS, 'utf8').trim().split('\n')
  for (const line of lines) {
    const { name, seed, v206 }: OldPair = JSON.parse(line)
    archived.set(name + seed, v206)
  }
  assert.equal(archived.size, scenarios.stable.n + scenarios.drop.n + previous.holdout.drop.n)
}
assert.equal(DEFAULT_ADAPTIVE_CEILING_BPS, ceiling)
assert.equal(probeRate, previous.probeRate)
const offset = Number(process.env.V207_START ?? 0)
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
    const v206 = cached && i > 0 ? cached : run(scenario, seed, true, true)
    if (cached && i === 0) assert.deepEqual(v206, cached)
    const recovery = Array.from({ length: source.days }, () => ({ count: 0, savedCents: 0, margin: 0 }))
    const v207 = run(scenario, seed, true, true, recovery)
    const first = recovery.findIndex((r) => r.count > 0)
    if (first < 0) assert.deepEqual(v207, v206)
    else assert.deepEqual(v207.daily.slice(0, first), v206.daily.slice(0, first))
    const pair: Pair = { name, seed, v206, v207, recovery }
    console.log(JSON.stringify(pair))
    const usage = pace()
    if (i === 0 || (i + 1) % 5 === 0)
      console.error(
        JSON.stringify({ name, completed: i + 1, budget, cores: availableParallelism(), ...usage }),
      )
  }
}
