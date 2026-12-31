'use client'

import { useRef, useState } from 'react'
import { Download } from 'lucide-react'
import archive from '../docs/coffeebar-objective.json'
import protectedArchive from '../docs/coffeebar-objective-protected.json'
import stress from '../docs/coffeebar-objective-sensitivity.json'
import protectedStress from '../docs/coffeebar-objective-protected-sensitivity.json'
import review from '../docs/coffeebar-objective-validation.json'
import calibration from '../docs/coffeebar-objective-calibration.json'
import {
  strategies,
  type ObjectiveReport,
  type ObjectivePoint,
  type ObjectiveTotal,
  type ObjectiveView,
  type Reference,
} from '../lib/objective-contract'
import { channels, type Span } from '../lib/member-contract'
import {
  actionName,
  cash,
  fees,
  guardRate,
  meanNet,
  names,
  objectiveRows,
  objectiveVersion,
  references,
  riskLabel,
  risks,
} from './objective-results'
import { channelNames, dayName, segment, sum } from './lifetime-results'
import { count, csv, download, Table } from './ui'
import './evaluation-objective.css'

const versions = [protectedArchive, archive] as unknown as ObjectiveReport[]
const original = archive as unknown as ObjectiveReport
const getViews = (r: ObjectiveReport) => [r.overall, ...r.stages]
const byStage = (r: ObjectiveReport, stage: string) =>
  r.stages.find((v) => v.stage === stage) ?? r.overall
const end = (view: ObjectiveView) => view.points.at(-1)!
const fmt = (v: number, digits = 2) =>
  v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const sign = (v: number) => (v < 0 ? '−' : v > 0 ? '+' : '')
const money = (v: number, signed = false, digits = 2) =>
  (signed ? sign(v) : v < 0 ? '−' : '') + '¥' + fmt(Math.abs(v) / 100, digits)
const change = (v: number) => money(v, true, 3)
const pct = (v: number | null, signed = false) =>
  v === null ? '—' : (signed ? sign(v) : v < 0 ? '−' : '') + fmt(Math.abs(v) * 100) + '%'
const pp = (v: number) => sign(v) + fmt(Math.abs(v) * 100)
const interval = (v: Span) => money(v.low, true) + ' 至 ' + money(v.high, true)
const tone = (v: number) => (v > 0 ? 'ev-good' : v < 0 ? 'ev-bad' : '')
const relative = (g: ObjectiveTotal, base: ObjectiveTotal) =>
  base.net > 0 ? pct(meanNet(g) / meanNet(base) - 1, true) : '—'
const signedWord = (v: number) => (v >= 0 ? '增加' : '减少')

