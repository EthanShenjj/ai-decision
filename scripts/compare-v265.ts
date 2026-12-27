// Recovery and attribution are sequential, independently resumable stages.
// The second stage includes the first stage's source fingerprint.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { results, usage as first, hash as recoveryHash, pilot } from './recovery-v265'
import { budget, pace } from './pay-comparison'
import { days, drop, restore, floor } from './value-trial'
import { runAttribution } from './attribution-v265'

const hashInput = [
  'scripts/compare-v265.ts',
  'scripts/attribution-v265.ts',
  'scripts/attribution-v262.ts',
  'lib/feedback.ts',
  'lib/credit-v265.ts',
  'lib/execution.ts',
  'lib/history.ts',
  'lib/history-v250.ts',
  'lib/learning.ts',
  'lib/multitouch.ts',
  'lib/reliability.ts',
  'lib/store.ts',
]
const fingerprint = createHash('sha256').update(recoveryHash)
for (const f of hashInput) fingerprint.update(readFileSync(f))
const hash = fingerprint.digest('hex')
const file = '.tmp/v265-attribution-' + hash + (pilot ? '-pilot' : '') + '.json'
type Progress = {
  attribution: ReturnType<typeof runAttribution>[]
  overlap: ReturnType<typeof runAttribution>[]
  elapsedMs: number
  cpuMs: number
}
const prior: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { attribution: [], overlap: [], elapsedMs: 0, cpuMs: 0 }
const { attribution, overlap } = prior
const started = pace()
let elapsedMs = prior.elapsedMs,
  cpuMs = prior.cpuMs
for (const list of [attribution, overlap]) {
  for (let i = list.length; i < (pilot ? 1 : 4); i++) {
    const trial = runAttribution(pilot ? 2655900 : 2623000 + i * 5, pilot, list === overlap)
    list.push(trial)
    const now = pace()
    cpuMs = prior.cpuMs + now.cpuMs - started.cpuMs
    elapsedMs = prior.elapsedMs + now.elapsedMs - started.elapsedMs
    writeFileSync(file + '.tmp', JSON.stringify({ attribution, overlap, elapsedMs, cpuMs }))
    renameSync(file + '.tmp', file)
    console.log(
      list === overlap ? 'same price' : 'by channel',
      i + 1,
      Math.round(elapsedMs / 1000) + 's',
      (cpuMs / elapsedMs).toFixed(3) + ' cores',
      trial.v262.byChannel.all.precision,
      trial.v265.byChannel.all.precision,
    )
  }
}
const usage = {
  cpuMs: first.cpuMs + cpuMs,
  elapsedMs: first.elapsedMs + elapsedMs,
  cpuCores: (first.cpuMs + cpuMs) / (first.elapsedMs + elapsedMs),
}
const output = pilot ? '.tmp/v265-pilot.json' : 'docs/learning-v265.json'
writeFileSync(
  output,
  JSON.stringify(
    {
      hash,
      recoveryHash,
      days,
      drop,
      restore,
      floor,
      budget,
      usage,
      results,
      attribution,
      overlap,
    },
    null,
    2,
  ) + '\n',
)
pace()
