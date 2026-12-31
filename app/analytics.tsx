import { GuardReport, costControlAudit } from './pay-guard'
import { upliftLabel } from './uplift'
import { jointVersion, V250Diagnostics } from './v250'
import { financials } from '@/lib/profit'
import { breakdown } from './profit'
import { useState } from 'react'
import { MonitorPanel } from './monitoring'
import { decayEnd } from '@/lib/adaptation'
import {
  CalendarDays,
  Download,
  Info,
  Layers,
  ArrowUpRight,
  Bell,
  Mail,
  Webhook,
  AppWindow,
  Route,
  Gift,
  MessageSquareText,
  BellOff,
  ChevronRight,
} from 'lucide-react'
import {
  algos,
  dateKey,
  day,
  hour,
  percent,
  format,
  reward,
  money,
  settledCents,
  windowHours,
  hasDifferentWindows,
  attributionStart,
  anchorNames,
  type PayPlan,
} from '@/lib/domain'
import { ExampleSwitch } from './path-modes'
import { isLearningMode, modeNames } from '@/lib/paths'
import { metrics } from '@/lib/metrics'
import { colors, count, csv, download, Empty, Select, Table, Tabs, Tag, type Props } from './ui'

function controlColumns(plan?: PayPlan) {
  const steps = costControlAudit(plan)
  const weekly = plan?.correction?.costControl ?? steps.weekly
  const recent = plan?.correction?.recentCost ?? steps.recent
  return [
    weekly?.lossRate,
    weekly?.targetRate,
    weekly?.credit,
    Number(!!steps.weekly),
    steps.weekly?.beforeRate,
    steps.weekly?.beforeNetCents,
    steps.weekly?.savedCents,
    steps.weekly?.afterRate,
    steps.weekly?.afterNetCents,
    recent?.lossRate,
    recent?.targetRate,
    recent?.credit,
    Number(!!steps.recent),
    steps.recent?.beforeRate,
    steps.recent?.beforeNetCents,
    steps.recent?.savedCents,
    steps.recent?.afterRate,
    steps.recent?.afterNetCents,
  ]
}

