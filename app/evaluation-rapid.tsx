import type { RapidReport, RapidCase } from '@/lib/rapid-report'
import { Metrics } from './evaluation-report'
import { delta, range, wins } from './evaluation-learning'
import { Table, count, ScrollArea } from './ui'

const percent = (n: number) => (n * 100).toFixed(2) + '%'
const ratio = (n: number, total: number) => (total ? n + ' / ' + total : '无样本')
export const title = (s: Pick<RapidCase, 'stage' | 'frozen' | 'both'>) =>
  s.both
    ? '同时领先两者'
    : s.stage.stable
      ? '仅领先分群'
      : s.frozen.stable
        ? '仅领先冻结 AI'
        : '未证实领先'
export function Chart({
  s,
}: {
  s: { id: string; months: { gain: number; learning: number; month: number }[] }
}) {
  const max = Math.max(1, ...s.months.flatMap((m) => [Math.abs(m.gain), Math.abs(m.learning)]))
  return (
    <ScrollArea className="ev-rapid-chart" label="AI 较两种参照的月度净收益差">
      {s.months.map((m) => (
        <div
          key={m.month}
          className={
            m.month >= 5 &&
            (s.id === 'shock' ||
              s.id === 'fade' ||
              (['return', 'rebound'].includes(s.id) && m.month <= 8))
              ? 'quiet'
              : ''
          }
        >
          <div className="ev-rapid-axis">
            {[m.gain, m.learning].map((v, i) => (
              <i
                key={i}
                title={(i ? '较冻结 AI ' : '较滚动分群 ') + delta(v) + ' 元'}
                style={{ height: (Math.abs(v) / max) * 49 + '%', [v >= 0 ? 'bottom' : 'top']: '50%' }}
              />
            ))}
          </div>
          <span>{m.month} 月</span>
          <b>{delta(m.gain)}</b>
          <b>{delta(m.learning)}</b>
        </div>
      ))}
    </ScrollArea>
  )
}

function Detail({ s }: { s: RapidCase }) {
  return (
    <div className="ev-blocks ev-learning-detail">
      <section>
        <h2>{s.name} · 每月能多赚多少</h2>
        <p>
          {s.id === 'return'
            ? '第 5 月起行为差异消失，第 9 月起恢复，历史数据和模型状态全部保留。'
            : s.id === 'fade'
              ? '第 5 月起行为差异消失并持续到结束。'
              : '全年保持同一类行为响应。'}
          差额折算为每 2 万次决策的元数。
        </p>
        <div className="ev-rapid-key">
          <span>较滚动分群最优</span>
          <span>较冻结首月 AI</span>
          {(s.id === 'fade' || s.id === 'return') && <span>行为差异消失期</span>}
        </div>
        <Chart s={s} />
        <details>
          <summary>逐月查看探索、暂停和恢复</summary>
          <Table
            heads={[
              '月份',
              '较分群（元）',
              '较冻结 AI（元）',
              '探索率',
              '定向验证',
              '动作改变率',
              '暂停次数',
              '恢复次数',
              '暂停时仍有正机会',
            ]}
          >
            {s.months.map((m) => (
              <tr key={m.month}>
                <td>第 {m.month} 月</td>
                <td>{delta(m.gain)}</td>
                <td>{delta(m.learning)}</td>
                <td>{percent(m.exploration)}</td>
                <td>{count(m.probes)}</td>
                <td>{percent(m.changed)}</td>
                <td>{m.paused}</td>
                <td>{m.restored}</td>
                <td>{m.pausedPositive}</td>
              </tr>
            ))}
          </Table>
          <small>
            每半月、每条路径、每个分群各计一次。持续暂停跨期累计。恢复要求重新启用且实际出现推荐分歧。动作改变率以冻结首月
            AI 为参照。
          </small>
        </details>
      </section>
      <section>
        <h2>胜负和统计区间</h2>
        <p>差额为正表示当前 AI 领先。区间跨过零，说明还没有足够证据确认优势。</p>
        <Table
          heads={[
            '参照策略',
            '时间范围',
            '每 2 万次差额（元）',
            '胜 / 平 / 负',
            '校正区间（元）',
            '窗口判断',
          ]}
        >
          {(
            [
              ['滚动分群最优', '全年', s.stage.full],
              ['滚动分群最优', '后四月', s.stage.last],
              ['冻结首月 AI', '全年', s.frozen.full],
              ['冻结首月 AI', '后四月', s.frozen.last],
              ['上版持续学习', '第 1–8 月', s.prior],
              ['上版持续学习', '第 5–8 月', s.priorShock],
            ] as const
          ).map(([name, period, r]) => (
            <tr key={name + period}>
              <td>{name}</td>
              <td>{period}</td>
              <td>{delta(r.mean)}</td>
              <td>{wins(r)}</td>
              <td>{range(r)}</td>
              <td>{r.stable ? '通过' : r.high != null && r.high < 0 ? '显著落后' : '证据不足'}</td>
            </tr>
          ))}
        </Table>
        <small>
          前 8
          月与上版使用相同模拟会员、结算随机数和分群参照。两个消失场景在这一段完全一致，只计一次，旧版比较单独校正
          14 次。全年探索率为 {percent(s.all.exploration)}，相对同一模型不探索的预计损失为每 2 万次{' '}
          {delta(s.all.cost)} 元，已计入实际决策的结算结果。
        </small>
      </section>
    </div>
  )
}

