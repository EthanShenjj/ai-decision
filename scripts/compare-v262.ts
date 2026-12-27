// Paired, serial replay. Compare the actual policies on the same stream.
// Attribution has its own randomized history and ten-day evaluation horizon.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { schema, v251Defaults, v262Defaults } from '../lib/domain'
import { runAttribution } from './attribution-v262'
import { budget, pace } from './pay-comparison'
import { recoveryTrial } from './recovery-trial'
import { policies, days, drop, restore, floor, regularDaily, recoveryDaily } from './value-trial'

type Archived = { seed: number; v251: { days: unknown[] } }
const old: Record<string, { trials: Archived[] }> = JSON.parse(
  readFileSync('docs/learning-v251.json', 'utf8'),
).results
const originals = (...names: string[]) => names.flatMap((name) => old[name].trials.map((t) => t.seed))
const unseen = (seed: number) => Array.from({ length: 16 }, (_, i) => seed + 5 * i)
const seeds = {
  partial: originals('partial'),
  restore: originals('restore', 'holdout', 'validation'),
  sustained: originals('sustained'),
  stable: originals('stable'),
  local: unseen(2621000),
  validation: unseen(2622000),
}
type Scene = keyof typeof seeds
const scenes = Object.keys(seeds) as Scene[]
const archived = new Map(
  Object.values(old)
    .flatMap((s) => s.trials)
    .map((t) => [t.seed, t.v251.days]),
)
function replay(scene: Scene, seed: number, daily: number) {
  const env = scene === 'sustained' ? 'drop' : scene === 'stable' ? 'stable' : 'restore'
  const partial = scene === 'partial' || scene === 'local'
  const base = policies(env).v250
  base.revenue!.uplift!.v250 = v251Defaults
  const candidate = structuredClone(base)
  candidate.revenue!.uplift!.v250 = v262Defaults
  const { a, b } = recoveryTrial(schema.parse(base), schema.parse(candidate), env, daily, seed, partial)
  const expected = archived.get(seed)
  if (expected) {
    assert.deepEqual(
      a.trace.map(({ members, memberSms, ...d }) => d),
      expected,
    )
  }
  for (const [i, d] of a.trace.entries()) assert.equal(d.members, b.trace[i].members)
  return { seed, v251: { days: a.trace }, v262: { days: b.trace } }
}
const hashInput = [
  'docs/learning-v251.json',
  'scripts/compare-v262.ts',
  'scripts/attribution-v262.ts',
  'scripts/value-trial.ts',
  'scripts/recovery-trial.ts',
  'scripts/pay-comparison.ts',
  'lib/domain.ts',
  'lib/engine.ts',
  'lib/individual-uplift.ts',
  'lib/uplift.ts',
  'lib/value-policy.ts',
  'lib/joint-context.ts',
  'lib/segment-gate.ts',
  'lib/pay-guard.ts',
  'lib/pay-correction.ts',
  'lib/profit.ts',
  'lib/feedback.ts',
  'lib/execution.ts',
  'lib/history.ts',
  'lib/history-v250.ts',
  'lib/learning.ts',
  'lib/multitouch.ts',
  'lib/reliability.ts',
  'lib/store.ts',
]
const fingerprint = createHash('sha256')
for (const f of hashInput) fingerprint.update(readFileSync(f))
const hash = fingerprint.digest('hex')
const pilot = process.argv.includes('--pilot')
mkdirSync('.tmp', { recursive: true })
const file = '.tmp/v262-' + hash + (pilot ? '-pilot' : '') + '.json'
type Progress = {
  results: Partial<Record<Scene, { daily: number; trials: ReturnType<typeof replay>[] }>>
  attribution: ReturnType<typeof runAttribution>[]
  usage: ReturnType<typeof pace>
}
const prior: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { results: {}, attribution: [], usage: { cpuMs: 0, elapsedMs: 0, cpuCores: 0 } }
const { results, attribution } = prior
let usage = prior.usage
function checkpoint(scene: string, count: number, summary: string) {
  const current = pace()
  const cpuMs = prior.usage.cpuMs + current.cpuMs
  const elapsedMs = prior.usage.elapsedMs + current.elapsedMs
  usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
  writeFileSync(file + '.tmp', JSON.stringify({ results, attribution, usage }))
  renameSync(file + '.tmp', file)
  console.log(
    scene,
    count,
    Math.round(usage.elapsedMs / 1000) + 's',
    usage.cpuCores.toFixed(3) + ' cores',
    summary,
  )
}
for (const [index, scene] of scenes.entries()) {
  const daily = scene === 'stable' ? regularDaily : recoveryDaily
  const group = (results[scene] ??= { daily, trials: [] })
  const list = pilot ? [2625000 + index * 100] : seeds[scene]
  for (const seed of list.slice(group.trials.length)) {
    const trial = replay(scene, seed, daily)
    group.trials.push(trial)
    const trace = [trial.v251, trial.v262]
      .map((x) =>
        x.days
          .slice(restore)
          .map((d) =>
            Math.round(
              100 * (scene === 'local' || scene === 'partial' ? d.memberSms / d.members : d.sms / daily),
            ),
          )
          .join('/'),
      )
      .join(' -> ')
    checkpoint(scene, group.trials.length, trace)
  }
}
for (let i = attribution.length; i < (pilot ? 1 : 4); i++) {
  const trial = runAttribution(pilot ? 2625900 : 2623000 + i * 5, pilot)
  attribution.push(trial)
  checkpoint(
    'attribution',
    attribution.length,
    [trial.v251, trial.v262].map((t) => t.byChannel.all.f1).join(' -> '),
  )
}
const output = pilot ? '.tmp/v262-pilot.json' : 'docs/learning-v262.json'
writeFileSync(
  output,
  JSON.stringify({ hash, days, drop, restore, floor, budget, usage, results, attribution }, null, 2) +
    '\n',
)
pace()
