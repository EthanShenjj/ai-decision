// A serial, resumable run. An interrupted stage does not discard earlier pairs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { results, usage as first, hash as recoveryHash, pilot } from './recovery-v295'
import { budget, pace } from './pay-comparison'
import { days, drop, restore, floor } from './value-trial'
import { runAttribution } from './attribution-v295'
import { runHourly } from './hourly-v295'
import { runBudget } from './budget-v295'
import { runHistory, runValue } from './history-v295'

const fingerprint = createHash('sha256').update(recoveryHash)
for (const f of [
  'scripts/compare-v295.ts',
  'scripts/hourly-v295.ts',
  'scripts/history-v295.ts',
  'scripts/attribution-v295.ts',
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
  'lib/ledger-v295.ts',
  'lib/reconciliation-v295.ts',
  'lib/transfer-v295.ts',
  'scripts/budget-v295.ts',
  'lib/quota.ts',
  'lib/multitouch.ts',
  'lib/reliability.ts',
  'lib/store.ts',
])
  fingerprint.update(readFileSync(f))
const hash = fingerprint.digest('hex')
const file = '.tmp/v295-validation-' + hash + (pilot ? '-pilot' : '') + '.json'
type Progress = {
  hourlyArchive?: string
  hourly: ReturnType<typeof runHourly>[]
  value: ReturnType<typeof runValue>[]
  delayed: ReturnType<typeof runValue>[]
  budgets: ReturnType<typeof runBudget>[]
  history: ReturnType<typeof runHistory>[]
  attribution: ReturnType<typeof runAttribution>[]
  overlap: ReturnType<typeof runAttribution>[]
  unseen: ReturnType<typeof runAttribution>[]
  elapsedMs: number
  cpuMs: number
}
const state: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {
        value: [],
        delayed: [],
        budgets: [],
        hourly: [],
        history: [],
        attribution: [],
        overlap: [],
        unseen: [],
        elapsedMs: 0,
        cpuMs: 0,
      }
const { value, delayed, budgets, hourly, history, attribution, overlap } = state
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

const archived: Pick<Progress, 'attribution' | 'overlap'> & {
  history: Record<'long' | 'cold', { v280: Record<string, number> }>[]
} = JSON.parse(readFileSync('docs/learning-v280.json', 'utf8'))
const reps = pilot ? 1 : 16
for (const key of ['overlap', 'attribution'] as const) {
  const list = state[key]
  for (let i = list.length; i < (pilot ? 1 : archived[key].length); i++) {
    const baseline = archived[key][i]
    const trial = runAttribution(
      pilot ? 2809000 : baseline.seed,
      pilot,
      key === 'overlap',
      i ? baseline.v280 : undefined,
    )
    if (!pilot) {
      assert.deepEqual(trial.v280, baseline.v280)
      assert.equal(trial.testSize, baseline.testSize)
      assert.equal(trial.size, baseline.size)
      assert.equal(trial.calibrationSize, baseline.calibrationSize)
    }
    list.push(trial)
    save(key, i, [trial.v280.byChannel.all.precision, trial.v295.byChannel.all.precision])
  }
}
// New people, randomized calibration and history. Neither side reuses
// archived results or learns from the audit labels of the original seeds.
for (let i = state.unseen.length; i < (pilot ? 1 : 2); i++) {
  const trial = runAttribution(2959000 + 71 * i, pilot, true)
  state.unseen.push(trial)
  save('unseen', i, [trial.v280.byChannel.all.precision, trial.v295.byChannel.all.precision])
}
for (let i = history.length; i < reps; i++) {
  const seed = 2806000 + 5 * i
  const trial = runHistory(seed),
    long = runValue(seed),
    late = runValue(seed, true)
  for (const k of ['net', 'net30', 'net90', 'n', 'paid'] as const) {
    assert.equal(long.v280[k], archived.history[i].long.v280[k])
    assert.equal(trial.cold.v280[k], archived.history[i].cold.v280[k])
  }
  history.push(trial)
  value.push(long)
  delayed.push(late)
  save('history', i, [
    trial.conflict.v295.donorN,
    trial.cost.v295.deductedCents,
    long.v295['1000'].net90,
  ])
}
for (let i = budgets.length; i < (pilot ? 1 : 8); i++) {
  const trial = runBudget(2953000 + 5 * i)
  budgets.push(trial)
  save('budget', i, trial.seed)
}
// Explicitly allow an attribution-only revision to reuse the prior hourly
// experiment. Its replay has no order attribution, cost or transfer inputs.
// Verify the shared model, every seed and one full pair per traffic level.
if (!pilot && !hourly.length && process.argv.includes('--reuse-hourly')) {
  const source: Pick<Progress, 'hourly'> & { hash: string; recoveryHash: string } = JSON.parse(
    readFileSync('docs/learning-v295.json', 'utf8'),
  )
  assert.equal(source.recoveryHash, recoveryHash)
  assert.equal(source.hourly.length, 3 * reps)
  for (const [i, t] of source.hourly.entries()) {
    assert.equal(t.daily, [4000, 800, 400][Math.floor(i / reps)])
    assert.equal(t.seed, 2807000 + 20 * (i % reps))
    if (i % reps === 0) assert.deepEqual(runHourly(t.seed, t.daily), t)
  }
  state.hourlyArchive = source.hash
  hourly.push(...source.hourly)
  save('checked hourly pairs', hourly.length - 1, source.hash)
}
for (let i = hourly.length; i < 3 * reps; i++) {
  const daily = [4000, 800, 400][Math.floor(i / reps)]
  const trial = runHourly(2807000 + 20 * (i % reps), daily)
  hourly.push(trial)
  save(
    'hourly ' + daily,
    i,
    Object.values(trial.scenes).map((x) => [x.v280.cut, x.v295.cut]),
  )
}
const cpuMs = first.cpuMs + state.cpuMs,
  elapsedMs = first.elapsedMs + state.elapsedMs
const usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
const output = pilot ? '.tmp/v295-pilot.json' : 'docs/learning-v295.json'
const data = {
  hash,
  recoveryHash,
  ...(state.hourlyArchive && { hourlyArchive: state.hourlyArchive }),
  unseen: state.unseen,
  days,
  drop,
  restore,
  floor,
  budget,
  usage,
  results,
  budgets,
  value,
  delayed,
  hourly,
  history,
  attribution,
  overlap,
}
writeFileSync(output + '.tmp', JSON.stringify(data, null, 2) + '\n')
renameSync(output + '.tmp', output)
pace()
