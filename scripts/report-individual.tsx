import { writeFileSync } from 'node:fs'
import { csv } from '../app/ui'
import { ExperimentInfo, Trial, Diagnosis } from '../app/evaluation-report'
import { Stability } from '../app/evaluation-stability'
import { analyze, pairedReplay, evaluationRows } from '../lib/evaluation-report'
import { comparisons, validation as run, individualStudies } from '../lib/individual-archive'
import { coffeeDocument } from './coffee-document'

const sim = run.simulation
const report = analyze(run, 0, 1, 0.95)
const compare = (i: number, j: number) => pairedReplay(sim, i, j, report.confidence)
const main = compare(0, 1),
  fine = compare(0, 3),
  frozen = compare(4, 3),
  prior = compare(0, 2)
const yuan = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const studies = comparisons(report.confidence)
const historical = studies.find((s) => s.primary && s.label === '原场景复测')!.comparison
const html = coffeeDocument(
  <>
    <h1>CoffeeBar 同一分群内的个体决策</h1>
    <p className="report-lead">同样的会员阶段和渠道权限下，行为差异能让 AI 选出更赚钱的动作吗？</p>
    <ExperimentInfo run={run} report={report} />
    <div className="report-summary">
      <p>
        <strong>个体 AI 的优势取决于行为特征对渠道效果的影响。</strong>
        在人为设定响应差异明显的主试验里，保留探索的个体 AI 对分群最优赢了 {main.wins} / {sim.rounds}{' '}
        轮，每 2 万人平均多 {yuan(main.mean)} 元，较上一版优化 AI 多 {yuan(prior.mean)} 元。
        在上次的原始场景里只赢了 {historical.wins} 轮，平均少 {yuan(-historical.mean)} 元。
      </p>
      <p>
        给分群策略相同的行为信息后，个体 AI 赢了 {fine.wins} 轮，每轮差 {yuan(fine.mean)} 元，
        {fine.verdict}。 关闭探索后，两者的差距为 {yuan(frozen.mean)} 元，{frozen.verdict}。
        这项对比只考虑当前 72 小时的收益，长期学习价值未计入。
      </p>
      <p>
        主试验互斥随机分组的结果为「{report.main.verdict}
        」。当前证据不足以支持全面切换，尤其应单独检查加购未付和沉默会员。
      </p>
    </div>
    <h2 className="report-title">
      <span>01</span>同一批会员的回放与跨场景复核
    </h2>
    <Stability sim={sim} report={report} showStudies />
    <h2 className="report-title">
      <span>02</span>互斥随机分组
    </h2>
    <p className="report-sub">
      同一批模拟评估会员随机分到六个策略，每人只记录一组结果。组间会员差异使区间更宽。此处与回放共用样本。
    </p>
    <Trial run={run} report={report} />
    <h2 className="report-title">
      <span>03</span>各会员阶段的收益与决策质量
    </h2>
    <Diagnosis sim={sim} report={report} />
    <p className="ev-local">
      模拟数据来自独立生成的会员、行为和订单。模型只使用决策时已有的特征和历史随机分配记录。净收益扣除触达与已核销赠品的成本，未扣商品成本。模拟器的真实概率仅用于生成结果和事后诊断。
    </p>
  </>,
)
writeFileSync('docs/coffeebar-individual.html', '<!doctype html>' + html + '\n')
const rows: unknown[][] = [
  [
    '内置实验',
    '种子',
    '评估策略',
    '参照策略',
    '胜',
    '平',
    '负',
    '每轮净差（元）',
    '95% 下限（元）',
    '95% 上限（元）',
    '校正 p 值',
    '结论',
  ],
  ...studies.map(({ label, seed, strategy, baseline, comparison: d }) => [
    label,
    seed,
    strategy,
    baseline,
    d.wins,
    d.ties,
    d.losses,
    d.mean / 100,
    d.test && d.test.low / 100,
    d.test && d.test.high / 100,
    d.test?.adjustedP,
    d.verdict,
  ]),
]
for (const [study, label] of individualStudies) {
  rows.push([], [label], ...evaluationRows(study, analyze(study, 0, 1, report.confidence)))
}
writeFileSync('docs/coffeebar-individual.csv', '\ufeff' + csv(rows) + '\n')