function Headline({ view, report }: { view: ObjectiveView; report: ObjectiveReport }) {
  const { groups: g, vs } = end(view)
  const frequent = report.stages.find((v) => v.stage === '高频熟客')!
  const dormant = report.stages.find((v) => v.stage === '沉默会员')!
  const regular = end(frequent).groups
  const contribution = (regular.long.net - regular.ai.net) / (g.long.net - g.ai.net)
  const sent = (x: ObjectiveTotal) => sum(x.sent) / x.n
  const fewer = sent(g.long) - sent(g.ai)
  const income = cash(g.long) - cash(g.ai),
    cost = fees(g.long) - fees(g.ai)
  return (
    <>
      <div className="ev-metrics" aria-live="polite">
        <div>
          <small>优化后 AI · 90 天人均净收益</small>
          <strong>{money(meanNet(g.long))}</strong>
          <small>
            {view.stage} · {count(g.long.n)} 人
          </small>
        </div>
        {references.map((k) => (
          <div key={k}>
            <small>
              比{names[k]}人均净差 · {relative(g.long, g[k])}
            </small>
            <strong className={tone(vs[k].delta)}>{change(vs[k].delta)}</strong>
            <small>区间 {interval(vs[k])}</small>
          </div>
        ))}
        <div>
          <small>优化后 AI · 人均发送</small>
          <strong>{fmt(sent(g.long))} 次</strong>
          <small>
            比原 AI {signedWord(fewer)} {fmt(Math.abs(fewer))} 次
          </small>
        </div>
      </div>
      <p className="ev-assumption">
        90 天内，优化后比原 AI 人均实收{signedWord(income)} {money(Math.abs(income))}，营销成本
        {signedWord(cost)} {money(Math.abs(cost))}。 第 61–90 天的购买率相比原 AI、运营规则分别相差{' '}
        {pp(view.guards.ai.late.delta)} 和 {pp(view.guards.rules.late.delta)} 个百分点。
        {references.every((k) => view.guards[k].late.state === '证据不足') ? (
          <>两项区间均跨过 {pp(report.config.minLate)} 个百分点的下限，尚不能确认后期购买率达标。</>
        ) : (
          <>
            后期购买护栏相对原 AI 为「{view.guards.ai.late.state}」，相对运营规则为「
            {view.guards.rules.late.state}」。
          </>
        )}
        {references.every((k) => channels.every((id) => view.guards[k][id].state === '通过'))
          ? '三个渠道的退订护栏对两种参照均通过。'
          : references.map((k) => {
              const unsafe = channels.filter((id) => view.guards[k][id].state === '越界')
              const unclear = channels.filter((id) => view.guards[k][id].state === '证据不足')
              const word =
                [
                  ...unsafe.map(
                    (id) => riskLabel(id) + '差 ' + pp(view.guards[k][id].delta) + ' 个百分点，越界',
                  ),
                  ...(unclear.length ? [unclear.map(riskLabel).join('、') + '证据不足'] : []),
                ].join('，') || '三项退订护栏通过'
              return (
                <span key={k}>
                  与{names[k]}相比，{word}。
                </span>
              )
            })}
      </p>
      {view === report.overall && report.config.repeatCents !== undefined && g.long.net > g.ai.net && (
        <p>
          <b>优先验证高频熟客减频。</b> 这 {count(regular.long.n)} 名会员贡献了相对原 AI 净增额的{' '}
          {pct(contribution)}，人均发送从 {fmt(sent(regular.ai))} 次降到 {fmt(sent(regular.long))} 次。
          沉默会员的短信退订率比运营规则高 {fmt(dormant.guards.rules.sms.delta * 100)}{' '}
          个百分点，暂不宜全量替换。
        </p>
      )}
      <small>
        净收益按实付减去退款、渠道费和核销赠品计算。当前版本对两个参照的配对差使用 95%
        同时区间，仅反映本轮模拟内的会员差异。预设人均收益门槛为 {money(report.config.minGain)}。
        {report.config.repeatCents !== undefined && calibration.selected.violation > 0 && (
          <>
            校准时没有权重通过全部限制，{money(report.config.repeatCents)} 为偏离最小的候选值，仅供验证。
          </>
        )}
      </small>
    </>
  )
}

function VersionCheck({ stage }: { stage: string }) {
  const m = versions.map((v) => ({
    name: objectiveVersion(v.config),
    a: end(byStage(v, stage)).groups.long,
  }))
  const [protect, first] = m
  return (
    <details>
      <summary>
        复购保护版与初版相比，人均净差 {change(meanNet(protect.a) - meanNet(first.a))}，后期购买率差{' '}
        {pp(protect.a.late / protect.a.n - first.a.late / first.a.n)} 个百分点
      </summary>
      <p>
        初版估计复购实收，扣除疲劳和退订成本。保护版另按 28
        天复购概率增量加分，并仅在临近升级时发送会员进度邮件。权重用另外 30,000
        名合成会员校准。下表均为「{stage}」的 90 天结果。
      </p>
      <Table
        heads={[
          '优化版本',
          '人均净收益',
          '人均发送',
          '后期购买率',
          ...channels.map((ch) => riskLabel(ch)),
        ]}
      >
        {m.map(({ name, a }) => (
          <tr key={name}>
            <td>{name}</td>
            <td>{money(meanNet(a))}</td>
            <td>{fmt(sum(a.sent) / a.n)}</td>
            <td>{pct(a.late / a.n)}</td>
            {channels.map((ch) => (
              <td key={ch}>{pct(guardRate(a, ch))}</td>
            ))}
          </tr>
        ))}
      </Table>
      <small>两个版本共享同一批评估会员。初版结果影响了保护版的设计，上表仅作诊断，仍需独立验证。</small>
    </details>
  )
}

