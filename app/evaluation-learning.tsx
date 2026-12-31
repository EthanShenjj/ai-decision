import type { LearningReport, LearningCase } from '@/lib/learning-report'
import { Metrics } from './evaluation-report'
import { count, Table, ScrollArea } from './ui'

type Score = LearningCase['full']
type Evidence = LearningCase['opportunity']
export const delta = (cents: number) =>
  (cents > 0 ? '+' : '') +
  (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rate = (n: number, d = 1) => (d ? ((n * 100) / d).toFixed(1) + '%' : '—')
export const range = (v: Score) =>
  v.low === null || v.high === null ? '无法估计' : delta(v.low) + ' 至 ' + delta(v.high)
export const wins = (v: Score) => [v.wins, v.ties, v.losses].join(' / ')
const missed = (v: Evidence) =>
  v.positive
    ? rate(v.original.missed, v.positive) + ' → ' + rate(v.review.missed, v.positive)
    : '无正机会'
const verdict = (v: Score) =>
  v.stable ? '稳定领先' : v.high !== null && v.high < 0 ? '显著落后' : '证据不足'

export function Trend({ s }: { s: LearningCase }) {
  const max = Math.max(1, ...s.byMonth.map((m) => Math.abs(m.gain)))
  return (
    <ScrollArea className="ev-months" label="逐月净收益差，单位为元">
      {s.byMonth.map((m) => (
        <div
          key={m.period}
          title={
            '第 ' +
            m.period +
            ' 月，较分群 ' +
            delta(m.gain) +
            ' 元，较冻结 AI ' +
            delta(m.learning) +
            ' 元'
          }
        >
          <strong>{delta(m.gain)}</strong>
          <div className="ev-column">
            <i
              className={m.gain >= 0 ? 'positive' : 'negative'}
              style={{ height: (Math.abs(m.gain) / max) * 50 + '%' }}
            />
          </div>
          <span>第 {m.period} 月</span>
        </div>
      ))}
    </ScrollArea>
  )
}

function Detail({ s }: { s: LearningCase }) {
  const d = s.opportunity
  return (
    <div className="ev-blocks ev-learning-detail">
      <section>
        <h2>{s.name} · 每月重训带来了多少收益</h2>
        <p>
          柱高表示每月 AI 相对滚动分群最优的净收益差，统一折算到每 2 万次决策。
          {s.id === 'fade' ? '第 5 月起，行为特征不再影响购买。' : '各月使用新一批模拟会员。'}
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
              '复核贡献（元）',
              '动作改变率',
              '复核后漏判',
              '误启用',
            ]}
          >
            {s.byMonth.map((m) => (
              <tr key={m.period}>
                <td>第 {m.period} 月</td>
                <td>{count(Math.round(m.trained))}</td>
                <td>{delta(m.gain)}</td>
                <td>{delta(m.learning)}</td>
                <td>{delta(m.reviewGain)}</td>
                <td>{rate(m.changes)}</td>
                <td>
                  {m.review.missed} / {m.positive}
                </td>
                <td>{m.review.wrong}</td>
              </tr>
            ))}
          </Table>
          <small>
            动作改变率按可选动作超过一种的决策统计，与冻结首月 AI
            比较。漏判栏分母为当月有正收益的分群次数。
          </small>
        </details>
      </section>
      <section>
        <h2>分开看持续学习与机会复核</h2>
        <p>
          冻结 AI
          沿用首月模型及探索规则。关闭复核的对照使用同一训练历史和权重，仅撤销复核新增的个体化选择。
        </p>
        <Table
          heads={['参照策略', '全期差额（元）', '全期校正区间', '后半期差额（元）', '后半期校正区间']}
        >
          {(
            [
              ['滚动分群最优', s.full, s.end],
              ['冻结分群最优', s.fixedStage, s.fixedStageEnd],
              ['冻结首月 AI', s.learning, s.learningEnd],
              ['同历史关闭复核', s.reviewEffect, s.reviewEnd],
            ] as const
          ).map(([name, f, e]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{delta(f.mean)}</td>
              <td>{range(f)}</td>
              <td>{delta(e.mean)}</td>
              <td>{range(e)}</td>
            </tr>
          ))}
        </Table>
        <small>
          共 {count(s.feedback)} 条可选反馈，随机探索 {count(s.explored)} 次（
          {((100 * s.explored) / s.feedback).toFixed(2)}%）。新增反馈的平均覆盖系数为{' '}
          {(100 * s.weight).toFixed(2)}
          %，这是按动作概率加权前的系数，不能当作有效样本率。低探索使模型对近期变化反应较慢。
        </small>
      </section>
      <section>
        <h2>哪些个体化机会被漏掉了</h2>
        <p>
          模拟器对同一群体比较全量个体策略与带保护的分群策略，均关闭探索。预期净收益更高算一次正机会，未启用算漏判。零收益或负收益仍启用计入误启用。
        </p>
        <Table
          heads={[
            '会员分群',
            '正机会',
            '漏判次数（前 → 后）',
            '漏判率（前 → 后）',
            '误启用（前 → 后）',
            '复核后漏掉的收益占比',
          ]}
        >
          {[...s.segments, { name: '全期合计', ...d }].map((v, i) => (
            <tr className={i === s.segments.length ? 'ev-focus' : ''} key={v.name}>
              <td>{v.name}</td>
              <td>
                {v.positive} / {v.count}
              </td>
              <td>
                {v.original.missed} → {v.review.missed}
              </td>
              <td>{missed(v)}</td>
              <td>
                {v.original.wrong} → {v.review.wrong}
              </td>
              <td>{rate(v.review.missedValue, v.benefit)}</td>
            </tr>
          ))}
        </Table>
        <small>
          每条路径、每月、每个分群各计一次。
          {d.benefit > 0
            ? '按正机会的预计金额加权，漏掉的收益占比从 ' +
              rate(d.original.missedValue, d.benefit) +
              ' 变为 ' +
              rate(d.review.missedValue, d.benefit) +
              '。'
            : '本场景未识别到有正收益的机会，漏判率无定义。'}
          模拟真值仅用于诊断。
        </small>
      </section>
    </div>
  )
}

