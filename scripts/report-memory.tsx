import { readFileSync, writeFileSync } from 'node:fs'
import {
  fastLabels,
  fastScenarios,
  memoryDesign,
  type MemoryStudy,
  type Trajectory,
} from '../lib/coffee-learning'
import { memoryReport, memoryRows } from '../lib/memory-report'
import { Memory } from '../app/evaluation-memory'
import { coffeeDocument } from './coffee-document'
import { csv } from '../app/ui'

const base = 'docs/coffeebar-memory'
const study: MemoryStudy = JSON.parse(readFileSync(base + '.json', 'utf8'))
if (JSON.stringify(study.config) !== JSON.stringify(memoryDesign)) throw Error('不是本轮新种子设计')
const report = memoryReport(study, fastLabels)
const output = (suffix: string, rows: unknown[][]) =>
  writeFileSync(base + suffix + '.csv', '\uFEFF' + csv(rows) + '\n')
const periods: unknown[][] = [
  [
    '版本',
    '场景',
    '随机种子',
    '月',
    '半月',
    '已结算历史样本量',
    '完整拟合样本量',
    '新增可选反馈',
    'AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结首月AI净收益(分)',
    '触达和补贴(分)',
    '总探索决策',
    '总探索预期损失(分)',
    '相对冻结AI动作改变数',
    '新旧推荐分歧数',
    '暂停期可选决策',
    '暂停期探索数',
    '暂停复查预期损失(分)',
  ],
]
const groups: unknown[][] = [
  [
    '版本',
    '场景',
    '随机种子',
    '月',
    '半月',
    '分群',
    '个体化启用',
    '监测状态',
    '恢复方式',
    '历史版本',
    '当前版本',
    '选用策略',
    '复查状态',
    '已结算分歧数',
    '新减旧估计(分/分歧)',
    '估计下限(分/分歧)',
    '本期可选决策',
    '个体与分群推荐分歧',
    '新旧推荐分歧',
    '按新推荐分配',
    '按历史推荐分配',
    '暂停期探索数',
    '暂停复查预期损失(分)',
    '个体化相对保护分群期望差(分)',
  ],
]
const records: unknown[][] = [
  [
    '版本',
    '随机种子',
    '分群',
    '差异消失时启用且有分歧',
    '首次暂停天数',
    '提前重启',
    '严格恢复观察组',
    '两版共同恢复观察组',
    '首次重启天数',
    '保持30天',
    '保持且有正向机会',
    '重启方式',
    '持续消失时重启天数',
    '第9月初暂停',
    '全部暂停组首次重启天数',
    '全部暂停组持续消失时重启天数',
  ],
]
const flag = (yes: boolean) => (yes ? '是' : '否')
for (const { seed, segment, current, previous } of report.events.rows) {
  for (const [label, e] of [
    ['新版', current],
    ['上版', previous],
  ] as const)
    records.push([
      label,
      seed,
      segment,
      flag(e.atRisk),
      e.stopped,
      flag(e.early),
      flag(e.eligible),
      flag(current.eligible && previous.eligible),
      e.back.days,
      flag(e.back.held),
      flag(e.back.profitable),
      e.back.method,
      e.flat.days,
      flag(e.broad),
      e.broadBack.days,
      e.broadFlat.days,
    ])
}
function detail(label: string, scenario: string, paths: Trajectory[]) {
  for (const path of paths)
    path.months.forEach((m, t) => {
      const prefix = [label, scenario, path.seed, 1 + Math.floor(t / 2), t % 2 ? '下' : '上']
      let paused = 0,
        draws = 0,
        cost = 0,
        contests = 0
      for (const [segment, g] of Object.entries(m.groups)) {
        const monitor = g.monitor!,
          mem = monitor.memory
        if (monitor.status === 'fallback') paused += g.eligible
        draws += g.reviewDraws!
        cost += g.reviewCost!
        contests += g.contests!
        groups.push([
          ...prefix,
          segment,
          flag(g.on),
          monitor.status,
          monitor.fast?.recovery,
          mem?.saved,
          mem?.version,
          mem?.selected,
          mem?.review,
          mem?.compared,
          mem?.meanCents,
          mem?.lowerCents,
          g.eligible,
          g.auditN,
          g.contests,
          g.currentDraws,
          g.historyDraws,
          g.reviewDraws,
          g.reviewCost,
          g.benefit,
        ])
      }
      periods.push([
        ...prefix,
        m.trained,
        m.anchorN,
        m.feedback,
        m.ai,
        m.stage,
        m.fixedAI,
        m.marketing,
        m.explored,
        m.expectedExplorationCost,
        m.policyChanges,
        contests,
        paused,
        draws,
        cost,
      ])
    })
}
for (const id of fastScenarios) detail('新版', fastLabels[id], study.runs[id])
for (const id of ['fade', 'return'] as const) detail('上版', fastLabels[id], study.prior[id])
writeFileSync(base + '-summary.json', JSON.stringify(report) + '\n')
output('', memoryRows(report))
output('-periods', periods)
output('-groups', groups)
output('-recovery', records)
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>策略记忆与持续学习验证
        </h1>
        <Memory report={report} />
      </>,
    ),
)
console.log(
  '已核对',
  periods.length - 1,
  '条半月路径结算、',
  groups.length - 1,
  '条分群选择和',
  records.length - 1,
  '个恢复实例',
)
