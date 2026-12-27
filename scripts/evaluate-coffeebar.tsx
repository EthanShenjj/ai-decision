// npm run evaluate:coffee regenerates the built-in example and an offline report.
import { writeFileSync } from 'node:fs'
import { coffeeDocument } from './coffee-document'
import { Diagnosis, ExperimentInfo, Trial } from '../app/evaluation-report'
import { count, csv } from '../app/ui'
import { defaultConfig } from '../lib/evaluation'
import { analyze, evaluationRows, samplePlan } from '../lib/evaluation-report'
import { runCoffee } from '../lib/evaluation-run'

const run = runCoffee(defaultConfig)
if (!run.simulation) throw Error('缺少模拟诊断')
const report = analyze(run, 0, 1, 0.95)
const exploration = analyze(
  run,
  run.arms.findIndex((a) => a.id === 'explore10'),
  1,
  0.95,
)
const plan = (k: number, cents: number) => samplePlan(report.sd!, cents, report.confidence, 0.8, k)!
const html = coffeeDocument(
  <>
    <h1>CoffeeBar 决策效果评估</h1>
    <p className="report-lead">在原始场景中比较 5 种营销策略，主指标为 72 小时人均净收益。</p>
    <ExperimentInfo run={run} report={report} />
    <div className="report-summary">
      <p>
        关闭探索的因果 AI 相比固定运营规则，人均净收益
        {report.vs.find((v) => v.b.id === 'rules')!.verdict}。与分群最优相比，{report.main.verdict}
        。建议继续用分群最优做对照。
      </p>
      <p>
        保留 10% 探索时，因果 AI 相比分群最优的人均净收益差为 {(exploration.main.delta / 100).toFixed(3)}{' '}
        元，{exploration.main.verdict}
        。这里没有计入探索对未来模型的价值。
      </p>
    </div>
    <h2 className="report-title">
      <span>01</span>随机对照
    </h2>
    <Trial run={run} report={report} />
    <h2 className="report-title">
      <span>02</span>模拟诊断
    </h2>
    <p className="report-sub">
      消除分组带来的会员构成差异后，在同一批人身上复盘两种策略。理论最优和各动作期望值仅模拟器可见。
    </p>
    <Diagnosis sim={run.simulation} report={report} />
    <h2 className="report-title">
      <span>03</span>样本量规划
    </h2>
    <p>
      参考分群最优组的标准差 {(report.sd! / 100).toFixed(3)} 元，按 95% 置信度、80%
      功效和等量分组做双侧正态近似。只比较两个策略时，所需人数更少。
    </p>
    <div className="ev-plan">
      {[20, 5].map((cents) => (
        <div key={cents}>
          <small>检测人均 {cents} 分差异 · 五组全比较</small>
          <strong>每组 {count(plan(5, cents).perArm)} 人</strong>
          <p>仅两组比较时每组约 {count(plan(2, cents).perArm)} 人</p>
        </div>
      ))}
    </div>
    <small>
      所有会员、授权、订单和成本均为合成数据。结果只适用于本次模拟设定，无法推断真实投放效果。
    </small>
  </>,
)
const file = 'docs/coffeebar-evaluation'
writeFileSync(file + '.json', JSON.stringify(run, null, 2) + '\n')
writeFileSync(file + '.csv', '\ufeff' + csv(evaluationRows(run, report)) + '\n')
writeFileSync(file + '.html', '<!doctype html>' + html + '\n')
console.table(
  report.vs.map(({ b, delta, test, verdict }) => ({
    reference: b.name,
    deltaYuan: delta / 100,
    low: test!.low / 100,
    high: test!.high / 100,
    adjustedP: test!.adjustedP,
    verdict,
  })),
)
console.log('Generated', file + '.{json,csv,html}')
