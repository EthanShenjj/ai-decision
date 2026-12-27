// Run the primary comparison first. Keep the 400/day validation seeds
// separate so they can never change the original first-day pass rate.
import './compare-v299'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { runHourly } from './hourly-v299'
import { pace } from './pay-comparison'
import { pilot } from './recovery-v299'

type Pair = ReturnType<typeof runHourly>
type Progress = { pairs: Pair[]; cpuMs: number; elapsedMs: number }
function confirm() {
  const output = 'docs/learning-v299.json'
  const main = JSON.parse(readFileSync(output, 'utf8')) as {
    hash: string
    hourly: Pair[]
    usage: ReturnType<typeof pace>
  }
  const hash = createHash('sha256')
    .update(main.hash)
    .update(readFileSync('scripts/evaluate-v299.ts'))
    .digest('hex')
  const file = '.tmp/v299-opening-' + hash + '.json'
  const start = pace()
  const state: Progress =
    existsSync(file) && !process.argv.includes('--fresh')
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { pairs: [], cpuMs: 0, elapsedMs: 0 }
  const { pairs, cpuMs, elapsedMs } = state
  for (let i = pairs.length; i < 32; i++) {
    const trial = runHourly(2995000 + 101 * i, 400)
    pairs.push(trial)
    const now = pace()
    state.cpuMs = cpuMs + now.cpuMs - start.cpuMs
    state.elapsedMs = elapsedMs + now.elapsedMs - start.elapsedMs
    writeFileSync(file + '.tmp', JSON.stringify(state))
    renameSync(file + '.tmp', file)
    console.log(
      'independent 400/day',
      i + 1,
      trial.scenes.payment.v295.cut,
      trial.scenes.payment.v299.cut,
    )
  }
  assert.equal(pairs.length, 32)
  const used = new Set(main.hourly.map((x) => x.seed))
  for (const x of pairs) {
    assert.equal(x.daily, 400)
    assert.ok(!used.has(x.seed))
    used.add(x.seed)
  }
  const usage = { ...main.usage }
  usage.cpuMs += state.cpuMs
  usage.elapsedMs += state.elapsedMs
  usage.cpuCores = usage.cpuMs / usage.elapsedMs
  writeFileSync(
    output + '.tmp',
    JSON.stringify({ ...main, usage, openingHash: hash, opening: pairs }, null, 2) + '\n',
  )
  renameSync(output + '.tmp', output)
  console.log('verified first-day sample', pairs.length, usage)
  pace()
}
if (!pilot) confirm()
