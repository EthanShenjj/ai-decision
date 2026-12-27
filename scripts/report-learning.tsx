import { readFileSync, writeFileSync } from 'node:fs'
import { labels, scenarios, type Study } from '../lib/coffee-learning'
import { learningRows, summarize } from '../lib/learning-report'
import { coffeeDocument } from './coffee-document'
import { Learning } from '../app/evaluation-learning'
import { csv } from '../app/ui'

const base = 'docs/coffeebar-learning'
const study: Study = JSON.parse(readFileSync(base + '.json', 'utf8'))
const report = summarize(study, labels)
writeFileSync(base + '-summary.json', JSON.stringify(report) + '\n')
writeFileSync(base + '.csv', '\uFEFF' + csv(learningRows(report)) + '\n')
const rows: unknown[][] = [
  [
    '场景',
    '独立路径种子',
    '月份',
    '训练样本',
    '新增反馈',
    '覆盖系数和',
    '探索次数',
    'AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结AI净收益(分)',
    '冻结分群净收益(分)',
    '关闭复核净收益(分)',
    'AI营销支出(分)',
    '较冻结AI动作改变数',
    '较冻结分群动作改变数',
    'AI较滚动分群预期差额(分)',
    '正机会数',
    '原漏判数',
    '新漏判数',
    '原误启用数',
    '新误启用数',
  ],
]
for (const id of scenarios)
  for (const path of study.runs[id]) {
    path.months.forEach((m, i) => {
      const g = Object.values(m.groups)
      const opportunities = g.filter((v) => v.benefit > 1e-6)
      const other = g.filter((v) => v.benefit <= 1e-6)
      rows.push([
        labels[id],
        path.seed,
        i + 1,
        m.trained,
        m.feedback,
        m.feedbackWeight,
        m.explored,
        m.ai,
        m.stage,
        m.fixedAI,
        m.fixedStage,
        m.oldGate,
        m.marketing,
        m.policyChanges,
        m.stageChanges,
        m.expectedAI - m.expectedStage,
        opportunities.length,
        opportunities.filter((v) => !v.before).length,
        opportunities.filter((v) => !v.on).length,
        other.filter((v) => v.before).length,
        other.filter((v) => v.on).length,
      ])
    })
  }
writeFileSync(base + '-months.csv', '\uFEFF' + csv(rows) + '\n')
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>个体化机会复核与持续学习
        </h1>
        <Learning report={report} />
      </>,
    ),
)
console.log('长期评估已归档', rows.length - 1, '条逐月记录')
