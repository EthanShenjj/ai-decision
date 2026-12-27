import type { ContinualReport, ContinualCase } from '@/lib/continual-report'
import { Metrics } from './evaluation-report'
import { Overview, Trend, delta, range, wins } from './evaluation-learning'
import { count, Table } from './ui'

const pct = (value: number) => (value * 100).toFixed(2) + '%'
const score = (s: ContinualCase['full']) =>
  s.stable ? '稳定领先' : s.high !== null && s.high < 0 ? '显著落后' : '证据不足'

function CaseDetail({ s }: { s: ContinualCase }) {
  return (
    <div className="ev-blocks ev-learning-detail">
      <section>
        <h2>{s.name} · 逐月净收益差</h2>
        <p>
          每 2 万次决策较滚动分群最优的净收益差，单位为元。
          {s.id === 'fade'
            ? '第 5 月起，行为特征不再影响购买。当月反馈最快在第 6 月改变决策。'
            : '深绿表示领先，红色表示落后。'}
        </p>
        <Trend s={s} />
        <details>
          <summary>逐月结算与训练样本</summary>
          <Table
            heads={[
              '月份',
              '平均训练数',
              '较分群（元）',
              '较冻结 AI（元）',
              '暂停分群次数',
              '旧样本降权次数',
              '恢复次数',
              '定向验证人数',
              '探索率',
              '动作改变率',
            ]}
          >
            {s.trend.map((m) => (
              <tr key={m.period}>
                <td>第 {m.period} 月</td>
                <td>{count(Math.round(m.trained))}</td>
                <td>{delta(m.gain)}</td>
                <td>{delta(m.learning)}</td>
                <td>
                  {m.paused} / {m.total}
                </td>
                <td>{m.discounted}</td>
                <td>{m.restored}</td>
                <td>{m.probes}</td>
                <td>{pct(m.exploration)}</td>
                <td>{pct(m.changes)}</td>
              </tr>
            ))}
          </Table>
          <small>
            训练数为每条路径的平均值。降权次数表示当月有多少次分群训练降低了 60
            天窗口外的样本权重。动作改变率和探索率只统计有多种动作可选的决策，改变率以冻结首月 AI
            为对照。
          </small>
        </details>
      </section>
      <section>
        <h2>持续学习贡献与探索成本</h2>
        <p>
          将初始模型、触达保护和随机数固定，比较按月更新与冻结模型的结算结果。全期与后半期分别计算校正区间。
        </p>
        <Table
          heads={['参照策略', '全期差额（元）', '全期校正区间', '后半期差额（元）', '后半期校正区间']}
        >
          {(
            [
              ['滚动分群最优', s.full, s.end],
              ['冻结首月 AI', s.learning, s.learningEnd],
              ['冻结分群最优', s.fixedStage, s.fixedStageEnd],
              ['同模型关闭动态回退和定向验证', s.shadow, s.shadowEnd],
            ] as const
          ).map(([name, full, end]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{delta(full.mean)}</td>
              <td>{range(full)}</td>
              <td>{delta(end.mean)}</td>
              <td>{range(end)}</td>
            </tr>
          ))}
        </Table>
        <small>
          最后一行保留相同的历史与学习权重，只比较当次决策。冻结首月 AI
          沿用首月验证分流。探索的预期损失为每 2 万次 {delta(s.all.exploreLoss)} 元，结算损失为{' '}
          {delta(s.all.realizedLoss)} 元，均以同一模型关闭探索为基准。损失为负表示本次探索带来更多收益。
        </small>
      </section>
      <section className="ev-monitor-breakdown">
        <h2>哪些分群暂停了个体化</h2>
        <p>
          暂停后使用带触达保护的分群增量策略。推荐不同的会员仍有机会随机验证另一种动作。恢复需要暂停后新结算的正收益证据，并重新通过分群验证。
        </p>
        <Table
          heads={[
            '会员分群',
            '净收益预警',
            '响应预警',
            '暂停 / 总次数',
            '暂停时仍有正机会',
            '重新启用',
            '推荐分歧人数',
            '定向验证人数',
          ]}
        >
          {s.breakdown.map((g) => (
            <tr key={g.name}>
              <td>{g.name}</td>
              <td>{g.net}</td>
              <td>{g.response}</td>
              <td>
                {g.paused} / {g.total}
              </td>
              <td>{g.pausedPositive}</td>
              <td>{g.restored}</td>
              <td>{count(g.disagreements)}</td>
              <td>{count(g.probes)}</td>
            </tr>
          ))}
        </Table>
        <small>
          每条路径每月每个分群计一次。预警只统计新触发，暂停包括延续的月份。模拟器在结算后比较同一模型开启和关闭个体化时的预期净收益，诊断暂停期间仍有多少正机会。模型无法读取这项诊断。
        </small>
      </section>
    </div>
  )
}

