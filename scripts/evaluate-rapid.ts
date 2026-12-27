import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs'
import {
  fastDesign as design,
  fastScenarios,
  months,
  type FastStudy,
  type Study,
} from '../lib/coffee-learning'

const file = 'docs/coffeebar-rapid.json'
const checkpoint = file + '.partial'
const study: FastStudy = existsSync(checkpoint)
  ? JSON.parse(readFileSync(checkpoint, 'utf8'))
  : { config: design, runs: {} }
const prior: Study = JSON.parse(readFileSync('docs/coffeebar-continual.json', 'utf8'))
if (JSON.stringify(study.config) !== JSON.stringify(design)) throw Error('模拟配置与未完成的实验不符')
const wait = new Int32Array(new SharedArrayBuffer(4))
const start = performance.now(),
  cpu = process.cpuUsage()
for (let i = 0; i < design.paths; i++) {
  for (const id of fastScenarios) {
    const paths = (study.runs[id] ??= [])
    if (paths.length > i) continue
    const seed = design.seed + 10007 * (i + 1)
    const previous = prior.runs[id === 'return' ? 'fade' : id][i]
    if (previous.seed !== seed) throw Error('种子不匹配')
    const series = months(id, seed, design, true, true)
    const rows = []
    for (;;) {
      const begin = performance.now(),
        usage = process.cpuUsage()
      const step = series.next()
      if (step.done) break
      rows.push(step.value)
      const cost = process.cpuUsage(usage)
      Atomics.wait(
        wait,
        0,
        0,
        Math.max(10, (cost.user + cost.system) / 450 - (performance.now() - begin)),
      )
    }
    // Audit the archived baseline only after the independent policy run.
    for (const [j, old] of previous.months.entries()) {
      const a = rows[j * 2],
        b = rows[j * 2 + 1]
      if (a.stage + b.stage !== old.stage || a.fixedAI + b.fixedAI !== old.fixedAI)
        throw Error(
          '历史基准不一致 ' +
            [id, i, j, a.stage + b.stage - old.stage, a.fixedAI + b.fixedAI - old.fixedAI].join('/'),
        )
    }
    paths.push({ seed, months: rows })
    writeFileSync(checkpoint + '.tmp', JSON.stringify(study) + '\n')
    renameSync(checkpoint + '.tmp', checkpoint)
  }
  const used = process.cpuUsage(cpu)
  console.log(
    '完成',
    i + 1,
    '/',
    design.paths,
    '组，平均单核',
    ((used.user + used.system) / 10 / (performance.now() - start)).toFixed(1) + '%',
  )
}
renameSync(checkpoint, file)
