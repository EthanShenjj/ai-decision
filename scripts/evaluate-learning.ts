import { writeFileSync, existsSync, readFileSync, renameSync } from 'node:fs'
import { design as initial, months, scenarios, type Study } from '../lib/coffee-learning'

const continual = process.argv.includes('--continual')
const design = continual ? { ...initial, seed: 317000000 } : initial
const path = continual ? 'docs/coffeebar-continual.json' : 'docs/coffeebar-learning.json'
const startWall = performance.now()
const startCpu = process.cpuUsage()
const file = path + '.partial'
const study: Study = existsSync(file)
  ? JSON.parse(readFileSync(file, 'utf8'))
  : { config: design, runs: {} }
if (JSON.stringify(study.config) !== JSON.stringify(design))
  throw Error('上次的样本配置不同，请检查未完成归档')
const wait = new Int32Array(new SharedArrayBuffer(4))
for (let i = 0; i < design.paths; i++) {
  for (const scenario of scenarios) {
    const runs = (study.runs[scenario] ??= [])
    if (runs.length > i) continue
    const seed = design.seed + 10007 * (i + 1)
    const rows = []
    const series = months(scenario, seed, design, continual)
    for (;;) {
      const start = performance.now()
      const cpu = process.cpuUsage()
      const step = series.next()
      if (step.done) break
      rows.push(step.value)
      const elapsed = performance.now() - start
      const used = process.cpuUsage(cpu)
      // Single process. Include GC and other thread time in the duty budget.
      const work = (used.user + used.system) / 1000
      Atomics.wait(wait, 0, 0, Math.max(20, work / 0.45 - elapsed))
    }
    runs.push({ seed, months: rows })
    writeFileSync(file + '.tmp', JSON.stringify(study) + '\n')
    renameSync(file + '.tmp', file)
  }
  const cpu = process.cpuUsage(startCpu)
  console.log(
    '完成独立路径',
    i + 1,
    '/',
    design.paths,
    '平均占单核',
    ((cpu.user + cpu.system) / 10 / (performance.now() - startWall)).toFixed(1) + '%',
  )
}
renameSync(file, path)