export function Continual({
  report,
  selected,
  onSelect,
}: {
  report: ContinualReport
  selected?: number
  onSelect?: (i: number) => void
}) {
  const { cases, config } = report
  const chosen = cases[selected ?? 0]
  const stable = cases.filter((s) => s.stable).length
  const updates = cases.filter((s) => s.learning.stable && s.learningEnd.stable).length
  const fade = cases.find((s) => s.id === 'fade')!
  return (
    <div className="ev-blocks ev-learning ev-continual">
      <section>
        <h2>CoffeeBar · 个体化衰减与动态回退</h2>
        <p>
          纯模拟 · 每场景 {config.paths} 条独立路径，每条先随机分配 {count(config.warm)} 人，再连续{' '}
          {config.periods} 个月各评估 {count(config.batch)} 人。两种策略只用各自已完成 72
          小时结算的历史，每月更新一次。
        </p>
        <Metrics
          values={[
            ['稳定超过滚动分群', stable + ' / ' + cases.length + ' 个场景', '全期与后半期均通过'],
            ['稳定超过冻结 AI', updates + ' / ' + cases.length + ' 个场景', '衡量按月更新的额外收益'],
            [chosen.name + ' · 全期', delta(chosen.full.mean), '元 / 2 万次决策，较滚动分群'],
            [
              chosen.name + ' · 探索率',
              pct(chosen.all.exploration),
              '含 ' + count(chosen.all.probes) + ' 次定向验证',
            ],
          ]}
        />
        <p className="ev-assumption">
          <b>第 5 月起行为差异消失。</b> 后四个月中，{fade.pathsPaused} 条路径出现暂停。AI 相对滚动分群每
          2 万次决策的净收益差为 {delta(fade.end.mean)} 元（{score(fade.end)}），相对冻结首月 AI 为{' '}
          {delta(fade.learningEnd.mean)} 元（{score(fade.learningEnd)}）。
        </p>
      </section>
      <Overview report={report} selected={selected} onSelect={onSelect} />
      <section className="ev-continual-learning">
        <h2>每月更新比冻结首月 AI 多赚多少</h2>
        <p>
          冻结首月模型在后续月份继续使用原有选路和探索规则。差额单位为元，统一折算为每 2
          万次决策。暂停次数包括连续暂停的月份。
        </p>
        <Table
          heads={[
            '场景',
            '全期差额',
            '胜 / 平 / 负',
            '后半期差额',
            '后半期校正区间',
            '暂停次数',
            '探索率',
            '长期判断',
          ]}
        >
          {cases.map((s, i) => (
            <tr key={s.id} className={i === selected ? 'ev-focus' : ''}>
              <td>{s.name}</td>
              <td>{delta(s.learning.mean)}</td>
              <td>{wins(s.learning)}</td>
              <td>{delta(s.learningEnd.mean)}</td>
              <td>{range(s.learningEnd)}</td>
              <td>
                {s.all.paused} / {s.all.total}
              </td>
              <td>{pct(s.all.exploration)}</td>
              <td>
                {s.learning.stable && s.learningEnd.stable
                  ? '稳定领先'
                  : s.learningEnd.high != null && s.learningEnd.high < 0
                    ? '后半期落后'
                    : s.learning.high != null && s.learning.high < 0
                      ? '全期落后'
                      : '未证实领先'}
              </td>
            </tr>
          ))}
        </Table>
        <small>
          滚动分群按阶段的历史平均净收益选择有资格的最佳动作，包含不触达。AI
          内部回退使用带保护的分群增量估计，和外部参照策略计算方式不同。两个版本使用不同随机种子，不能把版本间的数字差异直接归因于功能改动。
        </small>
      </section>
      {selected !== undefined ? (
        <CaseDetail s={chosen} />
      ) : (
        cases.map((s) => (
          <details open key={s.id} id={'case-' + s.id}>
            <summary>
              {s.name} · 后半期{score(s.end)}
            </summary>
            <CaseDetail s={s} />
          </details>
        ))
      )}
      <small>
        模拟会员每月更新，未建模同一个人的留存与多次触达。预警阈值用于决策保护。模拟效果不能代表实际经营收益。
      </small>
    </div>
  )
}