function curve(values: number[], max: number, width: number, height: number) {
  const dx = width / Math.max(1, values.length - 1)
  const ys = values.map((y) => height - (y * height) / max)
  return ys
    .map((y, i) =>
      i
        ? 'C ' +
          (i - 0.58) * dx +
          ' ' +
          ys[i - 1] +
          ' ' +
          (i - 0.42) * dx +
          ' ' +
          y +
          ' ' +
          i * dx +
          ' ' +
          y
        : 'M0 ' + y,
    )
    .join(' ')
}
type Data = ReturnType<typeof metrics>
function Trend({
  m,
  open,
  global,
}: {
  m: Data
  global: boolean
  open: (date: string, metric: string, action?: string) => void
}) {
  const [kind, set] = useState<'mean' | 'total' | 'success' | 'split' | 'income' | 'net'>(
      m.profit ? 'net' : m.revenue ? 'income' : global ? 'split' : 'mean',
    ),
    [hover, point] = useState(-1)
  const value = (d: Data['series'][number]) =>
    kind === 'net'
      ? d.profit?.perAssignedCents
      : kind === 'split'
        ? d.total
        : kind === 'income'
          ? d.revenue?.perSettledCents
          : d[kind]
  const points = m.series.filter((d) => value(d) != null),
    values = points.map((d) => value(d)!)
  const floor = kind === 'net' ? Math.floor(Math.min(0, ...values)) : 0
  const shifted = values.map((v) => v - floor)
  const step =
    kind === 'mean'
      ? 0.1
      : Math.max(1, Math.pow(10, Math.floor(Math.log10(Math.max(...shifted, 1) / 4))))
  const peak = Math.max(step * 4, Math.ceil(Math.max(...shifted) / (4 * step)) * 4 * step)
  const path = curve(shifted, peak, 600, 200)
  const label = (n: number) =>
    kind === 'income' || kind === 'net'
      ? money(n)
      : kind === 'mean'
        ? Math.round(n * 100) + '%'
        : count(n)
  const detail = (n: number) => (kind === 'mean' ? percent(n) : label(n))
  const x = (i: number) => (values.length === 1 ? 50 : (i * 100) / (values.length - 1))
  return (
    <section className="chart">
      <div className="between">
        <h2>模型表现趋势</h2>
        <Select
          label="趋势指标"
          value={kind}
          options={{
            ...(m.profit ? { net: '每次决策净收益' } : {}),
            ...(m.revenue ? { income: '结算人均收入' } : {}),
            mean: m.revenue ? '付费率' : '平均奖励',
            total: '有效决策',
            success: '已转化',
            split: '路径分配比例',
          }}
          onChange={(v) => {
            point(-1)
            set(v as typeof kind)
          }}
        />
      </div>
      {!points.length ? (
        <Empty />
      ) : kind === 'split' ? (
        <div className="plot split">
          {[0, 25, 50, 75, 100].map((n) => (
            <div className="gridline" key={n} style={{ bottom: n + '%' }}>
              <span>{n}%</span>
            </div>
          ))}
          {points.map((pt, i) => (
            <div key={pt.day} className="column">
              {m.actions.map(
                (a) =>
                  pt.split[a.i] > 0 && (
                    <button
                      key={a.id}
                      title={pt.day + ' · ' + a.name + ' ' + percent(pt.split[a.i] / pt.total)}
                      aria-label={pt.day + ' ' + a.name + ' ' + percent(pt.split[a.i] / pt.total)}
                      style={{ height: (pt.split[a.i] / pt.total) * 100 + '%', background: colors[a.i] }}
                      onClick={() => open(pt.day, 'split', a.id)}
                    />
                  ),
              )}
              {i % Math.ceil(points.length / 6) === 0 && (
                <span>{pt.day.slice(5).replace('-', '/')}</span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="plot" onMouseLeave={() => point(-1)}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="gridline" key={i} style={{ bottom: i * 25 + '%' }}>
              <span>{label(floor + (i * peak) / 4)}</span>
            </div>
          ))}
          <svg viewBox="0 0 600 200" preserveAspectRatio="none">
            <defs>
              <linearGradient id="area">
                <stop stopColor={colors[2]} />
                <stop offset=".48" stopColor={colors[1]} />
                <stop offset="1" stopColor={colors[0]} />
              </linearGradient>
              <linearGradient id="fade" x2="0" y2="1">
                <stop stopColor="white" />
                <stop offset="1" stopColor="white" stopOpacity=".04" />
              </linearGradient>
              <mask id="falloff">
                <rect width="600" height="200" fill="url(#fade)" />
              </mask>
            </defs>
            {points.length > 1 && (
              <>
                <path d={path + 'V200H0Z'} fill="url(#area)" mask="url(#falloff)" />
                <path
                  d={path}
                  stroke="currentColor"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                />
              </>
            )}
          </svg>
          {points.map((pt, i) => (
            <button
              key={pt.day}
              style={{ left: x(i) + '%', width: 100 / points.length + '%' }}
              className="hit"
              onFocus={() => point(i)}
              onBlur={() => point(-1)}
              onMouseEnter={() => point(i)}
              onClick={() => open(pt.day, kind)}
              aria-label={pt.day + ' ' + detail(values[i])}
            >
              <i style={{ bottom: (shifted[i] / peak) * 100 + '%' }} />
              {i % Math.ceil(points.length / 7) === 0 && (
                <span>{pt.day.slice(5).replace('-', '/')}</span>
              )}
            </button>
          ))}
          {points[hover] && (
            <div
              className="tooltip"
              style={{ left: 'clamp(0px, ' + x(hover) + '% - 76px, 100% - 152px)' }}
            >
              {points[hover].day}　{detail(values[hover])}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
export default function Analytics({ s, b, select, go, post }: Props) {
  const [period, time] = useState('30'),
    [action, choose] = useState(''),
    [tab, switchTab] = useState(0)
  const [start, setStart] = useState(dateKey(s.now - 29 * day)),
    [end, setEnd] = useState(dateKey(s.now))
  const p = b.config,
    from = period === 'custom' ? start : period ? dateKey(s.now - (+period - 1) * day) : '',
    to = period === 'custom' ? end : dateKey(s.now)
  const m = metrics(s, from, to, action)
  const groups =
    p.algorithm === 'contextual'
      ? p.features.filter((f) => f.type !== 'number' && !f.eligibilityOnly)
      : []
  const [group, setGroup] = useState(groups[0]?.name ?? '')
  const cohorts = new Map<string, number[]>()
  for (const d of m.rows) {
    const key = String(d.eval.features[group] ?? '未提供')
    const split = cohorts.get(key) ?? p.actions.map(() => 0)
    const i = p.actions.findIndex((a) => a.id === d.eval.action)
    split[i]++
    cohorts.set(key, split)
  }
  const open = (filter = {}) => go(3, { action, from, to, ...filter })
  const cards = [
    {
      title: '有效决策',
      value: count(m.total),
      hint: '请求人数 ' + count(m.requested),
      filter: {},
    },
    {
      title: '已结算样本',
      value: count(m.settled),
      hint: '结算率 ' + percent(m.total ? m.settled / m.total : null),
      filter: { status: '已结算' },
    },
    {
      title: '已转化',
      value: count(m.success),
      hint: '目标事件 ' + p.event,
      filter: { status: '已转化' },
    },
    {
      title: m.profit ? '每次决策净收益' : m.revenue ? '结算人均收入' : '平均奖励',
      value: m.profit
        ? money(m.profit.perAssignedCents)
        : m.revenue
          ? money(m.revenue.perSettledCents)
          : percent(m.mean),
      hint: m.profit
        ? '待确认 ' + count(m.profit.pending) + ' 条'
        : m.revenue
          ? '付费率 ' + percent(m.mean)
          : count(m.success) + ' / ' + count(m.settled) + ' 已结算',
      filter: m.profit ? {} : { status: '已结算' },
    },
  ] as const
  function exportRows() {
    download(
      '决策样本',
      csv([
        [
          'decision_id',
          'player_key',
          ...(p.experiment ? ['experiment_arm'] : []),
          ...(p.experiment?.uplift
            ? [
                'conversion_uplift_mode',
                'conversion_uplift_reason',
                'conversion_probe_rate',
                'assignment_probability',
                'recommended_action',
                'estimated_no_action_conversion',
                'estimated_action_conversion',
                'estimated_conversion_lift',
              ]
            : []),
          ...(p.experiment?.adaptiveLearning
            ? [
                'learning_objective',
                'learning_stage',
                'learning_reason',
                'probe_inclusion',
                'assignment_probabilities',
                'candidate_action',
                'candidate_vs_manual',
                'candidate_vs_holdout',
                'candidate_unit',
              ]
            : []),
          ...(p.experiment?.optimization
            ? ['release_coverage_pct', 'probe_distribution', 'contest_role']
            : []),
          'action_id',
          'route',
          'algorithm',
          'activated_at_UTC+8',
          'model',
          'reward',
          'attribution_hours',
          'attribution_end_UTC+8',
          'attribution_from',
          'attribution_start_UTC+8',
          'delivery',
          'sent_at_UTC+8',
          'delivered_at_UTC+8',
          ...(p.revenue ? ['amount_cents', 'cap_cents', 'payment_event_count'] : []),
          ...(p.revenue?.costs
            ? [
                'sms_cost_cents',
                'channel_cost_cents',
                'coupon_cost_cents',
                'gift_cost_cents',
                'total_cost_cents',
                'net_cents',
                'pending',
              ]
            : []),
          ...(p.revenue?.uplift
            ? [
                'uplift_exploring',
                'assignment_probability',
                'eligible_actions',
                'estimated_uplift_cents',
                'control_net_cents',
                'treated_effective_n',
                'control_effective_n',
              ]
            : []),
          ...(p.revenue?.payGuard
            ? [
                'reference_pay_rate',
                'minimum_pay_rate',
                'planned_pay_rate',
                'net_only_action',
                'regular_mix',
                'guard_infeasible',
                'is_probe',
                ...(p.revenue.payGuard.autoCorrect
                  ? ['correction_mode', 'correction_extra_rate', 'correction_discounts']
                  : []),
                ...(p.revenue.payGuard.maxCorrectionLossBps != null
                  ? [
                      'correction_max_loss_bps',
                      'correction_limit_status',
                      'baseline_net_cents',
                      'unlimited_net_cents',
                      'minimum_net_cents',
                      'planned_net_cents',
                      'correction_requested_rate',
                    ]
                  : []),
                ...(p.revenue.payGuard.adaptiveCorrectionLimit
                  ? [
                      'correction_effective_loss_bps',
                      'correction_signal_rate',
                      'correction_channel_drop',
                      'correction_headroom',
                      'correction_shock_action',
                      'correction_shock_gap',
                      'correction_shock_overstatement',
                      'correction_saving_action',
                      'correction_surplus_rate',
                      'correction_before_saving_pay_rate',
                      'correction_before_saving_net_cents',
                      'correction_estimated_saving_cents',
                      'correction_control_loss_rate_7d',
                      'correction_control_target_rate',
                      'correction_control_credit_rate',
                      'correction_control_applied',
                      'correction_before_control_pay_rate',
                      'correction_before_control_net_cents',
                      'correction_control_incremental_saving_cents',
                      'correction_after_control_pay_rate',
                      'correction_after_control_net_cents',
                      'correction_recent_loss_rate_2d',
                      'correction_recent_target_rate',
                      'correction_recent_credit_rate',
                      'correction_recent_applied',
                      'correction_before_recent_pay_rate',
                      'correction_before_recent_net_cents',
                      'correction_recent_incremental_saving_cents',
                      'correction_after_recent_pay_rate',
                      'correction_after_recent_net_cents',
                    ]
                  : []),
              ]
            : []),
          ...(p.multiTouch
            ? [
                'prior_touches',
                'prior_channels',
                'last_channel',
                'attribution_method',
                'attributed_event',
                'owner_decision_id',
              ]
            : []),
        ],
        ...m.rows.map((d) => [
          d.id,
          d.player,
          ...(p.experiment ? [d.eval.arm] : []),
          ...(p.experiment?.uplift
            ? (() => {
                const u = d.eval.conversionUplift
                const score = u?.scores.find((v) => v.action === d.eval.action)
                return [
                  u?.mode,
                  u?.reason,
                  u?.probeRate,
                  u?.probability,
                  u?.recommended,
                  u?.control,
                  score?.probability,
                  score?.lift,
                ]
              })()
            : []),
          ...(p.experiment?.adaptiveLearning
            ? (() => {
                const v = d.eval.adaptiveLearning
                return [
                  v?.objective,
                  v?.stage,
                  v?.reason,
                  v?.inclusion,
                  v && JSON.stringify(v.probabilities),
                  v?.candidate?.recommended,
                  v?.candidate?.vsManual,
                  v?.candidate?.vsHoldout,
                  v && (v.objective === 'conversion' ? 'proportion' : 'CNY_cent'),
                ]
              })()
            : []),
          ...(p.experiment?.optimization
            ? [
                d.eval.releaseStage,
                JSON.stringify(d.eval.adaptiveLearning?.distribution),
                b.contest && d.eval.arm === 'ai'
                  ? d.eval.model === 'CHAMPION'
                    ? 'champion'
                    : 'challenger'
                  : '',
              ]
            : []),
          d.eval.action,
          d.route,
          p.algorithm,
          format(d.at),
          d.eval.model,
          reward(d),
          windowHours(p, d.eval.action),
          attributionStart(d) === undefined ? '' : format(d.end),
          d.attributionFrom ?? 'decision',
          format(attributionStart(d)),
          d.delivery ?? '',
          format(d.executions?.find((e) => e.delivery === 'sent')?.at),
          format(d.executions?.find((e) => e.delivery === 'delivered')?.at),
          ...(p.revenue ? [settledCents(d), p.revenue.capCents, d.revenue?.eventIds.length] : []),
          ...(p.revenue?.costs
            ? (() => {
                const { costs, netCents, pending } = financials(p, d)
                return [
                  costs.smsCents,
                  costs.channelCents,
                  costs.couponCents,
                  costs.giftCents,
                  costs.totalCents,
                  netCents,
                  Number(pending),
                ]
              })()
            : []),
          ...(p.revenue?.uplift
            ? (() => {
                const allocation = d.eval.uplift
                const score = d.eval.scores.find((v) => v.id === d.eval.action)?.uplift
                return [
                  allocation && Number(allocation.exploring),
                  allocation?.probability,
                  allocation && JSON.stringify(allocation.candidates),
                  score?.effectCents,
                  score?.controlNetCents,
                  score?.treatedN,
                  score?.controlN,
                ]
              })()
            : []),
          ...(p.revenue?.payGuard
            ? [
                d.eval.payPlan?.referenceRate ??
                  (p.revenue.payGuard.referenceBps &&
                  !d.eval.blocked &&
                  (!p.experiment || d.eval.arm === 'ai')
                    ? p.revenue.payGuard.referenceBps / 10000
                    : undefined),
                d.eval.payPlan?.floorRate ??
                  (p.revenue.payGuard.referenceBps &&
                  !d.eval.blocked &&
                  (!p.experiment || d.eval.arm === 'ai')
                    ? (p.revenue.payGuard.referenceBps - p.revenue.payGuard.maxDropBps) / 10000
                    : undefined),
                d.eval.payPlan?.planRate,
                d.eval.payPlan?.netAction,
                d.eval.payPlan ? JSON.stringify(d.eval.payPlan.mix) : '',
                d.eval.payPlan ? Number(d.eval.payPlan.infeasible) : '',
                Number(!!d.eval.probe),
                ...(p.revenue.payGuard.autoCorrect
                  ? [
                      d.eval.payPlan?.correction?.mode,
                      d.eval.payPlan?.correction?.extra,
                      d.eval.payPlan?.correction
                        ? JSON.stringify(d.eval.payPlan.correction.discounts)
                        : '',
                    ]
                  : []),
                ...(p.revenue.payGuard.maxCorrectionLossBps != null
                  ? [
                      p.revenue.payGuard.maxCorrectionLossBps,
                      d.eval.payPlan?.lossLimit?.status,
                      d.eval.payPlan?.lossLimit?.baselineNetCents,
                      d.eval.payPlan?.lossLimit?.unlimitedNetCents,
                      d.eval.payPlan?.lossLimit?.minimumNetCents,
                      d.eval.payPlan?.lossLimit?.planNetCents,
                      d.eval.payPlan?.lossLimit?.requestedRate,
                    ]
                  : []),
                ...(p.revenue.payGuard.adaptiveCorrectionLimit
                  ? [
                      d.eval.payPlan?.lossLimit?.maxLossBps,
                      d.eval.payPlan?.lossLimit?.adaptive?.signalRate,
                      d.eval.payPlan?.lossLimit?.adaptive?.channelDrop,
                      d.eval.payPlan?.lossLimit?.adaptive?.headroom,
                      d.eval.payPlan?.lossLimit?.adaptive?.shock?.action,
                      d.eval.payPlan?.lossLimit?.adaptive?.shock?.gap,
                      d.eval.payPlan?.lossLimit?.adaptive?.shock?.overstatement,
                      d.eval.payPlan?.lossLimit?.adaptive?.saving?.action,
                      d.eval.payPlan?.lossLimit?.adaptive?.saving?.surplusRate,
                      d.eval.payPlan?.lossLimit?.adaptive?.saving?.beforeRate,
                      d.eval.payPlan?.lossLimit?.adaptive?.saving?.beforeNetCents,
                      d.eval.payPlan?.lossLimit?.adaptive?.saving
                        ? d.eval.payPlan.lossLimit.planNetCents -
                          d.eval.payPlan.lossLimit.adaptive.saving.beforeNetCents
                        : undefined,
                      ...controlColumns(d.eval.payPlan),
                    ]
                  : []),
              ]
            : []),
          ...(p.multiTouch
            ? [
                d.eval.touch?.count,
                Object.keys(d.eval.touch?.channels ?? {}).length,
                d.eval.touch?.last ?? '',
                d.attribution?.method ?? '',
                d.attribution?.event ?? '',
                d.attribution?.owner ?? '',
              ]
            : []),
        ]),
      ]),
    )
  }
  let offset = 0
  const lines = m.actions.filter((a) => !action || a.id === action)
  return (
    <div className="stack dashboard">
      {p.experiment && (
        <div className="between">
          <p>
            路径表现汇总三组已确认的决策。只有 AI 组的合格{p.experiment.uplift && '随机探测'}
            样本参与本轮训练。
          </p>
          <button onClick={() => go(9)}>查看三组增量报告</button>
        </div>
      )}
      <div className="between filters">
        <div className="row">
          <Select
            label="策略版本"
            icon={<Layers size={16} />}
            value={b.id}
            onChange={select}
            options={Object.fromEntries(
              s.bindings.map((a) => [a.id, a.config.name + '  ·  V' + a.version]),
            )}
          />
          <ExampleSwitch s={s} b={b} select={select} fallback={<Tag>{modeNames[p.algorithm]}</Tag>} />
          <Select
            label="路径"
            value={action}
            options={{ '': '全部路径', ...Object.fromEntries(p.actions.map((a) => [a.id, a.name])) }}
            onChange={choose}
          />
        </div>
        <div className="row">
          <Select
            label="时间范围"
            icon={<CalendarDays size={16} />}
            value={period}
            options={{
              '7': '近 7 天',
              '14': '近 14 天',
              '30': '近 30 天',
              '': '全部时间',
              custom: '自定义',
            }}
            onChange={time}
          />
          {period === 'custom' && (
            <>
              <input
                aria-label="开始日期"
                type="date"
                value={start}
                max={end}
                onChange={(e) => setStart(e.target.value)}
              />
              <input
                aria-label="结束日期"
                type="date"
                min={start}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </>
          )}
        </div>
      </div>
      <MonitorPanel s={s} b={b} post={post} />
      <div className="cards">
        {cards.map(({ title, value, hint, filter }) => (
          <button className="stat" key={title} onClick={() => open(filter)}>
            <span>
              {title} <ArrowUpRight />
            </span>
            <strong>{value}</strong>
            <small title={hint}>{hint}</small>
          </button>
        ))}
      </div>
      <div className="charts">
        <Trend
          key={b.id}
          global={p.algorithm === 'thompson'}
          m={m}
          open={(d, metric, a) =>
            open({
              from: d,
              to: d,
              status:
                metric === 'success'
                  ? '已转化'
                  : metric === 'mean' || metric === 'income'
                    ? '已结算'
                    : '',
              action: a ?? action,
            })
          }
        />
        <section className="chart">
          <div className="between">
            <h2>路径分配占比</h2>
            <button className="text" onClick={() => open()}>
              查看记录 <ChevronRight size={14} />
            </button>
          </div>
          {!m.total ? (
            <Empty />
          ) : (
            <div className="allocation">
              <div className="ring">
                <svg viewBox="0 0 124 124">
                  {lines
                    .filter((a) => a.total)
                    .map((a) => {
                      const portion = (a.total / m.total) * 100,
                        start = offset
                      offset += portion
                      return (
                        <circle
                          key={a.id}
                          cx="62"
                          cy="62"
                          r="51"
                          pathLength="100"
                          stroke={colors[a.i]}
                          fill="none"
                          strokeWidth="17"
                          strokeDasharray={
                            Math.max(0.01, portion - (portion === 100 ? 0 : 0.55)) + ' 100'
                          }
                          strokeDashoffset={-start}
                          transform="rotate(-90 62 62)"
                          onClick={() => open({ action: a.id })}
                        />
                      )
                    })}
                </svg>
                <div>
                  <b>{count(m.total)}</b>
                  <small>有效决策</small>
                </div>
              </div>
              <div className="legend">
                {lines.map((a) => (
                  <button key={a.id} onClick={() => open({ action: a.id })}>
                    <i style={{ background: colors[a.i] }} />
                    <span>{a.name}</span>
                    <strong>{((a.total / m.total) * 100).toFixed(1)}%</strong>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
      <section className="results">
        <div className="between">
          <Tabs
            names={['路径表现', '模型更新', '数据质量', ...(groups.length ? ['分群表现'] : [])]}
            index={tab}
            set={switchTab}
          />
          <div className="row">
            <button onClick={() => go(8, { from, to, action })}>决策差异</button>
            <button onClick={exportRows}>
              <Download size={15} />
              导出明细
            </button>
          </div>
        </div>
        {tab === 1 && s.login1772 && (
          <p>1772 · 72 小时登录模型跨轮次共享。路径表现及明细仅统计当前绑定。</p>
        )}
        {tab === 1 && !s.login1772 && s.models.some((m) => m.inherited) && (
          <p>累计样本包含兼容轮次的训练记录。路径表现和明细仅统计当前轮次。</p>
        )}
        {tab === 1 && p.warmStart && (
          <p>
            智能冷启动 ·{' '}
            {b.warmStart
              ? b.warmStart.name +
                '（' +
                b.warmStart.policy +
                '） · ' +
                (b.warmStart.kind === 'contextual' ? '个性化历史' : '全局路径历史') +
                ' · 来源样本不计入本策略的累计样本、转化率或预警。'
              : '本轮没有引入其他画布的历史。'}
          </p>
        )}
        {tab === 1 && !s.login1772 && isLearningMode(p.algorithm) && (
          <p>
            {p.learning === 'recent' ? '近期优先' : '累计学习'}
            {b.learningEpoch && ' · 学习起点 V' + b.learningEpoch}
            {b.learningChange &&
              ' · ' +
                (b.learningChange.action === 'reset' ? '本轮重新学习' : '已恢复历史') +
                ' · ' +
                b.learningChange.reason}
          </p>
        )}
        {tab === 0 &&
          m.payGuard &&
          p.revenue?.payGuard &&
          (action ? (
            <p>付费率约束按全部合格路径的分流组合评估。切换到全部路径可查看达标情况。</p>
          ) : (
            <GuardReport
              guard={p.revenue.payGuard}
              incremental={!!p.revenue.uplift}
              m={m.payGuard}
              state={s.models.at(-1)?.payCorrection}
              now={s.now}
            />
          ))}
        {tab === 0 && p.revenue?.uplift && (
          <div>
            <strong>{upliftLabel(p.revenue.uplift)}</strong>
            <p>
              当前筛选中有 {count(m.rows.filter((d) => d.eval.uplift?.exploring).length)} 条随机探索。
              在决策详情可查看各路径相对不触达的预计增量。实际增量请用独立随机对照组验证。
            </p>
            {p.revenue.uplift.v250 &&
              (p.revenue.uplift.v250.explain ? (
                <V250Diagnostics rows={m.rows} />
              ) : (
                <small>未开启决策解释，分配概率仍保存在决策详情。</small>
              ))}
          </div>
        )}
        {tab === 0 && m.profit && (
          <div>
            <strong>
              净收益 {money(m.profit.netCents)} · 每次决策 {money(m.profit.perAssignedCents)} · 总成本{' '}
              {money(m.profit.costs.totalCents)}
            </strong>
            <p>{breakdown(m.profit.costs)}</p>
            <p>
              按已结算收入减全部生效决策的已计费用。待确认 {count(m.profit.pending)}{' '}
              条，收入或补贴可能变化。缺少实际补贴时按配置估算。
            </p>
          </div>
        )}
        {tab === 0 && m.revenue && p.revenue && (
          <div>
            <strong>
              已结算总收入 {money(m.revenue.totalCents)} · 付费人均 {money(m.revenue.perPayerCents)} ·
              付费率 {percent(m.mean)}
            </strong>
            <p>
              按决策累计支付金额。{count(m.revenue.capped)} 条超过训练上限 {money(p.revenue.capCents)}
              ，报表保留全额。人均收入按已结算决策计算，未扣除渠道成本。
              {m.revenue.excessCents > 0 &&
                '超出训练上限的部分共 ' +
                  money(m.revenue.excessCents) +
                  '，占收入 ' +
                  percent(m.revenue.excessCents / m.revenue.totalCents) +
                  '。'}
            </p>
          </div>
        )}
        {tab === 0 && hasDifferentWindows(p) && (
          <p>
            各路径的归因时长不同，平均奖励只计已结算样本。比较同批用户时，请等所有路径到期。奖励差异不等于渠道带来的增量。
          </p>
        )}
        {tab === 0 && m.execution.tracked > 0 && (
          <p>
            按回执归因 {count(m.execution.tracked)} 人 · 已确认 {count(m.execution.confirmed)} ·
            失败或拦截 {count(m.execution.failed)} · 待回执 {count(m.execution.pending)}
            。平均奖励仅统计已结算样本。
          </p>
        )}
        {tab === 0 && m.touches && (
          <div>
            <strong>
              多触点上下文 · {count(m.touches.history)} 人有历史触达，其中{' '}
              {count(m.touches.crossChannel)} 人有多个渠道
            </strong>
            <p>
              按决策统计 · 编号关联 {count(m.touches.direct)} · 唯一窗口 {count(m.touches.unique)} ·
              最后触达推断 {count(m.touches.last)} · 辅助触达 {count(m.touches.assisted)} · 归属待核对{' '}
              {count(m.touches.unresolved)}
            </p>
            <p>
              含观察中的匹配结果。辅助触达和归属待核对的决策不参与训练。最后触达时间只能用于推断转化来源。
            </p>
          </div>
        )}
        {tab === 0 ? (
          <Table
            heads={[
              '路径名称',
              '分配人数',
              '分配占比',
              '已结算样本',
              '已转化',
              p.revenue ? '付费率' : '平均奖励',
              ...(p.revenue ? ['收入 / 结算人均'] : []),
              ...(m.profit ? ['总成本', '净收益 / 决策均值'] : []),
              '操作',
            ]}
          >
            {lines.map((a) => {
              const Icon =
                (
                  {
                    push: Bell,
                    push_reward: Gift,
                    sms: MessageSquareText,
                    no_action: BellOff,
                    webhook: Webhook,
                    email: Mail,
                    in_app: AppWindow,
                  } as Record<string, typeof Bell>
                )[a.id] ?? Route
              return (
                <tr key={a.id}>
                  <td>
                    <span className="row">
                      <span className="badge">
                        <Icon size={16} />
                      </span>
                      {a.name}
                    </span>
                    {!(p.audienceSync && a.id === 'no_action') && (
                      <small>
                        {a.attributionFrom && a.attributionFrom !== 'decision'
                          ? anchorNames[a.attributionFrom] + '后 '
                          : ''}
                        归因 {windowHours(p, a.id)} 小时
                      </small>
                    )}
                  </td>
                  <td>
                    {count(a.total)}
                    {a.execution.tracked > 0 && (
                      <div>
                        <small>
                          执行成功 {percent(a.execution.rate)} · 待回执 {a.execution.pending} ·
                          失败或拦截 {a.execution.failed}
                          {a.execution.meanDelayMs !== null &&
                            ' · 平均延迟 ' + (a.execution.meanDelayMs / hour).toFixed(2) + ' 小时'}
                        </small>
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="row">
                      <div className="bar">
                        <i
                          style={{
                            background: colors[a.i],
                            width: (a.total / (m.total || 1)) * 100 + '%',
                          }}
                        />
                      </div>
                      {percent(m.total ? a.total / m.total : null)}
                    </div>
                  </td>
                  <td>{count(a.settled)}</td>
                  <td>{count(a.success)}</td>
                  <td>
                    <b>{percent(a.mean)}</b>
                  </td>
                  {a.revenue && (
                    <td>
                      {money(a.revenue.totalCents)}
                      <small>
                        人均 {money(a.revenue.perSettledCents)} · 付费人均{' '}
                        {money(a.revenue.perPayerCents)}
                      </small>
                      {a.revenue.excessCents > 0 && (
                        <small>
                          超出训练上限的金额占比 {percent(a.revenue.excessCents / a.revenue.totalCents)}
                        </small>
                      )}
                    </td>
                  )}
                  {a.profit && (
                    <>
                      <td>
                        {money(a.profit.costs.totalCents)}
                        <small>{breakdown(a.profit.costs)}</small>
                      </td>
                      <td>
                        <b>{money(a.profit.netCents)}</b>
                        <small>
                          每次 {money(a.profit.perAssignedCents)} · 待确认 {a.profit.pending}
                        </small>
                      </td>
                    </>
                  )}
                  <td>
                    <button className="text" onClick={() => open({ action: a.id })}>
                      查看记录
                    </button>
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : tab === 3 ? (
          <div className="stack">
            <div className="row">
              <Select
                label="分群特征"
                value={group}
                onChange={setGroup}
                options={Object.fromEntries(groups.map((f) => [f.name, f.name]))}
              />
              <p>按决策时的特征快照分组，比例为组内实际分配占比。</p>
            </div>
            <Table heads={['特征值', '人数', ...lines.map((a) => a.name)]}>
              {[...cohorts]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([name, counts]) => {
                  const n = counts.reduce((sum, x) => sum + x, 0)
                  return (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>{n}</td>
                      {lines.map((a) => (
                        <td key={a.id}>
                          <div className="row">
                            <div className="bar">
                              <i
                                style={{ width: (counts[a.i] / n) * 100 + '%', background: colors[a.i] }}
                              />
                            </div>
                            {percent(counts[a.i] / n)}
                          </div>
                        </td>
                      ))}
                    </tr>
                  )
                })}
            </Table>
            {!m.total && <Empty />}
          </div>
        ) : tab === 1 ? (
          s.models.length ? (
            <Table heads={['模型版本', '发布时间', '父版本', '累计样本', '算法', '参数']}>
              {s.models
                .slice()
                .reverse()
                .map((v) => (
                  <tr key={v.id}>
                    <td>
                      <Tag>{v.id}</Tag>
                    </td>
                    <td>{format(v.at)}</td>
                    <td>{v.parent}</td>
                    <td>
                      {v.n}
                      {!!v.inherited && <small>（含历史 {v.inherited}）</small>}
                      {v.history250 && (
                        <>
                          {v.history250.thirtyN != null && p.revenue?.uplift?.v250?.longTerm && (
                            <small>本策略已满 30 天的净收益标签 {count(v.history250.thirtyN)} 条</small>
                          )}
                          {p.revenue?.uplift?.v250?.longTerm && (
                            <small>
                              本策略已满 90 天的净收益标签 {count(v.history250.maturedN)} 条
                              {v.history250.automaticN != null &&
                                '，其中自动计算 ' + count(v.history250.automaticN) + ' 条'}
                            </small>
                          )}
                          {v.history250.reconciledN != null && (
                            <small>
                              短期样本已对账 {count(v.history250.reconciledN)} 条，训练时扣减{' '}
                              {money(v.history250.deductedCents)}（退款、履约及其他费用）
                            </small>
                          )}
                          {(v.history250.donorId || !!v.history250.autoSources?.length) && (
                            <small>
                              {v.history250.donorId
                                ? '跨画布来源 ' + v.history250.donorId
                                : '自动选取来源 ' + v.history250.autoSources?.join('、')}{' '}
                              · 可用 {count(v.history250.donorN)} 条
                              {p.revenue?.uplift?.v250?.longTerm &&
                                '，含成熟标签 ' + count(v.history250.donorMaturedN) + ' 条'}
                            </small>
                          )}
                          {!!v.history250.rejectedSources?.length && (
                            <small>未采用来源 {v.history250.rejectedSources.join('、')}</small>
                          )}
                        </>
                      )}
                      {v.warm && (
                        <small>
                          {
                            {
                              prior: '历史预热',
                              blend: '联合学习',
                              local: '仅本策略',
                              withdrawn: '来源样本不足',
                            }[v.warm.stage]
                          }{' '}
                          · 外部等效样本 {v.warm.weight.toFixed(1)}
                        </small>
                      )}
                      {v.decay && (
                        <small>
                          总权重 {v.decay.weight.toFixed(2)} · 历史占比{' '}
                          {percent(v.decay.weight ? v.decay.inheritedWeight / v.decay.weight : null)}
                        </small>
                      )}
                    </td>
                    <td>
                      {p.experiment?.uplift
                        ? 'Uplift 增量建模'
                        : p.revenue?.uplift?.v250
                          ? jointVersion(p.revenue.uplift.v250) + ' 联合决策'
                          : p.revenue?.uplift
                            ? '因果增量决策'
                            : algos[p.algorithm]}
                    </td>
                    <td>
                      <details>
                        <summary>查看参数</summary>
                        {v.decay && (
                          <p>
                            常规半衰期 {v.decay.halfLifeDays} 天 · 衰减基准 {format(v.decay.cutoff)}
                            （北京时间）
                            {v.decay.periods?.map((period) => (
                              <small key={period.signal}>
                                半衰期 3.5 天 · 成熟时间 {format(period.from)} 至{' '}
                                {format(decayEnd(period))} · {period.reason ?? '计划区间'}
                              </small>
                            ))}
                          </p>
                        )}
                        <pre>
                          {JSON.stringify(
                            v.valueModel ?? v.conversionUplift ?? v.uplift ?? v.params,
                            null,
                            2,
                          )}
                        </pre>
                        {v.spend && (
                          <>
                            <strong>付费后金额模型</strong>
                            <pre>{JSON.stringify(v.spend.params, null, 2)}</pre>
                          </>
                        )}
                        {v.touchStats && (
                          <p>已学习 {count(Object.keys(v.touchStats).length)} 个路径与触达历史组合</p>
                        )}
                        {v.encoding && Object.keys(v.encoding.scales).length > 0 && (
                          <>
                            <strong>特征缩放</strong>
                            <pre>{JSON.stringify(v.encoding.scales, null, 2)}</pre>
                          </>
                        )}
                      </details>
                    </td>
                  </tr>
                ))}
            </Table>
          ) : (
            <Empty
              text={
                p.algorithm === 'llm'
                  ? 'LLM 决策参与奖励结算，不训练外部模型'
                  : p.algorithm === 'random'
                    ? '均匀随机不训练参数'
                    : '暂无模型更新，等待首批样本结算'
              }
            />
          )
        ) : (
          <div className="inner row">
            <p>
              已生成 {m.generated} 人　回写未确认 {m.unconfirmed} 人　逐项成功率 {percent(m.successRate)}
              　已接收至分群可见均值 {m.visibleDelay === null ? '暂无数据' : m.visibleDelay + ' ms'}
              {p.mode === 'batch' && '　预计算缺失或过期率 ' + percent(m.missingRate)}
            </p>
            <div style={{ width: '100%' }} />
            预计算 {m.predicted} 人　请求 {m.requested} 人　未命中 {m.missed} 人　待补数据 {m.waiting} 人{' '}
            <button onClick={() => open({ status: '待补数据' })}>查看缺口</button>
            <button onClick={() => open({ status: '异常' })}>异常记录</button>
          </div>
        )}
        <p className="note">
          <Info size={14} />
          有效决策和路径占比只统计回写已确认的玩家。平均奖励只统计已结算样本。
          {p.experiment ? '实验增量见「自动实验」。' : '实验增量请在 Hermes 查看。'}
        </p>
      </section>
    </div>
  )
}
