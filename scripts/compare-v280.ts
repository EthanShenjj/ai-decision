// A serial, resumable run. An interrupted stage does not discard earlier pairs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { results, usage as first, hash as recoveryHash, pilot } from './recovery-v280'
import { budget, pace } from './pay-comparison'
import { days, drop, restore, floor } from './value-trial'
import { runAttribution } from './attribution-v280'
import { runHourly } from './hourly-v270'
import { runHistory } from './history-v280'

const fingerprint = createHash('sha256').update(recoveryHash)
for (const f of [
  'scripts/compare-v280.ts',
  'scripts/hourly-v270.ts',
  'scripts/history-v280.ts',
  'scripts/attribution-v280.ts',
  'scripts/attribution-v262.ts',
  'lib/feedback.ts',
  'lib/credit-v265.ts',
  'lib/hourly-signal-v270.ts',
  'lib/execution.ts',
  'lib/history.ts',
  'lib/history-v250.ts',
  'lib/history-v280.ts',
  'lib/warm-start.ts',
  'lib/learning.ts',
  'lib/multitouch.ts',
  'lib/reliability.ts',
  'lib/store.ts',
])
  fingerprint.update(readFileSync(f))
const hash = fingerprint.digest('hex')
const file = '.tmp/v280-validation-' + hash + (pilot ? '-pilot' : '') + '.json'
type Progress = {
  hourly: ReturnType<typeof runHourly>[]
  history: ReturnType<typeof runHistory>[]
  attribution: ReturnType<typeof runAttribution>[]
  overlap: ReturnType<typeof runAttribution>[]
  elapsedMs: number
  cpuMs: number
}
const state: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { hourly: [], history: [], attribution: [], overlap: [], elapsedMs: 0, cpuMs: 0 }
const { hourly, history, attribution, overlap } = state
const started = pace()
const prior = { ...state }
function save(label: string, index: number, details: unknown) {
  const now = pace()
  state.cpuMs = prior.cpuMs + now.cpuMs - started.cpuMs
  state.elapsedMs = prior.elapsedMs + now.elapsedMs - started.elapsedMs
  writeFileSync(file + '.tmp', JSON.stringify(state))
  renameSync(file + '.tmp', file)
  console.log(
    label,
    index + 1,
    Math.round(state.elapsedMs / 1000) + 's',
    (state.cpuMs / state.elapsedMs).toFixed(3) + ' cores',
    details,
  )
}

for (let i = history.length; i < (pilot ? 1 : 16); i++) {
  const observation = runHistory(2806000 + 5 * i)
  history.push(observation)
  save('history', i, [
    observation.cold.v280.paid,
    observation.conflict.v280.donorN,
    observation.long.v280.net90,
  ])
}
for (let i = hourly.length; i < (pilot ? 1 : 16); i++) {
  const observation = runHourly(2807000 + 20 * i)
  hourly.push(observation)
  save(
    'hourly',
    i,
    Object.values(observation.scenes).map((s) => s.v280.cut),
  )
}
const archived: Pick<Progress, 'attribution' | 'overlap'> = JSON.parse(
  readFileSync('docs/learning-v265.json', 'utf8'),
)
for (const key of ['overlap', 'attribution'] as const) {
  const list = state[key]
  for (let i = list.length; i < (pilot ? 1 : archived[key].length); i++) {
    const baseline = archived[key][i]
    const trial = runAttribution(
      pilot ? 2809000 : baseline.seed,
      pilot,
      key === 'overlap',
      i ? baseline.v265 : undefined,
    )
    if (!pilot) {
      assert.deepEqual(trial.v265, baseline.v265)
      assert.equal(trial.testSize, baseline.testSize)
      assert.equal(trial.size, baseline.size)
      assert.equal(trial.calibrationSize, baseline.calibrationSize)
    }
    list.push(trial)
    save(key, i, [trial.v265.byChannel.all.precision, trial.v280.byChannel.all.precision])
  }
}
const cpuMs = first.cpuMs + state.cpuMs,
  elapsedMs = first.elapsedMs + state.elapsedMs
const usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
const output = pilot ? '.tmp/v280-pilot.json' : 'docs/learning-v280.json'
const data = {
  hash,
  recoveryHash,
  days,
  drop,
  restore,
  floor,
  budget,
  usage,
  results,
  hourly,
  history,
  attribution,
  overlap,
}
writeFileSync(output + '.tmp', JSON.stringify(data, null, 2) + '\n')
renameSync(output + '.tmp', output)
pace()
