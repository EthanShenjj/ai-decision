// Exact paired replay of V2.5.0 and V2.5.1. The simulator's state is never
// passed into choose() or fitModel(). Both learners see only settled facts.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { schema, v251Defaults } from '../lib/domain'
import { budget, pace } from './pay-comparison'
import { recoveryTrial } from './recovery-trial'
import { policies, days, drop, restore, floor, regularDaily, recoveryDaily } from './value-trial'

const old = JSON.parse(readFileSync('docs/learning-v250.json', 'utf8'))
const settings = {
  restore: { daily: recoveryDaily, env: 'restore', seed: 2505400 },
  stable: { daily: regularDaily, env: 'stable', seed: 2505000 },
  holdout: { daily: recoveryDaily, env: 'restore', seed: 2511000 },
  sustained: { daily: recoveryDaily, env: 'drop', seed: 2512000 },
  partial: { daily: recoveryDaily, env: 'restore', seed: 2513000 },
  // Locked after examining the first two recovery batches. Report separately.
  validation: { daily: recoveryDaily, env: 'restore', seed: 2514000 },
} as const
type Scene = keyof typeof settings
const scenes = Object.keys(settings) as Scene[]
function replay(scene: Scene, seed: number) {
  const { daily, env } = settings[scene]
  const base = policies(env).v250
  const candidate = structuredClone(base)
  candidate.revenue!.uplift!.v250 = v251Defaults
  const { a, b } = recoveryTrial(base, schema.parse(candidate), env, daily, seed, scene === 'partial')
  type Day = (typeof a.trace)[number]
  const reference = old.results[scene]?.trials.find((r: { seed: number }) => r.seed === seed)?.result
    .v250
  if (reference) {
    const sum = (key: keyof Day) => a.trace.reduce((s, d) => s + d[key], 0)
    assert.ok(Math.abs(reference.net - (sum('net') * 100) / daily / days) < 1e-7)
    assert.equal(reference.pay, sum('paid') / (daily * days))
    assert.equal(reference.dayPass, a.trace.filter((d) => d.paid >= daily * floor).length / days)
    assert.ok(Math.abs(reference.probeLoss - sum('loss') / sum('net')) < 1e-8)
    const hit = (from: number, to: number, high: boolean) => {
      for (let i = from; i + 1 < to; i++)
        if (a.trace.slice(i, i + 2).every((d) => (high ? d.sms >= 0.8 * daily : d.sms <= 0.2 * daily)))
          return i - from
      return null
    }
    if (scene === 'restore') {
      assert.equal(reference.recovery, hit(drop, restore, false))
      assert.equal(reference.resume, hit(restore, days, true))
    }
  }
  const legacy = ({ members, memberSms, ...day }: Day) => day
  return { seed, v250: { days: a.trace.map(legacy) }, v251: { days: b.trace.map(legacy) } }
}
type Trial = ReturnType<typeof replay>
const fingerprint = createHash('sha256')
for (const path of [
  'scripts/compare-v251.ts',
  'scripts/value-trial.ts',
  'scripts/recovery-trial.ts',
  'lib/joint-context.ts',
  'scripts/pay-comparison.ts',
  'docs/learning-v250.json',
  'lib/domain.ts',
  'lib/profit.ts',
  'lib/engine.ts',
  'lib/individual-uplift.ts',
  'lib/segment-gate.ts',
  'lib/uplift.ts',
  'lib/value-policy.ts',
  'lib/pay-guard.ts',
  'lib/pay-correction.ts',
])
  fingerprint.update(readFileSync(path))
const hash = fingerprint.digest('hex')
const pilot = process.argv.includes('--pilot')
mkdirSync('.tmp', { recursive: true })
const checkpoint = '.tmp/v251-' + hash + (pilot ? '-pilot' : '') + '.json'
const output = pilot ? '.tmp/v251-pilot.json' : 'docs/learning-v251.json'
type Progress = {
  results: Partial<Record<Scene, { daily: number; trials: Trial[] }>>
  usage: ReturnType<typeof pace>
}
const saved: Progress =
  existsSync(checkpoint) && !process.argv.includes('--fresh')
    ? JSON.parse(readFileSync(checkpoint, 'utf8'))
    : { results: {}, usage: { cpuMs: 0, elapsedMs: 0, cpuCores: 0 } }
const { results } = saved
let usage = saved.usage
for (const [i, name] of scenes.entries()) {
  const count = pilot ? 1 : name === 'validation' ? 16 : 8
  const { daily, seed } = settings[name]
  const row = (results[name] ??= { daily, trials: [] })
  for (let j = row.trials.length; j < count; j++) {
    const trial = replay(name, pilot ? 2518000 + 100 * i : seed + j * 5)
    row.trials.push(trial)
    const current = pace()
    const cpuMs = saved.usage.cpuMs + current.cpuMs,
      elapsedMs = saved.usage.elapsedMs + current.elapsedMs
    usage = { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
    writeFileSync(checkpoint + '.tmp', JSON.stringify({ results, usage }))
    renameSync(checkpoint + '.tmp', checkpoint)
    console.log(
      name,
      j + 1,
      Math.round(elapsedMs / 1000) + 's',
      usage.cpuCores.toFixed(3) + ' cores',
      trial.v251.days
        .slice(restore)
        .map((d) => Math.round((100 * d.sms) / daily))
        .join('/'),
    )
  }
}
writeFileSync(
  output,
  JSON.stringify({ hash, days, drop, restore, floor, budget, usage, results }, null, 2) + '\n',
)
pace()
