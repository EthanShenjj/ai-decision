import { useState } from 'react'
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
import { algos, dateKey, day, percent, format, reward } from '@/lib/domain'
import { ExampleSwitch } from './path-modes'
import { modeNames } from '@/lib/paths'
import { metrics } from '@/lib/metrics'
import { colors, count, csv, download, Empty, Select, Table, Tabs, Tag, type Props } from './ui'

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
  const [kind, set] = useState<'mean' | 'total' | 'success' | 'split'>(global ? 'split' : 'mean'),
    [hover, point] = useState(-1)
  const points = m.series.filter((d) => d[kind] != null),
    values = points.map((d) => (kind === 'split' ? d.total : d[kind]!))
  const step =
    kind === 'mean' ? 0.1 : Math.max(1, Math.pow(10, Math.floor(Math.log10(Math.max(...values, 1) / 4))))
  const peak = Math.max(step * 4, Math.ceil(Math.max(...values) / (4 * step)) * 4 * step)
  const path = curve(values, peak, 600, 200)
  const label = (n: number) => (kind === 'mean' ? Math.round(n * 100) + '%' : count(n))
  const x = (i: number) => (values.length === 1 ? 50 : (i * 100) / (values.length - 1))
  return (
    <section className="chart">
      <div className="between">
        <h2>模型表现趋势</h2>
        <Select
          label="趋势指标"
          value={kind}
          options={{ mean: '平均奖励', total: '有效决策', success: '已转化', split: '路径分配比例' }}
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
              <span>{label((i * peak) / 4)}</span>
            </div>
          ))}
          <svg viewBox="0 0 600 200" preserveAspectRatio="none">
            <defs>
              <linearGradient id="area">
                <stop stopColor="#ffe15b" />
                <stop offset=".48" stopColor="#ff9365" />
                <stop offset="1" stopColor="#8a3a6f" />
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
              aria-label={pt.day + ' ' + (kind === 'mean' ? percent(values[i]) : count(values[i]))}
            >
              <i style={{ bottom: (values[i] / peak) * 100 + '%' }} />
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
              {points[hover].day}　{kind === 'mean' ? percent(values[hover]) : count(values[hover])}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
export default function Analytics({ s, b, select, go }: Props) {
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
      filter: { settled: true },
    },
    {
      title: '已转化',
      value: count(m.success),
      hint: '目标事件 ' + p.event,
      filter: { status: '已转化' },
    },
    {
      title: '平均奖励',
      value: percent(m.mean),
      hint: count(m.success) + ' / ' + count(m.settled) + ' 已结算',
      filter: { settled: true },
    },
  ] as const
  function exportRows() {
    download(
      '决策样本',
      csv([
        [
          'decision_id',
          'player_key',
          'action_id',
          'route',
          'algorithm',
          'activated_at_UTC+8',
          'model',
          'reward',
        ],
        ...m.rows.map((d) => [
          d.id,
          d.player,
          d.eval.action,
          d.route,
          p.algorithm,
          format(d.at),
          d.eval.model,
          reward(d),
        ]),
      ]),
    )
  }
  let offset = 0
  const lines = m.actions.filter((a) => !action || a.id === action)
  return (
    <div className="stack dashboard">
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
          global={p.algorithm === 'thompson'}
          m={m}
          open={(d, metric, a) =>
            open({
              from: d,
              to: d,
              settled: metric === 'mean',
              status: metric === 'success' ? '已转化' : '',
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
          <button onClick={exportRows}>
            <Download size={15} />
            导出明细
          </button>
        </div>
        {tab === 1 && s.login1772 && (
          <p>1772 · 72 小时登录模型跨轮次共享。路径表现及明细仅统计当前绑定。</p>
        )}
        {tab === 0 ? (
          <Table
            heads={['路径名称', '分配人数', '分配占比', '已结算样本', '已转化', '平均奖励', '操作']}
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
                  </td>
                  <td>{count(a.total)}</td>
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
                    <td>{v.n}</td>
                    <td>{algos[p.algorithm]}</td>
                    <td>
                      <details>
                        <summary>查看参数</summary>
                        <pre>{JSON.stringify(v.params, null, 2)}</pre>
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
            <button onClick={() => go(3, { status: '异常' })}>异常记录</button>
          </div>
        )}
        <p className="note">
          <Info size={14} />
          有效决策和路径占比只统计回写已确认的玩家。平均奖励只统计已结算样本。实验增量请在 Hermes 查看。
        </p>
      </section>
    </div>
  )
}
