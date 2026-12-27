import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import {
  fastScenarios,
  memoryDesign as config,
  months,
  type MemoryStudy,
  type FastScenario,
  type Trajectory,
} from '../lib/coffee-learning'

const file = 'docs/coffeebar-memory.json'
const checkpoint = file + '.partial'
const study: MemoryStudy = existsSync(checkpoint)
  ? JSON.parse(readFileSync(checkpoint, 'utf8'))
  : { config, runs: {}, prior: { fade: [], return: [] } }
if (JSON.stringify(config) !== JSON.stringify(study.config)) throw Error('旧断点与当前设计不匹配')
const wait = new Int32Array(new SharedArrayBuffer(4))
const start = performance.now()
const cpu = process.cpuUsage()
const percent = () => {
  const usage = process.cpuUsage(cpu)
  return (usage.user + usage.system) / 10 / (performance.now() - start)
}
function run(id: FastScenario, paths: Trajectory[], index: number, paired = false) {
  const seed = config.seed + 10007 * (index + 1)
  if (paths[index]) {
    if (paths[index].seed !== seed || paths[index].months.length !== config.periods)
      throw Error('断点记录不完整')
    return
  }
  const generator = months(id, seed, config, true, true, paired ? 'paired' : 'memory')
  const trajectory: Trajectory = { seed, months: [] }
  const control = paired ? study.runs[id][index] : null
  for (let j = 0; j < config.periods; j++) {
    const began = performance.now(),
      cost = process.cpuUsage()
    const step = generator.next()
    if (step.done) throw Error('缺少评估期')
    const r = step.value
    if (!j && r.ai !== r.fixedAI) throw Error('首期初始模型不一致')
    if (control) {
      const old = control.months[j]
      if (
        r.fixedAI !== old.fixedAI ||
        r.stage !== old.stage ||
        r.fixedStage !== old.fixedStage ||
        r.feedback !== old.feedback
      )
        throw Error('同批配对基准不一致')
    }
    trajectory.months.push(r)
    const used = process.cpuUsage(cost)
    // Reimburse process CPU time, including V8 helper threads and GC.
    Atomics.wait(wait, 0, 0, Math.max(15, (used.user + used.system) / 435 - (performance.now() - began)))
  }
  paths.push(trajectory)
  writeFileSync(checkpoint + '.tmp', JSON.stringify(study) + '\n')
  renameSync(checkpoint + '.tmp', checkpoint)
}
for (let i = 0; i < config.paths; i++) {
  for (const id of fastScenarios) run(id, (study.runs[id] ??= []), i)
  for (const id of ['fade', 'return'] as const) run(id, study.prior[id], i, true)
  console.log('完成', i + 1, '/', config.paths, '组新数据，平均单核', percent().toFixed(1) + '%')
}
renameSync(checkpoint, file)
