import type { Simulation } from '@/lib/evaluation'
import { pairedReplay, type Analysis } from '@/lib/evaluation-report'
import { count, Table } from './ui'
import { Metrics } from './evaluation-report'
import { IndividualDiagnosis, IndividualComparisons } from './evaluation-individual'
import { AutoComparisons, AutoDiagnosis } from './evaluation-auto'

const yuan = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const signed = (cents: number) => (cents > 0 ? '+' : '') + yuan(cents)
const rate = (n: number, d: number) => (d ? ((n * 100) / d).toFixed(2) + '%' : '—')

export function Stability({
  sim,
  report,
  showStudies,
}: {
  sim: Simulation
  report: Analysis
  showStudies?: boolean
}) {
  const { primary, reference, confidence } = report
  const { replay, rounds } = sim
  const chosen = replay[primary],
    ref = replay[reference]
  const compare = (i: number) => pairedReplay(sim, i, reference, confidence)
  const { wins, ties, losses, test, mean, verdict, deltas } = compare(primary)
  const interval = (t: typeof test) => (t ? signed(t.low) + ' 至 ' + signed(t.high) : '无法估计')
  const regular = sim.segments['高频熟客']
  const units = count(chosen.n / rounds)
  const level = Math.round(confidence * 100) + '%'
  return (
    <div className="ev-blocks">
      <Metrics
        values={[
          ['同人回放 · 每轮平均净差', signed(mean) + ' 元', '每轮 ' + units + ' 人'],
          ['胜 / 平 / 负', [wins, ties, losses].join(' / '), '共 ' + rounds + ' 轮，平局计入分母'],
          sim.individual || sim.auto
            ? [
                '与参照动作不同',
                rate(chosen.n - sim.sameAction[primary][reference], chosen.n),
                '按全部会员计算，含随机探索',
              ]
            : [
                '高频熟客触达率',
                rate(regular[primary].contacts!, regular[primary].n),
                '参照组 ' + rate(regular[reference].contacts!, regular[reference].n),
              ],
          ['稳定性判断', verdict, level + ' 区间（元） ' + interval(test)],
        ]}
      />
      <section>
        {(sim.individual || sim.auto) && (
          <p className="ev-assumption">
            {sim.scenario === 'mixed'
              ? '模拟设定中，首单新客和临近升级的行为影响明显，高频熟客和沉默会员的影响较弱，加购未付没有影响。'
              : sim.scenario === 'heterogeneous'
                ? '本场景假设同一阶段内，三项行为特征会明显影响不同渠道的效果。'
                : sim.scenario === 'weak'
                  ? '本场景将三项行为特征对购买概率的影响缩至主试验的三分之一。'
                  : '本场景中，三项行为特征不影响购买概率。'}
            分群最优按阶段选择，细分策略还使用与个体 AI 相同的行为特征。结果仅适用于当前模拟设定。
          </p>
        )}
        <h2>
          {chosen.name}与{ref.name}逐轮比较
        </h2>
        <p>
          每轮独立训练，所有策略在同一批模拟会员上回放。按轮次从左到右排列，颜色表示相对参照策略的净收益高低。
        </p>
        <div aria-hidden="true" className="ev-win-chart">
          {deltas.map((d, i) => (
            <span
              className={d > 0 ? 'win' : d < 0 ? 'loss' : 'tie'}
              key={i}
              title={'第 ' + (i + 1) + ' 轮，净差 ' + signed(d) + ' 元'}
            />
          ))}
        </div>
        <div className="ev-win-key">
          <span>
            <i className="win" />胜 {wins}
          </span>
          <span>
            <i className="tie" />平 {ties}
          </span>
          <span>
            <i className="loss" />负 {losses}
          </span>
        </div>
        <Table heads={['回放策略', '胜 / 平 / 负', '每轮净差（元）', level + ' 区间（元）', '判断']}>
          {replay.map((arm, i) => {
            if (i === reference) return null
            const s = compare(i)
            return (
              <tr key={arm.id} className={i === primary ? 'ev-focus' : ''}>
                <td>{arm.name}</td>
                <td>
                  {s.wins} / {s.ties} / {s.losses}
                </td>
                <td>{signed(s.mean)}</td>
                <td>{interval(s.test)}</td>
                <td>{s.verdict}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          统一与{ref.name}
          比较。胜场超过半数且配对净差区间下限大于零，判为稳定领先。以独立轮次为样本做双侧配对 t
          检验，校正 {report.pairs}{' '}
          对比较。少于两轮或各轮净差完全相同时不做显著性判断。随机对照页每人只计入一组，结果可能受组间会员构成影响。
        </small>
      </section>
      {showStudies &&
        (sim.auto ? (
          <AutoComparisons report={report} />
        ) : (
          <IndividualComparisons confidence={confidence} />
        ))}
      {sim.auto && <AutoDiagnosis study={sim.auto} />}
      {sim.individual && <IndividualDiagnosis study={sim.individual} />}
      <section>
        <h2>高频熟客与探索成本</h2>
        <p>
          共 {count(regular[0].n)}{' '}
          名高频熟客。探索率按有选择的会员计算。探索净损失是关闭探索后能多获得的净收益，含错过的订单和营销成本变化。
        </p>
        <Table
          heads={[
            '策略',
            '熟客触达人数',
            '熟客触达率',
            '探索率',
            '每轮探索费用（元）',
            '每轮探索净损失（元）',
          ]}
        >
          {replay.map((arm, i) => {
            const counterpart =
              arm.id === 'auto'
                ? 'autoOff'
                : arm.id === 'individual'
                  ? 'individualOff'
                  : arm.id === 'adaptive'
                    ? 'protected'
                    : arm.id === 'explore10'
                      ? 'uplift'
                      : null
            const frozen = replay.find((x) => x.id === counterpart)
            return (
              <tr key={arm.id} className={i === primary ? 'ev-focus' : ''}>
                <td>{arm.name}</td>
                <td>{count(regular[i].contacts!)}</td>
                <td>{rate(regular[i].contacts!, regular[i].n)}</td>
                <td>{arm.explorations == null ? '—' : rate(arm.explorations, arm.eligible)}</td>
                <td>{arm.explorationCost == null ? '—' : yuan(arm.explorationCost / rounds)}</td>
                <td>{frozen ? yuan((frozen.sum - arm.sum) / rounds) : '—'}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          探索费用只统计随机探索分配产生的触达和赠品成本，已包含在净收益内。未选入对应的关闭探索策略时不计算净损失。观察期为
          72 小时，不计探索对未来学习的价值。
        </small>
      </section>
      <details>
        <summary>逐轮净收益（元）</summary>
        <Table heads={['轮次', chosen.name, ref.name, '净差']}>
          {sim.roundNet?.map((row, i) => (
            <tr key={i}>
              <td>第 {i + 1} 轮</td>
              <td>{yuan(row[primary])}</td>
              <td>{yuan(row[reference])}</td>
              <td>{signed(deltas[i])}</td>
            </tr>
          ))}
        </Table>
      </details>
    </div>
  )
}
