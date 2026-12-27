import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import {
  guardScenarios,
  guardPairs,
  guardDesign as config,
  months,
  type GuardStudy,
  type GuardScenario,
  type Trajectory,
} from '../lib/coffee-learning'

const file = 'docs/coffeebar-guard.json',
  checkpoint = file + '.partial'
const study: GuardStudy = existsSync(checkpoint)
  ? JSON.parse(readFileSync(checkpoint, 'utf8'))
  : { config, runs: {}, prior: {} }
if (JSON.stringify(config) !== JSON.stringify(study.config)) throw Error('模拟设计与断点不一致')
const wait = new Int32Array(new SharedArrayBuffer(4))
const cpu = process.cpuUsage(),
  begin = performance.now()
function used() {
  const usage = process.cpuUsage(cpu)
  return (usage.user + usage.system) / 1000
}
function run(id: GuardScenario, paths: Trajectory[], i: number, prior = false) {
  const seed = config.seed + 10007 * (i + 1)
  if (paths[i]) {
    if (paths[i].seed !== seed || paths[i].months.length !== config.periods) throw Error('无效断点')
    return
  }
  const generator = months(id, seed, config, true, true, prior ? 'guardBaseline' : 'guard')
  const trajectory: Trajectory = { seed, months: [] }
  for (let t = 0; t < config.periods; t++) {
    const start = performance.now(),
      work = used()
    const step = generator.next()
    if (step.done) throw Error('缺少评估期')
    const m = step.value
    if (t === 0 && (m.policyChanges || m.ai !== m.fixedAI)) throw Error('未冻结首期策略')
    if (prior) {
      const reference = study.runs[id][i].months[t]
      if (
        reference.stage !== m.stage ||
        reference.fixedStage !== m.fixedStage ||
        reference.feedback !== m.feedback
      )
        throw Error('两版评估样本不一致')
    }
    trajectory.months.push(m)
    Atomics.wait(wait, 0, 0, Math.max(12, (used() - work) / 0.435 - (performance.now() - start)))
  }
  paths.push(trajectory)
  writeFileSync(checkpoint + '.tmp', JSON.stringify(study) + '\n')
  renameSync(checkpoint + '.tmp', checkpoint)
}
for (let i = 0; i < config.paths; i++) {
  for (const id of guardScenarios) run(id, (study.runs[id] ??= []), i)
  for (const id of guardPairs) run(id, (study.prior[id] ??= []), i, true)
  console.log(
    '已完成',
    i + 1,
    '/',
    config.paths,
    '组，平均单核',
    ((100 * used()) / (performance.now() - begin)).toFixed(1) + '%',
  )
}
renameSync(checkpoint, file)
