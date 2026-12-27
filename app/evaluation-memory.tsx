import type { MemoryReport, MemoryCase } from '@/lib/memory-report'
import { Metrics } from './evaluation-report'
import { Chart, title } from './evaluation-rapid'
import { delta, range, wins } from './evaluation-learning'
import { count, Table } from './ui'

const ratio = (n: number, total: number) => (total ? n + ' / ' + total : '无样本')
const rate = (n: number | null) => (n === null ? '—' : (100 * n).toFixed(2) + '%')
const amount = (v: number) => (v / 100).toFixed(2)
const wait = (v: number | null) => (v == null ? '—' : v.toFixed(1) + ' 天')
const pair = (x: number, y: number) => amount(x) + ' → ' + amount(y)
function Detail({ s }: { s: MemoryCase }) {
  const a = s.all
  return (
    <div className="ev-blocks ev-learning-detail">
      <section>
        <h2>{s.name} · 每月净收益差</h2>
        <p>
          {s.id === 'return'
            ? '第 5 月起个体差异消失，第 9 月起恢复。中途保留全部反馈和模型状态。'
            : s.id === 'fade'
              ? '第 5 月起个体差异消失，持续至实验结束。'
              : '全年保持同一类行为响应。'}
          每月按 2 万次决策折算，单位为元。
        </p>
        <div className="ev-rapid-key">
          <span>较滚动分群最优</span>
          <span>较冻结首月 AI</span>
          {(s.id === 'fade' || s.id === 'return') && <span>差异消失期</span>}
        </div>
        <Chart s={s} />
        <details>
          <summary>逐月查看模型选择和暂停复查</summary>
          <Table
            heads={[
              '月份',
              '较分群（元）',
              '较冻结 AI（元）',
              '选历史',
              '选新模型',
              '新旧推荐分歧',
              '暂停',
              '重启',
              '暂停探索率',
              '总探索率',
            ]}
          >
            {s.months.map((m) => (
              <tr key={m.month}>
                <td>{m.month} 月</td>
                <td>{delta(m.gain)}</td>
                <td>{delta(m.learning)}</td>
                <td>{m.historyPeriods}</td>
                <td>{m.currentPeriods}</td>
                <td>{count(m.contests)}</td>
                <td>{m.paused}</td>
                <td>{m.restored}</td>
                <td>{rate(m.reviewRate)}</td>
                <td>{rate(m.exploration)}</td>
              </tr>
            ))}
          </Table>
        </details>
        <p>
          有历史模型可选且未暂停的 {a.contestPeriods} 个分群期里，{a.supported} 个有足够的随机对照样本，
          {a.currentPeriods} 个选择新模型，{a.historyPeriods}{' '}
          个使用历史模型。证据不足时优先保留历史模型。
        </p>
        <small>
          每条路径的每个分群每半月计一期。新旧推荐不同的 {count(a.contests)} 次决策中，执行历史推荐{' '}
          {count(a.historyDraws)} 次，新推荐 {count(a.currentDraws)}{' '}
          次，其余为其他可选动作。暂停探索率仅以暂停期可选决策为分母。
        </small>
      </section>
      <section>
        <h2>按路径配对的收益区间</h2>
        <Table heads={['参照', '窗口', '净收益差（元）', '胜 / 平 / 负', '校正区间（元）', '判断']}>
          {(
            [
              ['滚动分群最优', '全年', s.stage.full],
              ['滚动分群最优', '最后四个月', s.stage.last],
              ['冻结首月 AI', '全年', s.frozen.full],
              ['冻结首月 AI', '最后四个月', s.frozen.last],
            ] as const
          ).map(([name, window, v]) => (
            <tr key={name + window}>
              <td>{name}</td>
              <td>{window}</td>
              <td>{delta(v.mean)}</td>
              <td>{wins(v)}</td>
              <td>{range(v)}</td>
              <td>{v.stable ? '通过' : v.high != null && v.high < 0 ? '显著落后' : '未证实领先'}</td>
            </tr>
          ))}
        </Table>
        <small>
          全年总探索率 {rate(a.exploration)}。相对同一模型关闭探索，每 2 万次决策的探索预期损失为{' '}
          {amount(a.cost)} 元，已包含暂停复查。实际净收益已计入所有探索，不再扣减。
        </small>
      </section>
    </div>
  )
}