export function Rapid({
  report,
  selected,
  onSelect,
}: {
  report: RapidReport
  selected?: number
  onSelect?: (n: number) => void
}) {
  const { events: e, cases, config } = report
  const stable = cases.filter((s) => s.stage.stable).length
  const learning = cases.filter((s) => s.frozen.stable).length
  const both = cases.filter((s) => s.both).length
  const total = cases.length
  const comeback = cases.find((s) => s.id === 'return')!
  const [, shock, recovery] = comeback.phases
  return (
    <div className="ev-blocks ev-learning ev-rapid">
      <section>
        <h2>CoffeeBar · 12 个月持续学习与自动恢复</h2>
        <p>
          纯模拟 · 每场景 {config.paths} 条独立路径，每条先随机分配 {count(config.warm)} 人，每月新增{' '}
          {count(config.batch * 2)} 次决策。AI 每半月校准一次，每季度完整重训。滚动分群每月更新，冻结 AI
          始终使用首月初始模型。
        </p>
        <Metrics
          values={[
            ['稳定超过分群最优', stable + ' / ' + total, '个场景，全年与后四月均通过'],
            ['稳定超过冻结 AI', learning + ' / ' + total, '个场景，衡量持续更新价值'],
            ['稳定超过两种参照', both + ' / ' + total, '个场景，两项均通过'],
            [
              '自动恢复',
              ratio(e.restored, e.eligible),
              '次符合条件的暂停中，持续一个月 ' + e.held + ' 次',
            ],
          ]}
        />
        <p className="ev-assumption">
          <b>第 9 月起，分群内的行为差异重新出现。</b> 最后四个月，AI 每 2
          万次决策相对滚动分群的净收益差为 {delta(comeback.stage.last.mean)} 元，相对冻结首月 AI 为{' '}
          {delta(comeback.frozen.last.mean)} 元。恢复动作本身不能证明持续学习有额外收益。
        </p>
      </section>
      <section className="ev-learning-overview">
        <h2>哪些场景可以稳定领先</h2>
        <p>
          每 2
          万次决策的净收益差，单位为元。实付金额扣除触达和已核销补贴。点击场景名称查看逐月表现和统计区间。
        </p>
        <Table
          heads={[
            '场景',
            '较分群全年',
            '较分群后四月',
            '较冻结 AI 全年',
            '较冻结 AI 后四月',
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
          每个参照均要求全年和最后四个月各自至少 7 条路径获胜，且 95% 校正区间下限大于零。按路径配对，8
          个场景 × 2 种参照 × 2 个窗口共校正 {report.comparisons}{' '}
          次。分群最优根据已结算的历史均值选择合法动作，包括不触达。
        </small>
      </section>
      <section className="ev-recovery">
        <h2>差异消失后多久暂停，回来后多久恢复</h2>
        <p>
          按同一条路径的同一分群配对。第 5 月初，新旧版本都有 {e.matched}{' '}
          个共同启用且有推荐分歧的分群实例。第 9 月初，新版有 {e.eligible} 个符合恢复条件的实例，来自{' '}
          {e.eligiblePaths} 条路径。下表为各时点的累计次数。
          {e.previousWait != null && e.currentWait != null && (
            <>
              按 90 天封顶，首次暂停平均等待时间从 {count(e.previousWait)} 天变为 {count(e.currentWait)}{' '}
              天。
            </>
          )}
        </p>
        <Table heads={['距变化发生', '旧版暂停', '新版暂停', '差异恢复后重启', '差异未恢复时重启']}>
          {e.timed.map((x) => (
            <tr key={x.day}>
              <td>{x.day} 天内</td>
              <td>{x.previous == null ? '超出观察期' : ratio(x.previous, e.matched)}</td>
              <td>{x.previous == null ? '—' : ratio(x.matched, e.matched)}</td>
              <td>{ratio(x.restored, e.eligible)}</td>
              <td>{ratio(x.falseReturn, e.eligible)}</td>
            </tr>
          ))}
        </Table>
        <small>
          暂停看第 5 月初的共同启用分群。恢复看新版从第 5 月初启用、随后触发暂停且第 9
          月初仍在暂停的分群。恢复后有 {e.held} 次连续两期（共 30 天）保持个体化且推荐有分歧，其中{' '}
          {e.profitable}{' '}
          次个体化推荐的模拟期望净收益高于内部保护分群。持续消失场景提供同一批分群的对照。未触发的实例保留在分母内。
        </small>
        <p>
          第 5 月初新版有分歧的 {e.atRisk} 个实例中，{e.early} 个在差异消失期间曾提前重启。第 9
          月以后，严格观察组中 {e.direct} 个凭净收益验证恢复，{e.restored - e.direct}{' '}
          个在响应回升且净收益估计为正时试恢复。
        </p>
        <small>
          扩大到第 9 月初所有 {e.broadEligible} 个暂停实例，{e.broadRestored} 个重启，{e.broadHeld}{' '}
          个持续 30 天，其中 {e.broadPositive} 个期望收益为正。差异持续消失时，相同实例中有{' '}
          {e.broadFalse} 个重启。一个实例指某条路径中的一个分群，实例间可能相关。
        </small>
      </section>
      <section>
        <h2>更快更新带来多少收益</h2>
        <p>
          第 5–8 月差异消失时，新版每 2 万次较上版持续学习的净收益差为 {delta(comeback.priorShock.mean)}{' '}
          元，校正区间为 {range(comeback.priorShock)} 元。同期探索预期损失由{' '}
          {count(comeback.previousShockCost / 100)} 元变为 {count(shock.cost / 100)}{' '}
          元。实际净收益已包含探索的影响。
        </p>
        <p>
          第 9–12 月差异重现后，累计 {recovery.paused} 次分群暂停中，有 {recovery.pausedPositive}{' '}
          次仍存在正向机会，折合每 2 万次决策 {count(recovery.offLoss / 100)}{' '}
          元的潜在差额。同期探索预期损失为 {count(recovery.cost / 100)} 元。
        </p>
        <small>
          每个分群每半月计一次。用模拟真值分别对照内部保护分群和关闭探索的当前模型估计机会与探索成本，两项不能相加。历史版本比较同时改变了学习权重、更新频率和探索规则，无法单独归因。
        </small>
      </section>
      {selected !== undefined ? (
        <Detail s={cases[selected]} />
      ) : (
        cases.map((s) => (
          <details key={s.id} open id={'case-' + s.id}>
            <summary>
              {s.name} · {title(s)}
            </summary>
            <Detail s={s} />
          </details>
        ))
      )}
      <small>
        每个月使用新合成会员。两种策略只学习各自已完成 72
        小时结算的实际分配，模拟真值只用于事后诊断。复用种子便于与历史版本配对，不能替代独立留出验证或真实业务实验。
      </small>
    </div>
  )
}
