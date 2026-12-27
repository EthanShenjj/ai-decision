// A serial, resumable run. An interrupted stage does not discard earlier pairs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { results, usage as first, hash as recoveryHash, pilot } from './recovery-v299'
import { budget, pace } from './pay-comparison'
import { days, drop, restore, floor } from './value-trial'
import { runAttribution } from './attribution-v299'
import { runHourly } from './hourly-v299'
import { runAligned299, runValue299 } from './history-v299'

const fingerprint = createHash('sha256').update(recoveryHash)
for (const f of [
  'scripts/compare-v299.ts',
  'scripts/hourly-v299.ts',
  'scripts/history-v299.ts',
  'scripts/attribution-v299.ts',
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
  'scripts/history-v295.ts',
  'lib/quota.ts',
  'lib/multitouch.ts',
  'lib/reliability.ts',
  'lib/store.ts',
])
  fingerprint.update(readFileSync(f))
const hash = fingerprint.digest('hex')
const file = '.tmp/v299-validation-' + hash + (pilot ? '-pilot' : '') + '.json'
type Value = ReturnType<typeof runValue299>
type Hourly = ReturnType<typeof runHourly>
type Order = ReturnType<typeof runAttribution>
type Progress = {
  hourly: Hourly[]
  value: Value[]
  delayed: Value[]
  aligned: Value[]
  overlap: Order[]
  unseen: Order[]
  attribution: Order[]
  independentOrders: Order[]
  elapsedMs: number
  cpuMs: number
}
const state: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {
        value: [],
        delayed: [],
        aligned: [],
        hourly: [],
        overlap: [],
        unseen: [],
        attribution: [],
        independentOrders: [],
        cpuMs: 0,
        elapsedMs: 0,
      }
const { value, delayed, aligned, hourly, overlap, unseen, attribution, independentOrders } = state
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

type ValueBaseline = { seed: number; v280: Value['v280']; v295: Record<string, Value['v295']> }
const archived: Pick<Progress, 'attribution' | 'overlap' | 'unseen' | 'hourly'> & {
  value: ValueBaseline[]
  delayed: ValueBaseline[]
} = JSON.parse(readFileSync('docs/learning-v295.json', 'utf8'))
const reps = pilot ? 1 : 16
// Check all historical budgets and cumulative payment labels against the exact frozen arms.
for (let i = value.length; i < reps; i++) {
  const seed = archived.value[i].seed
  const a = runValue299(seed),
    b = runValue299(seed, true),
    c = runAligned299(seed)
  for (const [trial, ref] of [
    [a, archived.value[i]],
    [b, archived.delayed[i]],
  ] as const) {
    assert.deepEqual(trial.v280, ref.v280)
    assert.deepEqual(trial.v295, ref.v295['1000'])
  }
  value.push(a)
  delayed.push(b)
  aligned.push(c)
  save('value', i, [a.v295.net90, a.v299.net90, a.v280.net90])
}
for (let i = hourly.length; i < 3 * reps; i++) {
  const daily = [400, 800, 4000][Math.floor(i / reps)]
  const old = archived.hourly.filter((r) => r.daily === daily)[i % reps]
  const trial = runHourly(old.seed, daily)
  for (const key of ['failure', 'payment', 'stable', 'missing'] as const)
    assert.deepEqual(trial.scenes[key].v295, old.scenes[key].v295)
  hourly.push(trial)
  save(
    'hourly ' + daily,
    i,
    Object.values(trial.scenes).map((r) => [r.v295.cut, r.v299.cut]),
  )
}
// Prior experimental users, plus two fully independent same-price cohorts.
for (const key of ['overlap', 'unseen', 'attribution', 'independentOrders'] as const) {
  const list = state[key]
  const baseline = key === 'independentOrders' ? [] : archived[key]
  for (let i = list.length; i < (pilot ? 1 : baseline.length || 2); i++) {
    const old = baseline[i]
    const trial = runAttribution(
      old?.seed ?? 2999000 + 97 * i,
      pilot,
      key !== 'attribution',
      !pilot && i && old ? old.v295 : undefined,
    )
    if (!pilot && old) {
      assert.deepEqual(trial.v295, old.v295)
      assert.equal(trial.testSize, old.testSize)
      assert.equal(trial.size, old.size)
      assert.equal(trial.calibrationSize, old.calibrationSize)
    }
    list.push(trial)
    save(key, i, [trial.v295.byChannel.all.precision, trial.v299.byChannel.all.precision])
  }
}
const cpuMs = first.cpuMs + state.cpuMs,
  elapsedMs = first.elapsedMs + state.elapsedMs
const usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
const output = pilot ? '.tmp/v299-pilot.json' : 'docs/learning-v299.json'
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
  value,
  delayed,
  aligned,
  hourly,
  overlap,
  unseen,
  attribution,
  independentOrders,
}
assert.equal(Object.keys(results).length, 14)
writeFileSync(output + '.tmp', JSON.stringify(data, null, 2) + '\n')
renameSync(output + '.tmp', output)
console.log('complete', usage)
pace()