function Recovery({ report }: { report: MemoryReport }) {
  const { events: e } = report
  const { current: c, previous: p } = e
  return (
    <>
      <section className="ev-memory-recovery">
        <h2>差异回来后，原来暂停的分群恢复了吗</h2>
        <p>
          第 5 月初个体化已启用且两种推荐不同，之后因衰减暂停，到第 9
          月初仍在暂停的分群，进入恢复观察。新版有 {c.eligible} 个实例，来自 {c.eligiblePaths}{' '}
          条路径。下表保留没有恢复的实例。
        </p>
        <Table
          heads={['版本', '30 天内恢复', '最终恢复', '持续 30 天', '持续且有正机会', '差异未恢复时重启']}
        >
          {(
            [
              ['上版', p],
              ['新版', c],
            ] as const
          ).map(([name, v]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{ratio(v.timed[1].restored, v.eligible)}</td>
              <td>{ratio(v.restored, v.eligible)}</td>
              <td>{ratio(v.held, v.eligible)}</td>
              <td>{ratio(v.profitable, v.eligible)}</td>
              <td>{ratio(v.falseReturn, v.eligible)}</td>
            </tr>
          ))}
        </Table>
        <p>
          两版共同符合条件的 {e.common} 个实例中，30 天内恢复数为上版 {p.commonBy30} 个、新版{' '}
          {c.commonBy30} 个。首次恢复平均等待从 {wait(p.meanWait)} 变为 {wait(c.meanWait)}，未恢复按 105
          天计。新版有 {c.memory} 个实例通过历史模型的低成本复查试恢复。
        </p>
        <small>
          恢复要求重新启用且实际有推荐分歧。持续 30
          天要求连续两期都满足条件，正机会指这两期个体化推荐的模拟期望净收益合计超过内部保护分群。各实例可能相关，次数只作描述。第
          5–8 月上版有 {p.early} 个实例提前重启，新版有 {c.early} 个。
        </small>
        <details>
          <summary>展开查看暂停、恢复和误重启时间</summary>
          <Table heads={['变化后', '上版暂停', '新版暂停', '上版恢复', '新版恢复', '新版误重启']}>
            {c.timed.map((v, i) => (
              <tr key={v.day}>
                <td>{v.day} 天</td>
                <td>{ratio(p.timed[i].stopped, e.matched)}</td>
                <td>{ratio(v.stopped, e.matched)}</td>
                <td>{ratio(p.timed[i].restored, p.eligible)}</td>
                <td>{ratio(v.restored, c.eligible)}</td>
                <td>{ratio(v.falseReturn, c.eligible)}</td>
              </tr>
            ))}
          </Table>
          <small>
            暂停仅统计在第 5 月初两版都已启用且发生推荐分歧的实例。恢复与误重启用第 9
            月后差异回归和持续消失的同种子对照。若扩大到第 9 月初所有暂停实例，新版恢复{' '}
            {ratio(c.broadRestored, c.broadEligible)}，上版恢复 {ratio(p.broadRestored, p.broadEligible)}
            。
          </small>
        </details>
      </section>
      <section className="ev-memory-cost">
        <h2>复查花费和实际净收益</h2>
        <p>
          用相同新种子重跑上版「快速衰减识别与恢复」。表中箭头从上版指向新版，金额按每 2
          万次决策折算为元。第 5–8 月两个变化场景的路径完全相同，只比较一次。
        </p>
        <Table
          heads={[
            '窗口',
            '暂停探索率',
            '暂停复查预期损失',
            '全部探索预期损失',
            '新版净收益差',
            '胜 / 平 / 负',
            '校正区间',
          ]}
        >
          {report.prior.map(({ label, effect: v, current: a, previous: b }) => (
            <tr key={label}>
              <td>{label}</td>
              <td>
                {rate(b.reviewRate)} → {rate(a.reviewRate)}
              </td>
              <td>{pair(b.reviewCost, a.reviewCost)}</td>
              <td>{pair(b.cost, a.cost)}</td>
              <td>{delta(v.mean)}</td>
              <td>{wins(v)}</td>
              <td>{range(v)}</td>
            </tr>
          ))}
        </Table>
        <small>
          上版与新版各自只学习自己的反馈。差异消失期为第 5–8 月，持续消失期和恢复期均为第 9–12
          月。版本间净收益的五次比较单独校正。复查成本按模拟真值诊断，受暂停时长、暂停对象和分配比例共同影响。预期损失为负表示探索比当时的常规动作带来更高的期望收益。
        </small>
      </section>
    </>
  )
}

