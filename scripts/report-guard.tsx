import { readFileSync, writeFileSync } from 'node:fs'
import {
  guardDesign,
  guardScenarios,
  guardPairs,
  guardLabels,
  type GuardStudy,
  type Trajectory,
} from '../lib/coffee-learning'
import { actionIds } from '../lib/coffeebar-simulation'
import { guardReport, guardRows } from '../lib/guard-report'
import { Guard } from '../app/evaluation-guard'
import { coffeeDocument } from './coffee-document'
import { csv } from '../app/ui'

const base = 'docs/coffeebar-guard'
const study: GuardStudy = JSON.parse(readFileSync(base + '.json', 'utf8'))
if (JSON.stringify(study.config) !== JSON.stringify(guardDesign)) throw Error('本轮种子或实验设计不符')
const report = guardReport(study, guardLabels)
const output = (suffix: string, rows: unknown[][]) =>
  writeFileSync(base + suffix + '.csv', '\uFEFF' + csv(rows) + '\n')
const periods: unknown[][] = [
  [
    '版本',
    '场景',
    '路径种子',
    '月份',
    '半月',
    '已结算历史',
    '完整拟合样本',
    '新增可选反馈',
    'AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结首月AI净收益(分)',
    'AI营销支出(分)',
    '探索决策数',
    '探索预期损失(分)',
    '动作与冻结首月AI不同的次数',
  ],
]
const groups: unknown[][] = [
  [
    '版本',
    '场景',
    '路径种子',
    '月份',
    '半月',
    '分群',
    '监测状态',
    '执行模型',
    '历史版本',
    '本期可选决策',
    'AI较分群(分)',
    'AI较冻结(分)',
    '营销支出(分)',
    '优势不足改选',
    '响应衰减改选',
    '止损改选',
    '改选预期净差(分)',
    '新旧推荐分歧',
    '执行新推荐',
    '执行旧推荐',
    '新版定向探索抽中',
    '新版定向探索预期次数',
    '前期已结算模型分歧数',
    '择优保守下限(分)',
    'AI选择赠品而分群未选次数',
    '该部分较分群净差(分)',
    ...actionIds.flatMap((id) => [
      id + '分配数',
      id + '状态',
      id + '监测样本',
      id + '预测残差(分)',
      id + '衰减扣减(分)',
    ]),
  ],
]
const shock: unknown[][] = [
  [
    '种子',
    '分群',
    '动作',
    '第5月首次决策时已预警',
    '首次预警天数',
    '首次止损天数',
    '效果下降首半月分配数',
    '下半月分配数',
    '新版第1–4月',
    '新版第5–8月',
    '新版第9–12月',
    '上版第1–4月',
    '上版第5–8月',
    '上版第9–12月',
    '第5–12月该分群较上版实际净差(元)',
  ],
]
for (const arm of report.stress)
  for (const p of arm.cases)
    shock.push([
      p.seed,
      arm.segment,
      arm.action,
      p.already ? '是' : '否',
      p.first,
      p.hard,
      p.firstBatch,
      p.nextBatch,
      p.before,
      p.after,
      p.last,
      p.oldBefore,
      p.oldAfter,
      p.oldLast,
      p.delta / 100,
    ])
function detail(label: string, scenario: string, paths: Trajectory[]) {
  for (const p of paths)
    p.months.forEach((m, t) => {
      const prefix = [label, scenario, p.seed, 1 + Math.floor(t / 2), t % 2 ? '下' : '上']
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
      ])
      for (const [name, g] of Object.entries(m.groups)) {
        const monitor = g.monitor!,
          mem = monitor.memory!,
          a = g.guard!
        groups.push([
          ...prefix,
          name,
          monitor.status,
          mem.selected,
          mem.saved,
          g.eligible,
          a.delta,
          a.fixedDelta,
          a.cost,
          a.switched.margin,
          a.switched.decay,
          a.switched.stop,
          a.expectedSwitch,
          g.contests,
          g.currentDraws,
          g.historyDraws,
          label === '新版' ? a.targeted : null,
          label === '新版' ? a.targetMass : null,
          mem.compared,
          mem.lowerCents,
          a.giftVsCheaper,
          a.giftVsCheaperDelta,
          ...actionIds.flatMap((id) => {
            const v = monitor.actions?.[id]
            return [a.assigned[id] ?? 0, v?.status, v?.n, v?.residualCents, v?.penaltyCents]
          }),
        ])
      }
    })
}
for (const id of guardScenarios) detail('新版', guardLabels[id], study.runs[id])
for (const id of guardPairs) detail('上版', guardLabels[id], study.prior[id])
writeFileSync(base + '-summary.json', JSON.stringify(report) + '\n')
output('', guardRows(report))
output('-periods', periods)
output('-groups', groups)
output('-shock', shock)
output('-shock-periods', [
  ['分群', '动作', '月份', '半月', '实际分配次数', '监测样本不足路径数', '止损路径数', '总路径数'],
  ...report.stress.flatMap((g) =>
    g.periods.map((m, i) => [
      g.segment,
      g.action,
      5 + Math.floor(i / 2),
      i % 2 ? '下' : '上',
      m.assigned,
      m.underMinimum,
      m.stopped,
      report.config.paths,
    ]),
  ),
])
output('-changes', [
  [
    '场景',
    '分群',
    '赠品短信增减次数',
    '成交收入差(元/2万次)',
    '营销支出差(元/2万次)',
    '净收益差(元/2万次)',
  ],
  ...report.prior.flatMap((p) =>
    p.contributions.map((g) => [p.name, g.segment, g.gift, g.gross / 100, g.spend / 100, g.net / 100]),
  ),
])
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>动作止损与持续学习验证
        </h1>
        <Guard report={report} />
      </>,
    ),
)
console.log(
  '已生成',
  periods.length - 1,
  '条半月结算，',
  groups.length - 1,
  '条分群记录，',
  shock.length - 1,
  '个压力测试实例',
)