export function Overview({
  report,
  selected,
  onSelect,
}: {
  report: LearningReport
  selected?: number
  onSelect?: (i: number) => void
}) {
  const { cases, config } = report
  const half = config.periods / 2
  return (
    <section className="ev-learning-overview">
      <h2>每 2 万次决策，AI 比滚动分群最优多赚多少</h2>
      <p>
        净收益为实付扣除触达和已核销补贴，差额单位为元。全期及第 {half + 1} 至 {config.periods}{' '}
        月均需胜过半数路径，且校正区间下限大于零，才算稳定领先。
      </p>
      <Table
        heads={[
          '场景',
          '全期均值',
          '胜 / 平 / 负',
          '全期校正区间',
          '后半期均值',
          '后半期胜 / 平 / 负',
          '长期判断',
        ]}
      >
        {cases.map((s, i) => (
          <tr key={s.id} className={i === selected ? 'ev-focus' : ''}>
            <td>
              {onSelect ? (
                <button type="button" aria-pressed={selected === i} onClick={() => onSelect(i)}>
                  {s.name}
                </button>
              ) : (
                <a href={'#case-' + s.id}>{s.name}</a>
              )}
            </td>
            <td>{delta(s.full.mean)}</td>
            <td>{wins(s.full)}</td>
            <td>{range(s.full)}</td>
            <td>{delta(s.end.mean)}</td>
            <td>{wins(s.end)}</td>
            <td>
              {s.stable
                ? '稳定领先'
                : s.end.high !== null && s.end.high < 0
                  ? '后半期落后'
                  : s.full.high !== null && s.full.high < 0
                    ? '全期落后'
                    : '未证实领先'}
            </td>
          </tr>
        ))}
      </Table>
      <small>
        按独立路径配对计算 95% 同时区间，每种参照分别校正 {report.comparisons}{' '}
        次比较。月度数据相关，不能当成独立实验。点击场景查看分群漏判、持续学习贡献和后半期区间。
      </small>
    </section>
  )
}

