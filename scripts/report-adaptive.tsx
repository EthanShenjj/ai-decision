import { writeFileSync } from 'node:fs'
import { csv, Table } from '../app/ui'
import { ExperimentInfo, Trial, Diagnosis } from '../app/evaluation-report'
import { Stability } from '../app/evaluation-stability'
import { type EvaluationRun, type Simulation } from '../lib/evaluation'
import { analyze, pairedReplay, evaluationRows } from '../lib/evaluation-report'
import { coffeeDocument } from './coffee-document'
import validation from '../docs/coffeebar-adaptive-validation.json'
import original from '../docs/coffeebar-adaptive-original.json'
import higher from '../docs/coffeebar-adaptive-higher.json'
import lower from '../docs/coffeebar-adaptive-lower.json'

const run = validation as EvaluationRun
const sim = run.simulation!
const report = analyze(run, 0, 1, 0.95)
const compare = (i: number, j: number, s: Simulation = sim) => pairedReplay(s, i, j, report.confidence)
const perRound = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const oldLoss = compare(4, 3).mean,
  currentLoss = compare(2, 0).mean
const checks: [string, Simulation][] = [
  ['新种子主试验', sim],
  ['原 20 轮复核', original.simulation as Simulation],
  ['短信授权者自然购买率较高', higher.simulation as Simulation],
  ['短信授权者自然购买率较低', lower.simulation as Simulation],
]
const html = coffeeDocument(
  <>
    <h1>CoffeeBar 触达与探索优化</h1>
    <p className="report-lead">
      用独立训练的 100 轮合成数据，检验优化后的因果 AI 能否稳定超过分群最优。
    </p>
    <ExperimentInfo run={run} report={report} />
    <div className="report-summary">
      <p>
        与原先固定 10% 探索相比，自适应探索在 {compare(0, 3).wins} 轮中胜出，每 2 万人平均多获得{' '}
        {perRound(compare(0, 3).mean)} 元。与分群最优相比，{compare(0, 1).verdict}。关闭探索后，
        {compare(2, 1).verdict}。
      </p>
      <p>
        平均每轮探索净损失从 {perRound(oldLoss)} 元降至 {perRound(currentLoss)} 元，下降{' '}
        {((1 - currentLoss / oldLoss) * 100).toFixed(1)}
        %。这项比较分别使用各自关闭探索的版本作参照，未估算后续训练价值。
      </p>
    </div>
    <h2 className="report-title">
      <span>01</span>主试验的跨轮稳定性
    </h2>
    <Stability sim={sim} report={report} />
    <h2 className="report-title">
      <span>02</span>原样本与授权偏差复核
    </h2>
    <p className="report-sub">
      以分群最优为参照，正数代表优化 AI
      每轮净收益更高。各场景单独报告，两组授权压力测试使用相同随机序列，只改变自然购买倾向与授权的关系。
    </p>
    <div className="ev-blocks">
      <section>
        <Table
          heads={['模拟场景', '优化方式', '胜 / 平 / 负', '每轮净差（元）', '95% 区间（元）', '判断']}
        >
          {checks.flatMap(([label, s]) =>
            [0, 2].map((i) => {
              const d = compare(i, 1, s)
              return (
                <tr key={label + i}>
                  <td>{label}</td>
                  <td>{i === 0 ? '自适应探索' : '关闭探索'}</td>
                  <td>
                    {d.wins} / {d.ties} / {d.losses}
                  </td>
                  <td>{perRound(d.mean)}</td>
                  <td>{d.test ? perRound(d.test.low) + ' 至 ' + perRound(d.test.high) : '—'}</td>
                  <td>{d.verdict}</td>
                </tr>
              )
            }),
          )}
        </Table>
        <small>
          原样本参与问题发现。两组压力测试只衡量模拟假设变化的影响，不能合并到新种子主试验中。各场景内对
          10 项比较做 Bonferroni 校正。
        </small>
      </section>
    </div>
    <h2 className="report-title">
      <span>03</span>互斥随机分组
    </h2>
    <p className="report-sub">
      同一批新种子会员另按策略随机分成五组，每组 40
      万人。每名会员只贡献一条观测，组间会员构成与订单波动会使结果不同于同人回放。
    </p>
    <Trial run={run} report={report} />
    <h2 className="report-title">
      <span>04</span>按会员阶段诊断
    </h2>
    <Diagnosis sim={sim} report={report} />
    <p className="ev-local">
      全部数据均为模拟。优化逻辑只使用历史的合格不触达组、触达组及其分配概率，不读取模拟器设定的真实购买概率。
    </p>
  </>,
)
writeFileSync('docs/coffeebar-adaptive.html', '<!doctype html>' + html + '\n')
writeFileSync('docs/coffeebar-adaptive.csv', '\ufeff' + csv(evaluationRows(run, report)) + '\n')
