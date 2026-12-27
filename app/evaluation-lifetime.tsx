'use client'

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Download, FileUp } from 'lucide-react'
import archive from '@/docs/coffeebar-lifetime.json'
import {
  arms,
  channels,
  cuts,
  type Cut,
  type Reading,
  type Span,
  type TrackingReport,
  type TrackingSlice,
  type TrackingView,
} from '@/lib/member-contract'
import { count, csv, download, Table, Tag } from './ui'
import {
  available,
  channelNames,
  dayName,
  diff,
  gains,
  guardDelta,
  groupNames,
  lifetimeRows,
  mean,
  segment,
  sources,
  sum,
} from './lifetime-results'
import LifetimeImport from './lifetime-import'
import { registerRevision, type TrackingBatch, type TrackingRevision } from './lifetime-files'
import './evaluation-lifetime.css'

const demo = archive as unknown as TrackingReport
const missing = '—'
const instant = (s: string) => s.replace('T', ' ').replace(/(\.\d+)?Z$/, ' UTC')
const signed = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '')
const money = (v: number | null, digits = 3, mark = false) =>
  v == null
    ? missing
    : (mark ? signed(v) : v < 0 ? '−' : '') +
      '¥' +
      (Math.abs(v) / 100).toLocaleString('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
const change = (v: number | null) => money(v, 3, true)
const rate = (v: number | null) => (v == null ? missing : (100 * v).toFixed(2) + '%')
const pct = (n: number, d: number) => rate(d ? n / d : null)
const points = (v: number) => signed(v) + (Math.abs(v) * 100).toFixed(2)
const range = (s: Span | null, asPercent = false) =>
  s
    ? asPercent
      ? points(s.low) + ' 至 ' + points(s.high)
      : change(s.low) + ' 至 ' + change(s.high)
    : missing
const tone = (n: number | null) => (!n ? '' : n > 0 ? 'ev-good' : 'ev-bad')
const stateHelp = {
  未采集: '该窗口尚无分段记录，请提供分段文件与对账清单。',
  观察中: '有会员尚未到期，保留原分组继续观察。',
  待补数据: '请数据负责人补齐到期会员的流水、账单和回执，再重新核对。',
  完整: '所有入组会员均按首次分组统计，未消费、未触达和发送失败的会员也计入分母。',
}

function Coverage({ p }: { p: TrackingSlice }) {
  return (
    <>
      <Table heads={['初始组别', '入组', '到期', '完整', '到期待补', '覆盖率', '人均净收益']}>
        {arms.map((k) => {
          const r = p.groups[k]
          return (
            <tr key={k}>
              <td>{groupNames[k]}</td>
              <td>{count(r.enrolled)}</td>
              <td>{count(r.due)}</td>
              <td>{count(r.n)}</td>
              <td>{count(r.due - r.n)}</td>
              <td>
                <span className="lt-progress">
                  <progress aria-label={groupNames[k] + '覆盖率'} value={r.n} max={r.enrolled || 1} />
                  {pct(r.n, r.enrolled)}
                </span>
              </td>
              <td>{money(mean(p, k))}</td>
            </tr>
          )
        })}
      </Table>
      <small>{stateHelp[p.status]} 覆盖率按完整人数除以入组人数计算。</small>
    </>
  )
}

function Headline({
  p,
  report,
  filtered,
}: {
  p: TrackingSlice
  report: TrackingReport
  filtered: boolean
}) {
  const d = diff(p),
    base = mean(p, 'rules')
  const rel = d != null && base != null && base > 0 ? d / base : null
  const ci = p.vs.rules
  return (
    <div className="ev-metrics" aria-live="polite">
      <div>
        <small>{dayName(p.day)}人均净差 · A−B</small>
        <strong className={tone(d)}>{change(d)}</strong>
        <small>
          {ci
            ? '95% 区间 ' + range(ci)
            : p.status !== '完整'
              ? p.status
              : report.verified
                ? '区间样本不足'
                : '外部分组仅描述'}
        </small>
      </div>
      <div>
        <small>相对人工规则</small>
        <strong>{rel == null ? missing : signed(rel) + rate(Math.abs(rel))}</strong>
        <small>
          {base != null && base <= 0 ? '人工组人均值非正，比例不适用' : '按两组人均净收益比较'}
        </small>
      </div>
      <div>
        <small>折算净差 · 估计值</small>
        <strong>{money(d == null ? null : d * p.groups.ai.enrolled, 2, true)}</strong>
        <small>按 AI 组 {count(p.groups.ai.enrolled)} 人折算</small>
      </div>
      <div>
        <small>全体会员 · 90 天判读</small>
        <strong
          className={
            report.verdict === '建议回退' ? 'ev-bad' : report.verdict === '可分批扩大' ? 'ev-good' : ''
          }
        >
          {report.verdict}
        </strong>
        <small>
          {filtered
            ? '当前分群仅供探索'
            : report.meta.source === 'simulation'
              ? '模拟结论，不能直接用于投放'
              : '仅供人工审批'}
        </small>
      </div>
    </div>
  )
}

function DecisionNote({ report }: { report: TrackingReport }) {
  const { overall, meta } = report
  const early = diff(overall.points[0])
  const end = overall.points.at(-1)!
  const late = diff(end)
  const interval = end.vs.rules
  const breached = overall.guards.filter((g) => g.state === '越界')
  if (!meta.safe) return <p role="alert">已触发预设安全红线。请优先人工复核，保留原组继续观察。</p>
  if (early === null || late === null || !report.verified || report.issues.length) return null
  return (
    <p className="ev-assumption">
      <b>全体会员</b>　AI 相对人工规则的人均净差从 72 小时的 {change(early)} 变为 90 天的 {change(late)}
      。
      {interval && interval.low <= 0 && interval.high >= 0 && '90 天区间包含零，尚不能确认收益有变化。'}
      {breached.map(
        ({ id, interval }) =>
          interval && (
            <span key={id}>
              {id === 'late' ? '后期购买率' : channelNames[id] + '新增退订率'}相差{' '}
              {points(interval.delta)} 个百分点，超出预设范围。
            </span>
          ),
      )}
    </p>
  )
}

function Trends({ view, day, pick }: { view: TrackingView; day: Cut; pick: (d: Cut) => void }) {
  const values = gains(view)
  const totals = values.map((v) => v.total ?? 0),
    steps = values.map((v) => Math.abs(v.step ?? 0))
  const top = Math.max(0, ...totals),
    bottom = Math.min(0, ...totals),
    maxStep = Math.max(1, ...steps)
  // Equally spaced observation points, with gaps wherever either adjacent reading is missing.
  const y = (v: number) => (top === bottom ? 50 : 16 + (68 * (top - v)) / (top - bottom))
  return (
    <section>
      <div className="lt-trends">
        <div>
          <h3>累计人均净差</h3>
          <small>AI 减人工规则，按观察点等距展示</small>
          <div className="lt-curve" aria-label="各窗口累计人均净差">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <line
                x1="0"
                x2="100"
                y1={y(0)}
                y2={y(0)}
                stroke="#bbb"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
              {values.map(({ total, same }, i) => {
                const before = values[i - 1]?.total
                if (total == null || before == null || !same) return null
                return (
                  <line
                    key={i}
                    x1={10 + 20 * (i - 1)}
                    x2={10 + 20 * i}
                    y1={y(before)}
                    y2={y(total)}
                    stroke="currentColor"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                )
              })}
            </svg>
            {view.points.map(({ day: d, status }, i) => {
              const { total } = values[i]
              const label = total == null ? (status === '完整' ? '缺少样本' : status) : change(total)
              return (
                <button
                  key={d}
                  aria-pressed={day === d}
                  onClick={() => pick(d)}
                  title={dayName(d) + ' · ' + label}
                >
                  {total != null ? (
                    <span className="lt-dot" style={{ top: y(total) + '%' }}>
                      <b>{label}</b>
                    </span>
                  ) : (
                    <span className="lt-wait">{label}</span>
                  )}
                  <span className="lt-x">{dayName(d)}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div>
          <h3>各阶段新增净差</h3>
          <small>每人每段的差额，左负右正</small>
          <div className="lt-bars">
            {values.map(({ step }, i) => (
              <button key={i} aria-pressed={day === cuts[i]} onClick={() => pick(cuts[i])}>
                <span>{segment(i)}</span>
                <i>
                  {step != null && step !== 0 && (
                    <span
                      style={{
                        width: (Math.abs(step) * 50) / maxStep + '%',
                        ...(step > 0 ? { left: '50%' } : { right: '50%', background: '#ad4b43' }),
                      }}
                    />
                  )}
                </i>
                <b className={tone(step)}>
                  {step == null
                    ? view.points[i].status === '完整'
                      ? '不可比较'
                      : view.points[i].status
                    : change(step)}
                </b>
              </button>
            ))}
          </div>
        </div>
      </div>
      <small>
        {values.some((v) => !v.same)
          ? '入组范围有变化，跨期差额已暂停。'
          : '点击曲线或分段查看对应窗口。'}{' '}
        缺失值不补零、不外推。每笔退款追溯到原支付所在阶段。
      </small>
    </section>
  )
}

function Stages({
  report,
  day,
  view,
  choose,
}: {
  report: TrackingReport
  day: Cut
  view: TrackingView
  choose: (s: string) => void
}) {
  return (
    <section className="ev-learning-overview">
      <h2>{dayName(day)} · 入组阶段对比</h2>
      <p>
        按首次入组时的特征分群。点选名称后，曲线和账单切换到该群全部入组会员。分群差异仅用于提出下轮验证假设。
      </p>
      <Table
        heads={['会员阶段', 'AI 人数', '人工人数', '不触达人数', '人均净差 A−B', '95% 区间', '状态']}
      >
        {[report.overall, ...report.stages].map((v) => {
          const p = v.points[cuts.indexOf(day)]
          return (
            <tr key={v.stage} className={view === v ? 'ev-focus' : ''}>
              <td>
                <button onClick={() => choose(v.stage)} aria-pressed={view === v}>
                  {v.stage}
                </button>
              </td>
              {arms.map((k) => (
                <td key={k}>{count(p.groups[k].enrolled)}</td>
              ))}
              <td className={tone(diff(p))}>{change(diff(p))}</td>
              <td>{range(p.vs.rules)}</td>
              <td>{p.status}</td>
            </tr>
          )
        })}
      </Table>
    </section>
  )
}

function Rates({ p }: { p: TrackingSlice }) {
  const rows: [string, (r: Reading) => string][] = [
    ['有效订单', (r) => count(r.orders)],
    ['付费率', (r) => pct(r.payers, r.n)],
    ['实际触达率', (r) => pct(r.reached, r.n)],
    ['入组前已购人数', (r) => count(r.prior)],
    ['复购率', (r) => pct(r.repeat, r.prior)],
    ['无补贴复购率', (r) => pct(r.organicRepeat, r.prior)],
    ['第 61–90 天购买率', (r) => (p.day === 90 ? pct(r.late, r.n) : missing)],
    ['人均营销成本', (r) => money((r.subsidy + r.channel) / r.n)],
    ['人均送达次数', (r) => (sum(r.delivered) / r.n).toFixed(2)],
    ['送达次数 P90', (r) => count(r.p90)],
  ]
  return (
    <section>
      <h2>{dayName(p.day)} · 购买与触达</h2>
      <p>复购率只看入组前已购会员。后期购买率按初始全组计算，包含前 60 天未购买的人。</p>
      {p.status !== '完整' ? (
        <small>
          {p.status} · {stateHelp[p.status]}
        </small>
      ) : (
        <>
          <Table heads={['累计指标', ...arms.map((k) => groupNames[k])]}>
            {rows.map(([name, f]) => (
              <tr key={name}>
                <td>{name}</td>
                {arms.map((k) => (
                  <td key={k}>{available(p, k) ? f(p.groups[k]) : missing}</td>
                ))}
              </tr>
            ))}
          </Table>
          <details>
            <summary>查看支付、退款和营销费用</summary>
            <Table heads={['金额合计', '实付', '退款', '渠道费', '补贴与赠品', '营销后净收益']}>
              {arms.map((k) => {
                const r = p.groups[k]
                return (
                  <tr key={k}>
                    <td>{groupNames[k]}</td>
                    {[r.gross, r.refund, r.channel, r.subsidy, r.net].map((v, i) => (
                      <td key={i}>{available(p, k) ? money(v, 2) : missing}</td>
                    ))}
                  </tr>
                )
              })}
            </Table>
            <small>
              营销后净收益等于实付减退款、计费渠道费和未含在实付中的补贴与赠品。包含自然订单，未扣商品成本、履约和税费。每名会员的
              90 天观测额不代表终身价值。
            </small>
          </details>
          <details>
            <summary>查看各渠道触达与退订</summary>
            <Table
              heads={[
                '初始组别',
                '渠道',
                '发送次数',
                '送达次数',
                '初始授权人数',
                '授权缺失率',
                '新增退订人数',
                '新增退订率',
              ]}
            >
              {arms.flatMap((k) =>
                channels.map((c) => {
                  const r = p.groups[k]
                  return (
                    <tr key={k + c}>
                      <td>{groupNames[k]}</td>
                      <td>{channelNames[c]}</td>
                      {[
                        count(r.sent[c]),
                        count(r.delivered[c]),
                        count(r.allowed[c]),
                        pct(r.authMissing[c], r.enrolled),
                        count(r.out[c]),
                        r.authMissing[c] ? missing : pct(r.out[c], r.allowed[c]),
                      ].map((v, i) => (
                        <td key={i}>{available(p, k) ? v : missing}</td>
                      ))}
                    </tr>
                  )
                }),
              )}
            </Table>
            <small>
              实际触达率统计至少送达一次的会员占比。退订率按初始授权人数计算，授权缺失或分母为零时不展示该渠道比率。
            </small>
          </details>
        </>
      )}
      <small>
        同一窗口下，AI 相对不触达的人均净差为 {change(diff(p, 'ai', 'none'))}，人工相对不触达为{' '}
        {change(diff(p, 'rules', 'none'))}。两项均为辅助比较。
      </small>
    </section>
  )
}

function Review({ report }: { report: TrackingReport }) {
  const { meta: m, overall: r } = report
  const last = r.points[cuts.indexOf(90)]
  const ci = last.vs.rules
  return (
    <section>
      <div className="between">
        <h2>全体会员 · 90 天评审依据</h2>
        <Tag>{report.verdict}</Tag>
      </div>
      <p>
        {report.reasons.join(' ')}{' '}
        {m.safe ? '未触发登记的安全红线。' : '已触发安全红线，请优先人工复核。'}
      </p>
      <Table heads={['主比较 A−B', '观测差', '区间', '事先门槛', '判读']}>
        <tr>
          <td>人均净收益差</td>
          <td>{change(diff(last))}</td>
          <td>{range(ci)}</td>
          <td>下限 ＞ {money(m.minGain, 2)}</td>
          <td>
            {!report.verified
              ? '仅描述'
              : !ci
                ? '证据不足'
                : ci.low > m.minGain
                  ? '通过'
                  : ci.high < 0
                    ? '低于零'
                    : '未通过'}
          </td>
        </tr>
        {r.guards.map((g) => {
          const delta = guardDelta(last, g.id)
          return (
            <tr key={g.id}>
              <td>{g.id === 'late' ? '第 61–90 天购买率' : channelNames[g.id] + '新增退订率'}</td>
              <td>{delta != null ? points(delta) : missing}</td>
              <td>{range(g.interval, true)}</td>
              <td>
                {g.id === 'late' ? '下限 ≥ ' + points(m.minLate) : '上限 ≤ ' + points(m.maxOptout)}
              </td>
              <td className={g.state === '越界' ? 'ev-bad' : g.state === '通过' ? 'ev-good' : ''}>
                {report.verified ? g.state : '仅描述'}
              </td>
            </tr>
          )
        })}
      </Table>
      <small>
        比例差单位为百分点。净收益使用会员级 Welch 95% 区间，四项护栏使用 Bonferroni 校正的 95%
        同时区间。只有全组到期、对账完成、超过退款宽限期且满足收益与全部护栏要求，才考虑分批扩大。系统不会自动修改投放。
      </small>
    </section>
  )
}

export default function Lifetime({
  initialStage = '',
  jump,
  onSourceChange,
}: {
  initialStage?: string
  jump?: { stage: string }
  onSourceChange?: (imported: boolean) => void
}) {
  const [uploaded, setUploaded] = useState<TrackingReport>()
  const revisions = useRef(new Map<string, TrackingRevision>())
  const [local, setLocal] = useState(false)
  const [open, setOpen] = useState(false)
  const filters = useRef<HTMLDivElement>(null)
  const [day, pick] = useState<Cut>(90)
  const [stage, choose] = useState(initialStage)
  const report = local && uploaded ? uploaded : demo
  const m = report.meta
  const view = report.stages.find((v) => v.stage === stage) ?? report.overall
  const p = view.points[cuts.indexOf(day)]
  const filtered = view !== report.overall
  function switchSource(next: boolean) {
    setLocal(next)
    onSourceChange?.(next)
    choose('')
    pick(90)
  }
  const jumpToDemo = useEffectEvent((target: string) => {
    switchSource(false)
    choose(target)
  })
  useEffect(() => {
    if (jump) jumpToDemo(jump.stage)
  }, [jump])
  function apply(batch: TrackingBatch) {
    setUploaded(registerRevision(revisions.current, batch))
    switchSource(true)
    setOpen(false)
  }
  return (
    <div className="ev-blocks lt-report">
      <section>
        <div className="between">
          <h2>{local ? '本机导入' : 'CoffeeBar'} · 长期价值</h2>
          <div className="row">
            {uploaded && (
              <button className="text" onClick={() => switchSource(!local)}>
                {local ? '返回内置模拟' : '查看本机导入'}
              </button>
            )}
            <button onClick={() => setOpen(true)}>
              <FileUp />
              导入会员追踪
            </button>
            <button
              onClick={() =>
                download('长期价值-' + m.id + '-r' + m.revision, csv(lifetimeRows(report, view)))
              }
            >
              <Download />
              导出长期汇总
            </button>
          </div>
        </div>
        <p>
          {sources[m.source]} · {count(m.n)} 人 · {m.id} · 修订 {m.revision} · 数据截至 {instant(m.asOf)}
        </p>
        <div className="between lt-filters" ref={filters}>
          <label>
            入组阶段
            <select aria-label="入组阶段" value={view.stage} onChange={(e) => choose(e.target.value)}>
              {[report.overall, ...report.stages].map((v) => (
                <option key={v.stage}>{v.stage}</option>
              ))}
            </select>
          </label>
          <div className="lt-slices" role="group" aria-label="观察窗口">
            {view.points.map((v) => (
              <button key={v.day} aria-pressed={v.day === day} onClick={() => pick(v.day)}>
                {dayName(v.day)}
                <small>{v.status}</small>
              </button>
            ))}
          </div>
        </div>
        {filtered && (
          <p className="ev-assumption">
            已按「{view.stage}」重新选取三组共{' '}
            {count(arms.reduce((s, g) => s + p.groups[g].enrolled, 0))}{' '}
            名会员。仅按入组前阶段筛选，实际收到的动作不影响分母。
            <button className="text" onClick={() => choose('')}>
              查看全部
            </button>
          </p>
        )}
        {report.issues.length > 0 && <p role="alert">{report.issues.join(' ')}</p>}
        <Coverage p={p} />
        <Headline report={report} filtered={filtered} p={p} />
        {!filtered && <DecisionNote report={report} />}
        <small>
          最早评审时间为 {instant(report.readyAt)}，含 {m.graceDays} 天退款宽限期。
          {!local
            ? '模拟结果仅用于验证方法。'
            : report.verified
              ? '已按种子核对三组分配，实际执行仍需核实。'
              : '外部分组无法核验随机性，差额只作描述。'}
        </small>
        <details>
          <summary>查看策略版本、费用范围与观察规则</summary>
          <p>
            版本为 {m.version}，费用范围为 {m.scope}。
            {report.verified ? '随机种子为 ' + m.seed + '。' : ''}自首次入组起每 24
            小时计一天。每段含起点、不含终点，重复进入仍留在原组，订单只计一次。
          </p>
          {!local && (
            <p>
              用另 8 万名模拟会员的随机探索记录训练个性化净收益策略。第 0 至 84 天每 7 天决策一次，共 13
              次。AI 组每周使用已完成的 72 小时反馈和历史重训，人工组固定规则，C 组不参与本场景营销。90
              天结果独立评估，不回写训练。
            </p>
          )}
        </details>
      </section>
      <Trends view={view} day={day} pick={pick} />
      <Stages
        report={report}
        day={day}
        view={view}
        choose={(s) => {
          choose(s)
          filters.current?.scrollIntoView({ block: 'start' })
          filters.current?.querySelector('select')?.focus({ preventScroll: true })
        }}
      />
      <Rates p={p} />
      <Review report={report} />
      <small>
        历史窗口缺失时不展示跨期差额。导出仅包含当前入组阶段的各窗口汇总、口径和全体判读。导入数据仅在本机处理，离开页面前请导出。
      </small>
      {open && <LifetimeImport close={() => setOpen(false)} apply={apply} />}
    </div>
  )
}