export function Learning({
  report,
  selected,
  onSelect,
}: {
  report: LearningReport
  selected?: number
  onSelect?: (i: number) => void
}) {
  const { config, cases } = report
  const chosen = cases[selected ?? 0]
  const half = config.periods / 2
  const stable = cases.filter((s) => s.stable).length
  const learns = cases.filter((s) => s.learning.stable && s.learningEnd.stable).length
  const fade = cases.find((s) => s.id === 'fade')
  return (
    <div className="ev-blocks ev-learning">
      <section>
        <h2>CoffeeBar · {config.periods} 个月持续学习</h2>
        <p>
          纯模拟 · 每场景 {config.paths} 条独立路径，每条先随机分配 {count(config.warm)} 人，再按月评估{' '}
          {count(config.batch)} 人。两种策略每月仅用各自已完成 72 小时结算的反馈更新。
        </p>
        <Metrics
          values={[
            ['稳定超过分群最优', stable + ' / ' + cases.length + ' 个场景', '全期与后半期均通过'],
            ['稳定超过冻结 AI', learns + ' / ' + cases.length + ' 个场景', '衡量持续学习的额外收益'],
            [chosen.name + ' · 全期', delta(chosen.full.mean), '元 / 2 万次决策，较滚动分群'],
            [
              chosen.name + ' · 漏判',
              chosen.opportunity.original.missed + ' → ' + chosen.opportunity.review.missed,
              chosen.opportunity.positive + ' 次正机会，复核前后对比',
            ],
          ]}
        />
        {fade && fade.end.high !== null && fade.end.high < 0 && (
          <p className="ev-assumption">
            <b>行为差异消失后，AI 仍在沿用旧判断。</b> 第 {half + 1} 月起，AI 在 {config.paths}{' '}
            条路径中有 {fade.end.losses} 条落后，每 2 万次决策平均少赚 {delta(fade.end.mean).slice(1)}{' '}
            元。后半期的误启用从复核前 {fade.lateOpportunity.original.wrong} 次变为{' '}
            {fade.lateOpportunity.review.wrong} 次。
          </p>
        )}
      </section>
      <Overview report={report} selected={selected} onSelect={onSelect} />
      <section>
        <h2>复核前后，漏判和误启用如何变化</h2>
        <p>同一训练历史下的分群判断。最后一列比较按月重训与冻结首月 AI 的全期结算差额。</p>
        <Table
          heads={[
            '场景',
            '正机会',
            '漏判率（前 → 后）',
            '误启用（前 → 后）',
            '复核贡献（元）',
            '重训贡献（元）',
          ]}
        >
          {cases.map((s, i) => (
            <tr key={s.id} className={i === selected ? 'ev-focus' : ''}>
              <td>{s.name}</td>
              <td>{s.opportunity.positive}</td>
              <td>{missed(s.opportunity)}</td>
              <td>
                {s.opportunity.original.wrong} → {s.opportunity.review.wrong}
              </td>
              <td>{delta(s.reviewEffect.mean)}</td>
              <td>{delta(s.learning.mean)}</td>
            </tr>
          ))}
        </Table>
      </section>
      {selected !== undefined ? (
        <Detail s={chosen} />
      ) : (
        cases.map((s) => (
          <details open key={s.id} id={'case-' + s.id}>
            <summary>
              {s.name} · 后半期{verdict(s.end)}
            </summary>
            <Detail s={s} />
          </details>
        ))
      )}
      <small>
        每月为新模拟会员，未模拟同一会员重复触达。分群最优按阶段选择历史平均净收益最高的可用动作，包含不触达。模拟结果不能推断真实业务收益。
      </small>
    </div>
  )
}