export function Memory({
  report,
  selected,
  onSelect,
}: {
  report: MemoryReport
  selected?: number
  onSelect?: (n: number) => void
}) {
  const { config, cases, events } = report
  const back = cases.find((s) => s.id === 'return')!
  const e = events.current
  return (
    <div className="ev-blocks ev-learning ev-memory">
      <section>
        <h2>CoffeeBar · 策略记忆与自动择优</h2>
        <p>
          全新合成样本 · 8 个场景，每个场景 {config.paths} 条独立路径。每条先随机分配{' '}
          {count(config.warm)} 人，再连续评估 12 个月，每月 {count(config.batch * 2)}{' '}
          次决策。每半月根据已结算反馈复查，每季度完整拟合。
        </p>
        <Metrics
          values={[
            [
              '稳定超过分群最优',
              ratio(cases.filter((s) => s.stage.stable).length, cases.length),
              '滚动分群每月更新',
            ],
            [
              '稳定超过冻结 AI',
              ratio(cases.filter((s) => s.frozen.stable).length, cases.length),
              '冻结首月初始模型和探索规则',
            ],
            [
              '同时稳定超过两者',
              ratio(cases.filter((s) => s.both).length, cases.length),
              '全年与最后四个月均通过',
            ],
            [
              '差异重现后自动恢复',
              ratio(e.restored, e.eligible),
              '持续至少 30 天的有 ' + e.held + ' 个',
            ],
          ]}
        />
        <p className="ev-assumption">
          <b>第 9–12 月个体差异重新出现。</b> 每 2 万次决策，AI 相对滚动分群最优的净收益差为{' '}
          {delta(back.stage.last.mean)} 元，相对冻结首月 AI 为 {delta(back.frozen.last.mean)}{' '}
          元。同期仍有 {back.phases[2].pausedPositive} 个暂停分群期存在正向机会。
        </p>
      </section>
      <section className="ev-learning-overview">
        <h2>哪些场景能稳定领先</h2>
        <p>
          每 2
          万次决策的平均净收益差，单位为元。实付金额扣除触达和核销补贴，包含探索的实际结果。选择场景查看月度走势。
        </p>
        <Table
          heads={[
            '场景',
            '较分群全年',
            '较分群最后四个月',
            '较冻结 AI 全年',
            '较冻结 AI 最后四个月',
            '长期判断',
          ]}
        >
          {cases.map((s, i) => (
            <tr key={s.id} className={selected === i ? 'ev-focus' : ''}>
              <td>
                {onSelect ? (
                  <button type="button" aria-pressed={i === selected} onClick={() => onSelect(i)}>
                    {s.name}
                  </button>
                ) : (
                  <a href={'#case-' + s.id}>{s.name}</a>
                )}
              </td>
              <td>{delta(s.stage.full.mean)}</td>
              <td>{delta(s.stage.last.mean)}</td>
              <td>{delta(s.frozen.full.mean)}</td>
              <td>{delta(s.frozen.last.mean)}</td>
              <td>{title(s)}</td>
            </tr>
          ))}
        </Table>
        <small>
          同一路径内配对。每个参照的全年和最后四个月都要至少 7 胜，并且 95%
          校正区间下限高于零。八个场景、两种参照、两个窗口共校正 {report.comparisons}{' '}
          次。分群基准按历史实际平均净收益选合法动作，包含不触达。
        </small>
      </section>
      <section className="ev-memory-selection">
        <h2>历史策略和新模型，谁获得了足够的验证</h2>
        <p>
          推荐不一致时共用一次随机分配。新模型在反馈不足时继续接受验证，净收益差的保守下限高于零才切换。每次完整拟合还会复核上一轮结果，符合条件的新模型可以替换历史版本。
        </p>
        <Table
          heads={[
            '场景',
            '推荐分歧次数',
            '可比较分群期',
            '样本充分',
            '沿用历史',
            '选用新模型',
            '更新历史版本',
          ]}
        >
          {cases.map(({ id, name, all: a, promotions }) => (
            <tr key={id}>
              <td>{name}</td>
              <td>{count(a.contests)}</td>
              <td>{a.contestPeriods}</td>
              <td>{a.supported}</td>
              <td>{a.historyPeriods}</td>
              <td>{a.currentPeriods}</td>
              <td>{promotions}</td>
            </tr>
          ))}
        </Table>
        <small>
          每条路径的每个分群每半月计一期。可比较要求保留了历史版本且未暂停。沿用历史包含证据不足的情况。最后一期之后没有继续重训，所以只统计实验内发生的版本替换。
        </small>
      </section>
      {selected !== undefined && <Detail s={cases[selected]} />}
      <Recovery report={report} />
      {selected === undefined &&
        cases.map((s) => (
          <details open key={s.id} id={'case-' + s.id}>
            <summary>
              {s.name} · {title(s)}
            </summary>
            <Detail s={s} />
          </details>
        ))}
      <small>
        每期使用新合成会员。模型选路时无法看到模拟真值、场景变化时间或未选择动作的结果。路径间的胜负不能直接外推到真实业务。
      </small>
    </div>
  )
}
