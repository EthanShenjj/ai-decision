import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import {
  months,
  resilienceDesign,
  swiftDesign,
  resiliencePairs,
  resilienceScenarios,
  type ResilienceScenario,
  type Trajectory,
  type Branch,
  type ResilienceStudy,
} from '../lib/coffee-learning'

const swift = process.argv.includes('--swift')
const config = swift ? swiftDesign : resilienceDesign
const file = swift ? 'docs/coffeebar-swift.json' : 'docs/coffeebar-resilience.json'
const wait = new Int32Array(new SharedArrayBuffer(4))
const cpu = process.cpuUsage()
const begin = performance.now()
function used() {
  const u = process.cpuUsage(cpu)
  return (u.user + u.system) / 1000
}
const study = { config, prior: {}, runs: {} } as ResilienceStudy
const checkpoints: string[] = []
const previousOnly = process.argv.includes('--previous-only')
for (const side of ['prior', 'runs'] as const) {
  if (previousOnly && side === 'runs') break
  const ids = side === 'prior' ? resiliencePairs : resilienceScenarios
  const order = [
    ...ids.filter((id) => !['mixed', 'fade', 'return', 'shock', 'rebound'].includes(id)),
    ...(['mixed', 'fade', 'return', 'shock', 'rebound'] as const),
  ]
  const results: Partial<Record<ResilienceScenario, Trajectory[]>> = study[side]
  for (let i = 0; i < config.paths; i++) {
    const checkpoint = file + '.partial-' + side + '-' + i
    const seed = config.seed + 10007 * (i + 1)
    checkpoints.push(checkpoint)
    const cached = existsSync(checkpoint)
    const saved = cached ? JSON.parse(readFileSync(checkpoint, 'utf8')) : undefined
    const group: Partial<Record<ResilienceScenario, Trajectory>> = saved?.paths ?? {}
    if (cached && JSON.stringify(saved.config) !== JSON.stringify(config))
      throw Error('断点来自其他实验')
    const shared: { state?: Branch } = {}
    // Adjacent scenarios can share immutable decisions only until their first divergence.
    for (const id of order) {
      if (!cached) {
        const from = shared.state
        const path: Trajectory = {
          seed,
          months: from ? group[from.source]!.months.slice(0, from.next) : [],
        }
        shared.state = undefined
        const steps = months(
          id,
          seed,
          config,
          true,
          true,
          swift
            ? side === 'prior'
              ? 'resilience'
              : 'swift'
            : side === 'prior'
              ? 'guard'
              : 'resilience',
          undefined,
          {
            from,
            save: (st) => {
              shared.state = st
            },
          },
        )
        for (let t = path.months.length; t < config.periods; t++) {
          const work = used(),
            start = performance.now()
          const next = steps.next()
          if (next.done) throw Error('缺少结算')
          path.months.push(next.value)
          Atomics.wait(wait, 0, 0, Math.max(12, (used() - work) / 0.43 - (performance.now() - start)))
        }
        group[id] = path
      }
      const p = group[id]
      if (
        !p ||
        p.seed !== seed ||
        p.months.length !== config.periods ||
        p.months[0].policyChanges ||
        p.months[0].ai !== p.months[0].fixedAI
      )
        throw Error('路径或首期不匹配')
      const reference = side === 'runs' ? study.prior[id as keyof typeof study.prior]?.[i] : undefined
      if (
        reference &&
        p.months.some(
          (m, t) =>
            m.stage !== reference.months[t].stage ||
            m.fixedStage !== reference.months[t].fixedStage ||
            m.feedback !== reference.months[t].feedback,
        )
      )
        throw Error('两版样本不一致')
      ;(results[id] ??= []).push(p)
    }
    if (!cached) {
      writeFileSync(checkpoint + '.tmp', JSON.stringify({ config, paths: group }))
      renameSync(checkpoint + '.tmp', checkpoint)
      console.log(
        side,
        i + 1,
        '/',
        config.paths,
        '平均单核',
        ((100 * used()) / (performance.now() - begin)).toFixed(1) + '%',
      )
    }
  }
}
if (!previousOnly) {
  writeFileSync(file + '.partial', JSON.stringify(study) + '\n')
  renameSync(file + '.partial', file)
  for (const part of checkpoints) unlinkSync(part)
}
