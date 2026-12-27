// Paired, serial replay. Compare the actual policies on the same stream.
// Attribution has its own randomized history and ten-day evaluation horizon.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { schema, v295Defaults, v299Defaults } from '../lib/domain'
import { pace } from './pay-comparison'
import { recoveryTrial, type Day } from './recovery-trial'
import { policies, restore, regularDaily, recoveryDaily } from './value-trial'

type Archived = { seed: number; v295: { days: Day[] } }
const old: Record<string, { trials: Archived[] }> = JSON.parse(
  readFileSync('docs/learning-v295.json', 'utf8'),
).results
const originals = (...names: string[]) => names.flatMap((name) => old[name].trials.map((t) => t.seed))
const seeds = {
  slow: originals('slow'),
  thinHoldout: originals('thinHoldout'),
  failedHoldout: originals('failedHoldout'),
  freshSmall: originals('freshSmall'),
  freshFailed: originals('freshFailed'),
  sparseFailure: originals('sparseFailure'),
  independent: Array.from({ length: 32 }, (_, i) => 2991000 + i * 5),
  independentFailure: Array.from({ length: 32 }, (_, i) => 2992000 + i * 5),
  local: originals('local'),
  partial: originals('partial'),
  restore: originals('restore'),
  sustained: originals('sustained'),
  stable: originals('stable'),
  validation: originals('validation'),
}
type Scene = keyof typeof seeds
const scenes = Object.keys(seeds) as Scene[]
const archived = new Map(
  Object.values(old)
    .flatMap((s) => s.trials)
    .map((t) => [t.seed, t.v295.days]),
)
function replay(scene: Scene, seed: number, daily: number) {
  const env =
    scene === 'sustained' ||
    scene === 'sparseFailure' ||
    scene === 'failedHoldout' ||
    scene === 'freshFailed' ||
    scene === 'independentFailure'
      ? 'drop'
      : scene === 'stable'
        ? 'stable'
        : 'restore'
  const partial = scene === 'partial' || scene === 'local'
  const base = policies(env).v250
  base.revenue!.uplift!.v250 = v295Defaults
  const candidate = structuredClone(base)
  candidate.revenue!.uplift!.v250 = v299Defaults
  // Replay both versions for the first seed of each archived scene. The rest
  // reuse immutable daily V2.9.5 outcomes to save CPU, checking cohort sizes.
  const expected = archived.get(seed)
  const cached = seed === seeds[scene][0] ? undefined : expected
  const { a, b } = recoveryTrial(
    schema.parse(base),
    schema.parse(candidate),
    env,
    daily,
    seed,
    partial,
    cached,
  )
  if (expected) assert.deepEqual(a.trace, expected)
  else if (!pilot) assert.ok(['independent', 'independentFailure'].includes(scene))
  for (const [i, d] of a.trace.entries()) assert.equal(d.members, b.trace[i].members)
  return { seed, v295: { days: a.trace }, v299: { days: b.trace } }
}
const hashInput = [
  'docs/learning-v295.json',
  'scripts/recovery-v299.ts',
  'scripts/value-trial.ts',
  'scripts/recovery-trial.ts',
  'scripts/pay-comparison.ts',
  'lib/domain.ts',
  'lib/engine.ts',
  'lib/individual-uplift.ts',
  'lib/uplift.ts',
  'lib/value-policy.ts',
  'lib/joint-context.ts',
  'lib/constraints.ts',
  'lib/value-guard-v295.ts',
  'lib/hourly-v270.ts',
  'lib/segment-gate.ts',
  'lib/pay-guard.ts',
  'lib/pay-correction.ts',
  'lib/profit.ts',
]
const fingerprint = createHash('sha256')
for (const f of hashInput) fingerprint.update(readFileSync(f))
export const hash = fingerprint.digest('hex')
export const pilot = process.argv.includes('--pilot')
mkdirSync('.tmp', { recursive: true })
const file = '.tmp/v299-recovery-' + hash + (pilot ? '-pilot' : '') + '.json'
type Progress = {
  results: Partial<Record<Scene, { daily: number; trials: ReturnType<typeof replay>[] }>>
  usage: ReturnType<typeof pace>
}
const prior: Progress =
  existsSync(file) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { results: {}, usage: { cpuMs: 0, elapsedMs: 0, cpuCores: 0 } }
export const { results } = prior
export let usage = prior.usage
function checkpoint(scene: string, count: number, summary: string) {
  const current = pace()
  const cpuMs = prior.usage.cpuMs + current.cpuMs
  const elapsedMs = prior.usage.elapsedMs + current.elapsedMs
  usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
  writeFileSync(file + '.tmp', JSON.stringify({ results, usage }))
  renameSync(file + '.tmp', file)
  console.log(
    scene,
    count,
    Math.round(usage.elapsedMs / 1000) + 's',
    usage.cpuCores.toFixed(3) + ' cores',
    summary,
  )
}
for (const scene of scenes) {
  if (
    process.argv.includes('--development') &&
    [
      'independent',
      'independentFailure',
      'local',
      'partial',
      'restore',
      'sustained',
      'stable',
      'validation',
    ].includes(scene)
  )
    continue
  const daily =
    scene === 'stable'
      ? regularDaily
      : [
            'slow',
            'sparseFailure',
            'thinHoldout',
            'failedHoldout',
            'freshSmall',
            'freshFailed',
            'independent',
            'independentFailure',
          ].includes(scene)
        ? 400
        : recoveryDaily
  const group = (results[scene] ??= { daily, trials: [] })
  const list = pilot ? seeds[scene].slice(0, 2) : seeds[scene]
  for (const seed of list.slice(group.trials.length)) {
    const trial = replay(scene, seed, daily)
    group.trials.push(trial)
    const trace = [trial.v295, trial.v299]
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
pace()
