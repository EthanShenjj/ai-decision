import { readFileSync, writeFileSync } from 'node:fs'
import { labels, scenarios, type Study } from '../lib/coffee-learning'
import { continualReport, continualRows } from '../lib/continual-report'
import { coffeeDocument } from './coffee-document'
import { Continual } from '../app/evaluation-continual'
import { csv } from '../app/ui'

const base = 'docs/coffeebar-continual'
const study: Study = JSON.parse(readFileSync(base + '.json', 'utf8'))
const report = continualReport(study, labels)
const output = (suffix: string, rows: unknown[][]) =>
  writeFileSync(base + suffix + '.csv', '\uFEFF' + csv(rows) + '\n')
writeFileSync(base + '-summary.json', JSON.stringify(report) + '\n')
output('', continualRows(report))
const monthly: unknown[][] = [
  [
    '场景',
    '独立路径种子',
    '月',
    '训练样本',
    '新增可选反馈',
    '探索决策数',
    'AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结首月AI净收益(分)',
    '冻结分群净收益(分)',
    '同模型关闭回退和定向验证(分)',
    '同模型无探索(分)',
    '预计探索损失(分)',
    'AI营销支出(分)',
    'AI较分群预期差(分)',
    '较冻结AI动作改变数',
    '定向验证次数',
    '暂停分群数',
    '恢复分群数',
    '降权分群数',
  ],
]
const groups: unknown[][] = [
  [
    '场景',
    '独立路径种子',
    '月',
    '分群',
    '个体化开启',
    '状态',
    '触发原因',
    '近期分歧样本',
    '估算个人较分群净收益(分/分歧人)',
    '预警上界(分/分歧人)',
    '响应样本',
    '响应校准比',
    '历史权重保留比例',
    '建议分歧探索率',
    '可选反馈数',
    '本期分歧人数',
    '定向验证数',
    '暂停后动作改变数',
    '个体化相对保护分群的预期净收益(分)',
  ],
]
const state = { watch: '观察', stable: '近期均值为正', fallback: '暂停', restored: '恢复' }
const reason = {
  net: '净收益衰减',
  response: '行为响应衰减',
  hold: '维持暂停',
  positive: '新正收益证据',
  shared: '跨群响应衰减',
  rebound: '响应恢复',
}
for (const id of scenarios)
  for (const path of study.runs[id]) {
    path.months.forEach((m, i) => {
      const key = [labels[id], path.seed, i + 1]
      const g = Object.values(m.groups)
      monthly.push([
        ...key,
        m.trained,
        m.feedback,
        m.explored,
        m.ai,
        m.stage,
        m.fixedAI,
        m.fixedStage,
        m.shadow,
        m.greedy,
        m.expectedExplorationCost,
        m.marketing,
        m.expectedAI - m.expectedStage,
        m.policyChanges,
        g.reduce((n, v) => n + v.probes!, 0),
        g.filter((v) => v.monitor!.status === 'fallback').length,
        g.filter((v) => v.monitor!.status === 'restored').length,
        g.filter((v) => v.monitor!.weight < 1).length,
      ])
      for (const [name, v] of Object.entries(m.groups)) {
        const a = v.monitor!
        groups.push([
          ...key,
          name,
          v.on ? '是' : '否',
          state[a.status],
          a.trigger ? reason[a.trigger] : '',
          a.n,
          a.meanCents,
          a.upperCents,
          a.responseN,
          a.responseRatio,
          a.weight,
          a.exploration,
          v.eligible,
          v.auditN,
          v.probes,
          v.fallbackChanges,
          v.benefit,
        ])
      }
    })
  }
output('-months', monthly)
output('-groups', groups)
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>长期学习与分群最优策略对比
        </h1>
        <Continual report={report} />
      </>,
    ),
)
console.log('已归档', monthly.length - 1, '条月度记录，', groups.length - 1, '条分群监测记录')
