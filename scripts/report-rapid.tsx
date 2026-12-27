import { readFileSync, writeFileSync } from 'node:fs'
import { fastLabels, fastScenarios, type FastStudy, type Study } from '../lib/coffee-learning'
import { rapidReport, rapidRows } from '../lib/rapid-report'
import { Rapid } from '../app/evaluation-rapid'
import { coffeeDocument } from './coffee-document'
import { csv } from '../app/ui'

const base = 'docs/coffeebar-rapid'
const study: FastStudy = JSON.parse(readFileSync(base + '.json', 'utf8'))
const old: Study = JSON.parse(readFileSync('docs/coffeebar-continual.json', 'utf8'))
const report = rapidReport(study, old, fastLabels)
const output = (suffix: string, rows: unknown[][]) =>
  writeFileSync(base + suffix + '.csv', '\uFEFF' + csv(rows) + '\n')
const cash: unknown[][] = [
  [
    '场景',
    '路径种子',
    '月份',
    '半月',
    '历史可选反馈',
    '最近完整拟合样本量',
    '新增可选反馈',
    '探索决策数',
    '本期AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结首月AI净收益(分)',
    '上版AI整月净收益(分，仅前8月下半月列出)',
    '相对冻结AI动作改变数',
    '实际营销费(分)',
    '探索预期损失(分)',
    '暂停分群数',
    '恢复且有分歧的分群数',
    '净收益预警数',
    '响应预警数',
    '跨群预警数',
    '定向验证数',
  ],
]
const rows: unknown[][] = [
  [
    '种子',
    '分群',
    '差异消失时新版有个体化分歧',
    '新旧共同适用暂停对比',
    '新版首次暂停天数',
    '旧版首次暂停天数(仅共同适用)',
    '是否在恢复观察组',
    '差异回归后首次恢复天数',
    '恢复方式',
    '持续30天',
    '前30天合计期望净收益差为正',
    '差异未回归时重启天数',
    '提前恢复',
    '未触发暂停但分群验证关闭',
  ],
]
const flag = (v: boolean) => (v ? '是' : '否')
for (const e of report.events.cases)
  rows.push([
    e.seed,
    e.segment,
    flag(e.atRisk),
    flag(e.matched),
    e.stopped,
    e.oldStop,
    flag(e.eligible),
    e.back.days,
    e.back.method === 'net' ? '正收益验证' : e.back.method === 'calibration' ? '校准回升和正向验证' : '',
    flag(e.back.held),
    flag(e.back.profitable),
    e.flat.days,
    flag(e.early),
    flag(e.naturalOff),
  ])
for (const id of fastScenarios)
  for (const [i, path] of study.runs[id].entries()) {
    const prior = old.runs[id === 'return' ? 'fade' : id][i]
    path.months.forEach((m, t) => {
      const g = Object.values(m.groups)
      const month = Math.floor(t / 2)
      const triggers = (value: string) => g.filter((x) => x.monitor!.trigger === value).length
      cash.push([
        fastLabels[id],
        path.seed,
        month + 1,
        t % 2 ? '下' : '上',
        m.trained,
        m.anchorN,
        m.feedback,
        m.explored,
        m.ai,
        m.stage,
        m.fixedAI,
        t % 2 && month < 8 ? prior.months[month].ai : '',
        m.policyChanges,
        m.marketing,
        m.expectedExplorationCost,
        g.filter((x) => x.monitor!.status === 'fallback').length,
        g.filter((x) => x.monitor!.status === 'restored' && x.on && x.auditN).length,
        triggers('net'),
        triggers('response'),
        triggers('shared'),
        g.reduce((n, x) => n + x.probes!, 0),
      ])
    })
  }
writeFileSync(base + '-summary.json', JSON.stringify(report) + '\n')
output('', rapidRows(report))
output('-periods', cash)
output('-recovery', rows)
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>双基准长期验证
        </h1>
        <Rapid report={report} />
      </>,
    ),
)
console.log('已归档', cash.length - 1, '条半月结算、', rows.length - 1, '组配对监测记录')