function Trend({ view }: { view: ObjectiveView }) {
  const [index, pick] = useState(view.points.length - 1)
  const chart = view.points
  const p = chart[index],
    before = chart[index - 1]
  const values = chart.flatMap((t) => references.map((k) => t.vs[k].delta))
  const max = Math.max(0, ...values),
    min = Math.min(0, ...values)
  // Use one shared axis for both references and keep zero visible.
  const step = Math.max(1, Math.ceil((max - min) / 4))
  const upper = Math.max(step, Math.ceil(max / step) * step),
    lower = Math.floor(min / step) * step
  const y = (v: number) => 8 + (84 * (upper - v)) / (upper - lower)
  const x = (i: number) => (100 * (i + 0.5)) / chart.length
  const levels = Array.from({ length: 1 + (upper - lower) / step }, (_, i) => lower + i * step)
  const items: [string, (k: Reference) => number][] = [
    ['实收差', (k) => cash(p.groups.long) - cash(p.groups[k])],
    ['渠道费差', (k) => p.groups.long.channel / p.groups.long.n - p.groups[k].channel / p.groups[k].n],
    ['赠品成本差', (k) => p.groups.long.subsidy / p.groups.long.n - p.groups[k].subsidy / p.groups[k].n],
    ['累计净差', (k) => p.vs[k].delta],
    [segment(index) + '净差', (k) => p.vs[k].delta - (before?.vs[k].delta ?? 0)],
  ]
  return (
    <section>
      <div className="obj-trend">
        <div>
          <h3>累计人均净差</h3>
          <div className="row obj-key">
            {references.map((k) => (
              <span key={k}>优化后 AI 减{names[k]}</span>
            ))}
          </div>
          <div className="obj-plot" role="group" aria-label="选择净收益观察窗口">
            {levels.map((level) => (
              <span key={level} className="obj-axis" style={{ top: y(level) + '%' }}>
                {level === 0 ? '0' : money(level)}
              </span>
            ))}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {levels.map((level) => (
                <line
                  key={level}
                  x1="0"
                  x2="100"
                  y1={y(level)}
                  y2={y(level)}
                  vectorEffect="non-scaling-stroke"
                  stroke={level === 0 ? '#a2a2a2' : 'var(--line)'}
                />
              ))}
              {references.map((k) => (
                <polyline
                  key={k}
                  points={chart.map((t, i) => [x(i), y(t.vs[k].delta)].join(',')).join(' ')}
                  fill="none"
                  stroke={k === 'ai' ? 'var(--obj-accent)' : 'var(--obj-rule)'}
                  strokeWidth="2.2"
                  strokeDasharray={k === 'ai' ? undefined : '6 4'}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {chart.map(({ day, vs }, i) => {
              const title =
                dayName(day) +
                ' · 比原 AI ' +
                change(vs.ai.delta) +
                '，比运营规则 ' +
                change(vs.rules.delta)
              return (
                <button
                  key={day}
                  aria-pressed={index === i}
                  title={title}
                  aria-label={title}
                  onClick={() => pick(i)}
                >
                  {references.map((k) => (
                    <i key={k} style={{ top: y(vs[k].delta) + '%' }} />
                  ))}
                  <span>{dayName(day)}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div aria-live="polite">
          <h3>{dayName(p.day)} · 人均收支差</h3>
          <Table heads={['项目', '比原 AI', '比运营规则']}>
            {items.map(([title, value], i) => (
              <tr key={title} className={i === 3 ? 'ev-focus' : ''}>
                <td>{title}</td>
                {references.map((k) => (
                  <td key={k} className={i >= 3 ? tone(value(k)) : ''}>
                    {change(value(k))}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        </div>
      </div>
      <small>
        各窗口等距排列，点击日期查看对应收支。累计净差等于实收差减去渠道费差和赠品成本差。三个金额均按未舍入值计算。
      </small>
    </section>
  )
}

function StrategyTable({ point }: { point: ObjectivePoint }) {
  const g = point.groups
  return (
    <section>
      <h2>90 天收益与复购</h2>
      <small>
        每种策略都使用同一批 {count(g.long.n)} 名合成会员。未触达、未购买和退订的会员继续计入分母。
      </small>
      <Table
        heads={[
          '策略',
          '人均实收',
          '人均渠道费',
          '人均赠品',
          '人均净收益',
          '复购率',
          '无补贴复购率',
          '无补贴单 / 人',
        ]}
      >
        {strategies.map((k) => {
          const v = g[k]
          return (
            <tr key={k} className={k === 'long' ? 'ev-focus' : ''}>
              <td>{names[k]}</td>
              <td>{money(cash(v))}</td>
              <td>{money(v.channel / v.n)}</td>
              <td>{money(v.subsidy / v.n)}</td>
              <td>
                <b>{money(meanNet(v))}</b>
              </td>
              <td>{pct(v.repeat / v.n)}</td>
              <td>{pct(v.organicRepeat / v.n)}</td>
              <td>{fmt(v.organic / v.n, 3)}</td>
            </tr>
          )
        })}
      </Table>
      <small>
        实收已扣退款。复购率统计至少一笔有效订单，无补贴复购要求至少一单未使用赠品。复购奖励、疲劳与退订成本只用于选路，均不计入实际账单。
      </small>
      <details>
        <summary>核对订单、实际支出和净收益总额</summary>
        <Table
          heads={['策略', '有效订单', '支付金额', '退款金额', '渠道费', '核销赠品', '营销后净收益']}
        >
          {strategies.map((k) => {
            const v = g[k]
            return (
              <tr key={k}>
                <td>{names[k]}</td>
                <td>{count(v.orders)}</td>
                {[v.gross, v.refund, v.channel, v.subsidy, v.net].map((field, i) => (
                  <td key={i}>{money(field)}</td>
                ))}
              </tr>
            )
          })}
        </Table>
      </details>
    </section>
  )
}

function SafetyTable({ view, config }: { view: ObjectiveView; config: ObjectiveReport['config'] }) {
  const g = end(view).groups
  return (
    <section>
      <h2>触达频次与退订</h2>
      <small>发送与送达次数按每名入组会员计算。触达率为至少成功送达一次的会员占比。</small>
      <Table
        heads={[
          '策略',
          ...channels.map((ch) => channelNames[ch] + '发送'),
          '总发送',
          '总送达',
          '触达率',
        ]}
      >
        {strategies.map((k) => {
          const a = g[k]
          return (
            <tr key={k} className={k === 'long' ? 'ev-focus' : ''}>
              <td>{names[k]}</td>
              {channels.map((ch) => (
                <td key={ch}>{fmt(a.sent[ch] / a.n)}</td>
              ))}
              <td>{fmt(sum(a.sent) / a.n)}</td>
              <td>{fmt(sum(a.delivered) / a.n)}</td>
              <td>{pct(a.reached / a.n)}</td>
            </tr>
          )
        })}
      </Table>
      <Table
        heads={['护栏', '优化后 AI', '原 AI', '运营规则', '比原 AI · 百分点', '比运营规则 · 百分点']}
      >
        {risks.map((id) => (
          <tr key={id}>
            <td>{riskLabel(id)}</td>
            {(['long', ...references] as const).map((k) => (
              <td key={k}>{pct(guardRate(g[k], id))}</td>
            ))}
            {references.map((k) => {
              const v = view.guards[k][id]
              return (
                <td key={k}>
                  <b className={v.state === '越界' ? 'ev-bad' : v.state === '通过' ? 'ev-good' : ''}>
                    {pp(v.delta)} · {v.state}
                  </b>
                  <small>
                    {pp(v.low)} 至 {pp(v.high)}
                  </small>
                </td>
              )
            })}
          </tr>
        ))}
      </Table>
      <small>
        退订率按入组时该渠道已授权的人数计算。退订差上限为 {pp(config.maxOptout)}{' '}
        个百分点，后期购买差下限为 {pp(config.minLate)} 个百分点。四项护栏与两种参照共八个比较，按 95%
        同时区间判断。
      </small>
      <details>
        <summary>查看授权基数、送达及新增退订人数</summary>
        <Table heads={['渠道', '策略', '初始授权人数', '尝试发送次数', '送达次数', '首次退订人数']}>
          {channels.flatMap((ch) =>
            strategies.map((k) => (
              <tr key={k + ch}>
                <td>{channelNames[ch]}</td>
                <td>{names[k]}</td>
                {[g[k].allowed, g[k].sent, g[k].delivered, g[k].out].map((v, i) => (
                  <td key={i}>{count(v[ch])}</td>
                ))}
              </tr>
            )),
          )}
        </Table>
      </details>
    </section>
  )
}

function Segments({
  view,
  report,
  select,
}: {
  view: ObjectiveView
  report: ObjectiveReport
  select: (v: ObjectiveView) => void
}) {
  return (
    <section>
      <h2>不同入组阶段的 90 天结果</h2>
      <small>
        点击阶段名称可只看该批会员。贡献按全体会员人数折算，五个阶段可以相加。后期购买差为第 61–90
        天购买率相对原 AI 的变化。分群结果仅供探索。
      </small>
      <Table
        heads={[
          '入组阶段',
          '人数',
          '优化后人均',
          '原 AI 人均',
          '规则人均',
          '比原 AI',
          '比运营规则',
          '相对原 AI 贡献',
          '后期购买差 (百分点)',
        ]}
      >
        {getViews(report).map((v) => {
          const { groups: g, vs } = end(v)
          return (
            <tr key={v.stage} className={view === v ? 'ev-focus' : ''}>
              <td>
                <button className="text obj-stage" aria-pressed={view === v} onClick={() => select(v)}>
                  {v.stage}
                </button>
              </td>
              <td>{count(g.long.n)}</td>
              {[g.long, g.ai, g.rules].map((m, i) => (
                <td key={i}>{money(meanNet(m))}</td>
              ))}
              {references.map((k) => (
                <td key={k} className={tone(vs[k].delta)}>
                  {change(vs[k].delta)}
                </td>
              ))}
              <td>{change((vs.ai.delta * g.long.n) / report.config.n)}</td>
              <td className={v.guards.ai.late.state === '越界' ? 'ev-bad' : ''}>
                {pp(v.guards.ai.late.delta)}
              </td>
            </tr>
          )
        })}
      </Table>
    </section>
  )
}

function Decisions({ report }: { report: ObjectiveReport }) {
  const { config } = report
  const moves = report.migration.filter((m) => m.from !== m.to).sort((a, b) => b.n - a.n)
  const tally = (predicate: (m: (typeof moves)[number]) => boolean) =>
    moves.filter(predicate).reduce((s, m) => s + m.n, 0)
  const stopped = tally((m) => m.to === 'no_action'),
    added = tally((m) => m.from === 'no_action'),
    switched = tally((m) => m.to !== 'no_action' && m.from !== 'no_action')
  const opportunities = config.n * config.weeks
  const [index, setIndex] = useState(0)
  const example = report.examples[index]
  const target = useRef<HTMLSelectElement>(null)
  return (
    <section>
      <h2>全体会员 · AI 改了哪些决策</h2>
      <p>
        在优化后策略的 {count(opportunities)} 次决策中，将同一时刻的画像与资格交给原 AI 重新计算。原 AI
        建议发送、优化后停发 {count(stopped)} 次，反向新增 {count(added)} 次，改用其他触达动作{' '}
        {count(switched)} 次。
      </p>
      <details>
        <summary>查看 {count(stopped + added + switched)} 次变更的动作明细</summary>
        <Table heads={['原 AI 建议', '优化后 AI 选择', '决策次数', '占全部决策', '样本']}>
          {moves.map((m) => {
            const i = report.examples.findIndex((s) => s.previous === m.from && s.chosen === m.to)
            return (
              <tr key={m.from + '-' + m.to}>
                <td>{actionName(m.from)}</td>
                <td>{actionName(m.to)}</td>
                <td>{count(m.n)}</td>
                <td>{pct(m.n / opportunities)}</td>
                <td>
                  {i < 0 ? (
                    '—'
                  ) : (
                    <button
                      className="text obj-stage"
                      onClick={() => {
                        setIndex(i)
                        target.current?.scrollIntoView({ block: 'center' })
                        target.current?.focus({ preventScroll: true })
                      }}
                    >
                      查看评分
                    </button>
                  )}
                </td>
              </tr>
            )
          })}
        </Table>
        <small>
          这里只比较同一输入下的建议。三套策略各自运行时，会员的后续授权、下单和触达记录会发生变化。
        </small>
      </details>
      {example && (
        <div className="obj-case">
          <div className="between">
            <h3>为什么选{actionName(example.chosen)}</h3>
            <label>
              决策样本
              <select
                ref={target}
                aria-label="决策样本"
                value={index}
                onChange={(e) => setIndex(+e.target.value)}
              >
                {report.examples.map((s, i) => (
                  <option key={i} value={i}>
                    {s.id} · 第 {s.day + 1} 天
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>
            该会员入组时为「{example.entry}」，本次决策时为「{example.stage}」。原 AI 建议
            {actionName(example.previous)}，运营规则建议{actionName(example.rule)}，优化后选择
            {actionName(example.chosen)}。以下各项均按本次相对不触达的预估值计算。
          </p>
          <b>
            综合评分 = 72 小时净差 + 第 4–28 天复购实收差
            {config.repeatCents !== undefined ? ' + 复购奖励' : ''} − 疲劳扣分 − 退订扣分
          </b>
          <Table
            heads={[
              '候选动作',
              '72 小时净差',
              '复购实收差',
              ...(config.repeatCents !== undefined ? ['复购奖励'] : []),
              '疲劳扣分',
              '退订概率',
              '退订扣分',
              '综合评分',
            ]}
          >
            {example.scores.map((v) => (
              <tr key={v.action} className={v.action === example.chosen ? 'ev-focus' : ''}>
                <td>
                  {actionName(v.action)}
                  {v.action === example.chosen ? ' · 选中' : ''}
                </td>
                <td>{change(v.short)}</td>
                <td>{change(v.future - (v.bonus ?? 0))}</td>
                {config.repeatCents !== undefined && <td>{change(v.bonus ?? 0)}</td>}
                <td>{money(v.fatigue, false, 3)}</td>
                <td>{pct(v.risk)}</td>
                <td>{money(v.optout, false, 3)}</td>
                <td>{change(v.total)}</td>
              </tr>
            ))}
          </Table>
          <small>
            {config.repeatCents !== undefined && (
              <>
                复购奖励等于未来 28 天至少有一笔有效订单的概率增量乘以 {money(config.repeatCents)}
                。会员进度邮件只在当周临近升级时可选。
              </>
            )}
            每次送达增加 1 单位疲劳，每周保留 {pct(config.decay)}。该会员当前累计{' '}
            {fmt(example.burden, 3)} 单位，每单位扣 {money(config.fatigueCents)}
            。退订扣分按模拟退订概率乘以每次 {money(config.exitCents)} 计算。没有正分动作时不发。
          </small>
        </div>
      )}
      <details>
        <summary>如何估计复购价值与风险</summary>
        <p>
          用独立的 {count(config.warm)} 名预热会员校准各动作相对不触达的收益。短期项结合每周 AI
          模型反馈，每周修正的绝对值上限为 ¥0.30。复购项估计单次触达后、第 4–28
          天内没有后续营销时的退款后实收差，可反映订单提前带来的后续损失。退订概率按渠道和历史触达负担估计。
        </p>
        <p>
          综合评分用于决定此刻发什么或是否停发。90
          天收益覆盖多次决策产生的累计结果，一次选路的估计分值不能直接当作最终收益。
        </p>
      </details>
    </section>
  )
}

function Calibration() {
  const { dev, old, rules, candidates, selected } = calibration
  return (
    <details>
      <summary>复购保护版 · 为什么选择 {money(selected.repeatCents)} 的复购权重</summary>
      <p>
        用另 {count(dev.n)} 名合成会员评估 {candidates.length} 个候选值，要求相对原 AI
        与运营规则的后期购买率差均不低于 {pp(dev.minLate)} 个百分点、各渠道退订差均不高于{' '}
        {pp(dev.maxOptout)} 个百分点。最后一列显示八项约束中最大的超限幅度。
      </p>
      <Table
        heads={[
          '复购权重',
          '人均净收益',
          '人均发送',
          '后期购买率',
          ...channels.map((ch) => riskLabel(ch)),
          '最大超限 (百分点)',
        ]}
      >
        {[
          { label: '原 AI', ...old },
          { label: '运营规则', ...rules },
          ...candidates.map((c) => ({ label: money(c.repeatCents), ...c })),
        ].map((v) => (
          <tr key={v.label} className={v.label === money(selected.repeatCents) ? 'ev-focus' : ''}>
            <td>{v.label}</td>
            <td>{money(v.net)}</td>
            <td>{fmt(v.sent)}</td>
            <td>{pct(v.late)}</td>
            {channels.map((ch) => (
              <td key={ch}>{pct(v[ch])}</td>
            ))}
            <td>{'violation' in v ? fmt(v.violation * 100, 3) : '—'}</td>
          </tr>
        ))}
      </Table>
      <small>
        所有候选值都将会员进度邮件限定在临近升级阶段。
        {selected.violation > 0 && (
          <>
            没有候选值同时满足更严格的校准要求，最小超限幅度为 {fmt(selected.violation * 100, 3)}{' '}
            个百分点。
          </>
        )}
        复购权重只影响评分，不代表每笔复购的实际利润。
      </small>
    </details>
  )
}

function Sensitivity({ report }: { report: ObjectiveReport }) {
  const g = end(report.overall).groups.long
  const label = objectiveVersion(report.config)
  const protectedMode = report.config.repeatCents !== undefined
  const variants = protectedMode ? protectedStress.variants : stress.variants
  const base = { net: g.net, sent: sum(g.sent), late: g.late, ...g.out }
  const data = [{ label, totals: base }, ...variants]
  return (
    <details>
      <summary>{label}诊断 · 单独改变评分项会怎样</summary>
      <p>
        保持这 {count(g.n)} 名会员和各自的初始条件不变，每次修改评分后重新训练并模拟。短期校准只保留 72
        小时收益项。成本减半或加倍同时改变疲劳和退订两项扣分。
        {protectedMode && '本表所有方案都将进度邮件限定在临近升级阶段。'}
      </p>
      <Table
        heads={[
          '评分设定',
          '人均净收益',
          '相对' + label,
          '人均发送',
          '后期购买率',
          ...channels.map((ch) => riskLabel(ch)),
        ]}
      >
        {data.map(({ label, totals: t }) => (
          <tr key={label}>
            <td>{label}</td>
            <td>{money(t.net / g.n)}</td>
            <td>{change((t.net - g.net) / g.n)}</td>
            <td>{fmt(t.sent / g.n)}</td>
            <td>{pct(t.late / g.n)}</td>
            {channels.map((ch) => (
              <td key={ch}>{pct(t[ch] / g.allowed[ch])}</td>
            ))}
          </tr>
        ))}
      </Table>
      <small>
        每行都会改变后续决策和反馈，差额不能相加。后期购买率按第 61–90 天内是否发生有效购买计算。
      </small>
    </details>
  )
}

function Review() {
  const rows = [review.original, review.independent].flatMap((batch, i) =>
    [batch.full, batch.staged].map((plan, k) => ({
      plan,
      batch: i ? '独立批次' : '原批次',
      scope: k ? '分群执行' : '全量执行',
      n: k ? batch.coverage : plan.end.groups.long.n,
    })),
  )
  const late = (r: typeof review.original.full.guards.ai) => pp(r.late.delta) + ' · ' + r.late.state
  const exceptions = (g: typeof review.original.full.guards) => {
    const issues = references.flatMap((k) =>
      channels.flatMap((c) =>
        g[k][c].state === '通过'
          ? []
          : [channelNames[c] + '比' + names[k] + pp(g[k][c].delta) + ' 个百分点 · ' + g[k][c].state],
      ),
    )
    return issues.join('、') || '通过'
  }
  return (
    <section>
      <h2>复购保护版 · 分群验证</h2>
      <p>
        原批次中，首单新客和沉默会员的净收益低于原
        AI。让这两群沿用运营规则，其他三群采用保护版，重新训练每周模型。另生成一批独立的 10
        万名合成会员，冻结候选方案后再次预热、分组和验证。下表始终按各批全体会员统计。
      </p>
      <Table
        heads={[
          '批次',
          '方案',
          'AI 覆盖人数',
          '人均净收益',
          '比原 AI',
          '比规则',
          '后期购买差 · 比原 AI',
          '后期购买差 · 比规则',
          '退订护栏',
        ]}
      >
        {rows.map(({ plan, batch, scope, n }) => (
          <tr key={batch + scope}>
            <td>{batch}</td>
            <td>{scope}</td>
            <td>{count(n)}</td>
            <td>{money(meanNet(plan.end.groups.long))}</td>
            <td>{change(plan.end.vs.ai.delta)}</td>
            <td>{change(plan.end.vs.rules.delta)}</td>
            <td>{late(plan.guards.ai)}</td>
            <td>{late(plan.guards.rules)}</td>
            <td>{exceptions(plan.guards)}</td>
          </tr>
        ))}
      </Table>
      <small>
        后期购买率差的单位为百分点。原批次的分群选择属于探索。独立批次中，分群执行改善了后期购买表现，推送退订率相对原
        AI 越界。优先验证高频熟客的减扰效果，并继续限制推送频次。
      </small>
    </section>
  )
}

function Checks({ report }: { report: ObjectiveReport }) {
  const { validation: v, assigned: a } = report
  return (
    <section>
      <h2>全体会员 · 两项额外核对</h2>
      <p>
        上面的主比较将同一批 {count(report.config.n)}{' '}
        人分别交给各策略，从相同起点开始，沿各自的轨迹运行。以下两项核对针对这批会员的子集，不额外增加样本量。
      </p>
      <h3>未参与每周模型更新的 {count(v.n)} 人</h3>
      <Table heads={['配对比较', '90 天人均净差', '95% 同时区间']}>
        {references.map((k) => (
          <tr key={k}>
            <td>优化后 AI 减{names[k]}</td>
            <td>{change(v.vs[k].delta)}</td>
            <td>{interval(v.vs[k])}</td>
          </tr>
        ))}
      </Table>
      <details>
        <summary>按上轮随机分组核对，解释与原 90 天报告的差异</summary>
        <p>
          让上轮 AI 组的 {count(a.nA)} 名会员分别运行两版策略，两版都与上轮运营规则组的 {count(a.nB)}{' '}
          名会员相比。两组会员构成会影响差额，这是上轮报告的口径。
        </p>
        <Table heads={['策略', 'AI 人均净收益', '运营规则人均净收益', '人均净差', '95% 区间']}>
          {(['long', 'ai'] as const).map((k) => {
            const s = k === 'long' ? a.longVsRules : a.aiVsRules
            return (
              <tr key={k}>
                <td>{names[k]}</td>
                <td>{money(a[k])}</td>
                <td>{money(a.rules)}</td>
                <td>{change(s.delta)}</td>
                <td>{interval(s)}</td>
              </tr>
            )
          })}
        </Table>
      </details>
      <Calibration />
      <Sensitivity report={report} />
      <small>
        所有订单、送达和退订均为模拟。以上核对与主比较共享行为假设，实际效果仍需独立随机试验验证。
      </small>
    </section>
  )
}

export default function Objective() {
  const [stage, choose] = useState(original.overall.stage)
  const [version, setVersion] = useState(0)
  const input = useRef<HTMLSelectElement>(null)
  const report = versions[version]
  const config = report.config
  const view = byStage(report, stage)
  const label = objectiveVersion(config)
  return (
    <div className="ev-blocks obj-report">
      <section>
        <div className="between">
          <div>
            <h2>CoffeeBar · 决策目标优化</h2>
            <small>
              同人模拟 · {count(config.n)} 名合成会员 · 90 天 · {config.weeks} 轮决策
            </small>
          </div>
          <div className="row">
            {versions.length > 1 && (
              <div className="obj-versions" role="group" aria-label="优化版本">
                {versions.map(({ config: c }, i) => (
                  <button key={i} aria-pressed={version === i} onClick={() => setVersion(i)}>
                    {objectiveVersion(c)}
                  </button>
                ))}
              </div>
            )}
            <label>
              入组阶段
              <select
                aria-label="入组阶段"
                ref={input}
                value={stage}
                onChange={(e) => choose(e.target.value)}
              >
                {getViews(report).map((v) => (
                  <option key={v.stage}>{v.stage}</option>
                ))}
              </select>
            </label>
            <button
              onClick={() =>
                download(
                  'CoffeeBar-目标优化-' + label + '-' + view.stage,
                  csv(objectiveRows(report, view)),
                )
              }
            >
              <Download />
              导出汇总
            </button>
          </div>
        </div>
        <Headline view={view} report={report} />
        {versions.length > 1 && <VersionCheck stage={view.stage} />}
      </section>
      <Trend view={view} />
      <StrategyTable point={end(view)} />
      <SafetyTable view={view} config={config} />
      <Segments
        view={view}
        report={report}
        select={(v) => {
          choose(v.stage)
          input.current?.scrollIntoView({ block: 'center' })
          input.current?.focus({ preventScroll: true })
        }}
      />
      <Decisions key={label} report={report} />
      <Checks report={report} />
      {config.repeatCents !== undefined && <Review />}
    </div>
  )
}
