import { writeFileSync } from 'node:fs'
import { Table, csv } from '../app/ui'
import { Stability } from '../app/evaluation-stability'
import { ExperimentInfo, Trial, Diagnosis } from '../app/evaluation-report'
import { autoArchive, autoComparisons, autoMain as run } from '../lib/auto-archive'
import { analyze, evaluationRows } from '../lib/evaluation-report'
import { coffeeDocument } from './coffee-document'

const report = analyze(run, 0, 1, 0.95)
const sim = run.simulation
const main = autoComparisons(0, 1, 0.95)
const vsPrevious = autoComparisons(0, 2, 0.95)
const vsFine = autoComparisons(0, 3, 0.95)
const vsStageOff = autoComparisons(4, 1, 0.95)
const gateOnly = autoComparisons(4, 5, 0.95)
const stable = main.filter((d) => d.paired.stable)
const yuan = (c: number) =>
  (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const signed = (c: number) => (c > 0 ? '+' : '') + yuan(c)
const wins = (d: (typeof main)[number]) => d.paired.wins + ' / ' + d.run.simulation.rounds
const page = coffeeDocument(
  <>
    <h1>CoffeeBar 自动选择个体化分群</h1>
    <p className="report-lead">
      正式复测覆盖 6 个模拟场景，共 460 轮。每轮用 8 万人训练、2
      万人评估。以下汇总先看混合差异场景，再核对其他场景。
    </p>
    <ExperimentInfo run={run} report={report} />
    <div className="report-summary">
      <p>
        <strong>
          自动 AI 对分群最优，在 {stable.length} / {main.length} 个场景达到稳定领先标准。
        </strong>{' '}
        达标场景为{stable.map((d) => d.name).join('、') || '无'}
        。所有数据均为模拟，无法由此推断线上提升。
      </p>
      <p>
        在混合差异场景中，自动 AI 对分群最优赢了 {wins(main[0])} 轮，每轮净差{' '}
        {signed(main[0].paired.mean)} 元。对上一版个体 AI，每轮净差 {signed(vsPrevious[0].paired.mean)}{' '}
        元。每人仅计一组的随机对照与分群最优相比，{main[0].trial.verdict}。
      </p>
      <p>
        授权压力测试只改变授权与自然购买的关系。原有的渠道资格校正和触达保护也会影响胜负。第二部分单独展示自动分群选择与探索净损失的变化。
      </p>
      <p>
        前期另跑了 460
        轮，发现仅按收益下限筛选容易漏掉有价值的分群。加入两折响应一致性检查后更换种子，本文只统计新一批复测。
      </p>
    </div>
    <h2 className="report-title">
      <span>01</span>混合场景与跨场景稳定性
    </h2>
    <Stability sim={sim} report={report} showStudies />
    <h2 className="report-title">
      <span>02</span>与上一版相比，改善来自哪里
    </h2>
    <div className="ev-blocks">
      <section>
        <h2>每轮 2 万人，金额单位为元</h2>
        <p>
          选路贡献取双方关闭探索时的净收益差。两版各自的探索净损失等于关闭探索比保留探索多得的净收益。选路贡献加上探索净损失的降幅，即为总净差。
        </p>
        <Table
          heads={[
            '场景',
            '选路贡献',
            '旧探索净损失',
            '新探索净损失',
            '总净差',
            '新版胜场',
            '总净差判断',
          ]}
        >
          {vsPrevious.map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td>
              <td>{signed(d.gateDelta)}</td>
              <td>{yuan(d.priorLoss)}</td>
              <td>{yuan(d.loss)}</td>
              <td>{signed(d.paired.mean)}</td>
              <td>{wins(d)}</td>
              <td>{d.paired.verdict}</td>
            </tr>
          ))}
        </Table>
        <small>
          净损失已计入直接营销费用和错过的订单。两版的常规决策也会变化。未计入探索对将来训练的潜在价值。
        </small>
      </section>
      <section>
        <h2>直接费用与个体化启用频率</h2>
        <p>前两列金额只计入随机探索分支实际产生的触达和赠品费用。各会员阶段列给出启用个体化的轮数。</p>
        <Table heads={['场景', '旧费用', '新费用', ...Object.keys(sim.auto!.segments)]}>
          {main.map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td>
              <td>{yuan(d.priorCost)}</td>
              <td>{yuan(d.cost)}</td>
              {Object.keys(sim.auto!.segments).map((k) => (
                <td key={k}>
                  {d.run.simulation.auto!.segments[k].enabledRounds} / {d.run.simulation.rounds}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      </section>
      <section>
        <h2>用同样的行为字段做细分，结果如何</h2>
        <p>
          细分策略按菜单浏览、优惠券点击和内容互动的高低把每阶段再分成八组，样本不足时回退到阶段估计。表中自动
          AI 保留探索。
        </p>
        <Table heads={['场景', '对细分策略胜场', '净差（元）', '95% 区间（元）', '判断']}>
          {vsFine.map((d) => (
            <tr key={d.name}>
              <td>{d.name}</td>
              <td>{wins(d)}</td>
              <td>{signed(d.paired.mean)}</td>
              <td>
                {d.paired.test ? signed(d.paired.test.low) + ' 至 ' + signed(d.paired.test.high) : '—'}
              </td>
              <td>{d.paired.verdict}</td>
            </tr>
          ))}
        </Table>
      </section>
    </div>
    <h2 className="report-title">
      <span>03</span>混合场景的互斥随机对照
    </h2>
    <Trial run={run} report={report} />
    <h2 className="report-title">
      <span>04</span>混合场景的分群诊断
    </h2>
    <Diagnosis sim={sim} report={report} />
    <p className="ev-local">
      模拟净收益为 72
      小时支付金额扣除触达和已核销赠品成本，未扣商品及训练成本。评估会员和训练会员互斥。策略只接收决策前特征、历史实际分配和已结算结果，模拟器的响应概率仅用于生成订单和诊断。授权测试与四项主场景的结果分别解读。
    </p>
  </>,
)
writeFileSync('docs/coffeebar-auto.html', '<!doctype html>' + page + '\n')
const rows: unknown[][] = [
  [
    '场景',
    '评估策略',
    '参照策略',
    '胜',
    '平',
    '负',
    '每轮净差（元）',
    '95% 下限',
    '95% 上限',
    '校正 p',
    '回放判断',
    '随机组人均净差（元）',
    '95% 下限',
    '95% 上限',
    '随机对照判断',
  ],
  ...[main, vsPrevious, vsFine, vsStageOff, gateOnly].flatMap((group, i) =>
    group.map(({ run, name, paired: p, trial: t }) => [
      name,
      run.arms[i < 3 ? 0 : 4].name,
      t.b.name,
      p.wins,
      p.ties,
      p.losses,
      p.mean / 100,
      p.test && p.test.low / 100,
      p.test && p.test.high / 100,
      p.test?.adjustedP,
      p.verdict,
      t.delta / 100,
      t.test && t.test.low / 100,
      t.test && t.test.high / 100,
      t.verdict,
    ]),
  ),
  [],
  ['场景', '选择贡献（元/轮）', '旧探索净损失', '新探索净损失', '旧直接费用', '新直接费用'],
  ...main.map((r) => [
    r.name,
    r.gateDelta / 100,
    r.priorLoss / 100,
    r.loss / 100,
    r.priorCost / 100,
    r.cost / 100,
  ]),
]
for (const [study, label] of autoArchive)
  rows.push([], [label], ...evaluationRows(study, analyze(study, 0, 1, 0.95)))
writeFileSync('docs/coffeebar-auto.csv', '\ufeff' + csv(rows) + '\n')
