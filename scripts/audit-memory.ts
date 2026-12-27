import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { months, type MemoryStudy, type Trajectory } from '../lib/coffee-learning'
import { csv } from '../app/ui'

// Post-hoc breakdown. The model never receives the selected paths or
// reference rewards. Reconcile each replay against all 24 original periods.
const root = 'docs/coffeebar-memory'
const study: MemoryStudy = JSON.parse(readFileSync(root + '.json', 'utf8'))
const diff = (p: Trajectory) => p.months.slice(16).reduce((s, m) => s + m.ai - m.stage, 0)
const worst = study.runs.return
  .slice()
  .sort((a, b) => diff(a) - diff(b))
  .slice(0, 2)
const output: unknown[][] = [
  [
    '路径种子',
    '第9–12月分群',
    'AI动作',
    '分群动作',
    '决策数',
    '实际净收益差(元)',
    '模拟期望净收益差(元)',
  ],
]
const wait = new Int32Array(new SharedArrayBuffer(4))
for (const p of worst) {
  const map = new Map<
    string,
    { segment: string; action: string; ref: string; n: number; net: number; expected: number }
  >()
  const series = months(
    'return',
    p.seed,
    study.config,
    true,
    true,
    'memory',
    (t, segment, action, ref, net, expected) => {
      if (t < 16 || action === ref) return
      const key = [segment, action, ref].join('/')
      const row = map.get(key) ?? { segment, action, ref, n: 0, net: 0, expected: 0 }
      row.n++
      row.net += net
      row.expected += expected
      map.set(key, row)
    },
  )
  for (const original of p.months) {
    const start = performance.now(),
      cpu = process.cpuUsage()
    const item = series.next()
    assert.equal(item.done, false)
    assert.deepEqual(JSON.parse(JSON.stringify(item.value)), original)
    const delta = process.cpuUsage(cpu)
    Atomics.wait(
      wait,
      0,
      0,
      Math.max(15, (delta.user + delta.system) / 410 - (performance.now() - start)),
    )
  }
  const rows = [...map.values()].sort((a, b) => a.net - b.net)
  assert.equal(
    rows.reduce((s, v) => s + v.net, 0),
    diff(p),
  )
  for (const v of rows)
    output.push([p.seed, v.segment, v.action, v.ref, v.n, v.net / 100, v.expected / 100])
  console.log(p.seed, diff(p) / 100, '元，已核对所有期数')
}
writeFileSync(root + '-losses.csv', '\uFEFF' + csv(output) + '\n')
