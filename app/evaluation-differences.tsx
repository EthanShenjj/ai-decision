'use client'

import { useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight, Download } from 'lucide-react'
import original from '../docs/coffeebar-differences.json'
import {
  actions,
  actionNames,
  categories,
  category,
  differenceRows,
  eligiblePool,
  movements,
  summarize,
  type DifferenceArchive,
  type Movement,
} from '../lib/decision-differences'
import type { EvaluationRun } from '../lib/evaluation'
import { planSamples } from '../lib/evaluation-stats'
import { count, csv, download, Table } from './ui'
import './evaluation-differences.css'

type Props = {
  run?: EvaluationRun
  primary?: number
  reference?: number
  cohort?: DifferenceArchive
  cohortModel?: string
  onLongTerm?: (stage: string) => void
}
type Ledger = ReturnType<typeof summarize>
type Source = { archive: DifferenceArchive; name: string; model?: string; refunds: boolean }
const label = (stage: string) => stage || '全部会员'
const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '')
const cash = (n: number, signed = false, digits = 2) =>
  (signed ? sign(n) : n < 0 ? '−' : '') +
  '¥' +
  (Math.abs(n) / 100).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
const ratio = (n: number, d: number, signed = false) =>
  d > 0 ? (signed ? sign(n) : '') + ((100 * (signed ? Math.abs(n) : n)) / d).toFixed(2) + '%' : '—'
const tone = (n: number) => (n > 0 ? 'dv-up' : n < 0 ? 'dv-down' : '')
const path = (r: Pick<Movement, 'from' | 'to'>) => actionNames[r.from] + ' → ' + actionNames[r.to]
const rank = (a: Movement, b: Movement) => summarize([b]).net - summarize([a]).net || b.n - a.n
const pairedName = 'M001 · 原版 20,000 人'
const available: Record<string, string> = {
  menu: 'Push 已授权',
  member: '邮件已授权',
  cart: '未付款购物车且 Push 已授权',
  gift: '短信已授权',
  no_action: '无渠道要求',
}

export default function Differences(props: Props) {
  const { run, cohort } = props
  if (run?.kind === 'import')
    return (
      <section className="dv">
        <h2>当前实验没有同人双算记录</h2>
        <p>
          自有实验每人只记录分配到的一组。另一策略会做什么、未执行路径会赚多少均不可观测。请在实验结果中按原始分组比较人均净收益与置信区间。
        </p>
        <Table heads={['原始分组', '入组人数', '付费率', '人均净收益']}>
          {run.arms.map((a) => (
            <tr key={a.id}>
              <td>{a.name}</td>
              <td>{count(a.n)}</td>
              <td>{ratio(a.paid, a.n)}</td>
              <td>{a.n ? cash(a.sum / a.n, false, 3) : '—'}</td>
            </tr>
          ))}
        </Table>
      </section>
    )
  const key = [
    run?.name,
    run?.seed,
    run?.arms.map((a) => a.id).join(),
    run?.simulation?.rounds,
    run?.simulation?.differences?.n,
    cohort?.seed,
    props.primary,
    props.reference,
  ].join('|')
  return <Replay key={key} {...props} />
}

function Replay({ run, cohort, cohortModel, primary = 0, reference = 1, onLongTerm }: Props) {
  const current = run?.simulation?.differences
  const sources: Record<string, Source> = {
    ...(current && { current: { archive: current, name: '当前模拟 · ' + run!.name, refunds: false } }),
    ...(cohort?.n && {
      cohort: {
        archive: cohort,
        name: '长期模拟 · 首轮 ' + count(cohort.n) + ' 人',
        refunds: true,
        model: cohortModel,
      },
    }),
    original: {
      archive: original,
      name: pairedName,
      model: 'M001',
      refunds: false,
    },
  }
  const [id, pick] = useState(current ? 'current' : cohort?.n ? 'cohort' : 'original')
  const source = sources[id]
  const a = id === 'current' ? primary : 0
  const b = id === 'current' ? reference : 1
  return (
    <div className="dv">
      <div className="dv-line">
        <label>
          回放数据
          <select aria-label="回放数据" value={id} onChange={(e) => pick(e.target.value)}>
            {Object.entries(sources).map(([k, v]) => (
              <option key={k} value={k}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <small>
          纯合成 · 同人回放 · 首次决策后 72 小时 · {source.archive.rounds} 轮 · 种子{' '}
          {source.archive.seed}
          {source.model && ' · 模型 ' + source.model}
        </small>
      </div>
      {run && !current && (
        <small>
          当前实验的历史归档没有逐人动作矩阵。下方使用所选的独立模拟数据，可新建实验查看该次回放。
        </small>
      )}
      <Comparison key={id} source={source} primary={a} reference={b} onLongTerm={onLongTerm} />
    </div>
  )
}

function Comparison({
  source,
  primary,
  reference,
  onLongTerm,
}: {
  source: Source
  primary: number
  reference: number
  onLongTerm?: Props['onLongTerm']
}) {
  const { archive } = source
  const { arms } = archive
  const [[a, b], setPair] = useState([primary, reference])
  const [stage, filter] = useState('')
  const [selection, select] = useState<{ from: string; to: string }>()
  const [sort, setSort] = useState('desc')
  const [metric, setMetric] = useState<keyof Pick<Ledger, 'n' | 'gross' | 'cost' | 'net'>>('n')
  const detail = useRef<HTMLElement>(null)
  const all = movements(archive, a, b)
  const rows = all.filter((r) => !stage || r.stage === stage)
  const stats = summarize(rows)
  const changes = rows.filter((r) => r.from !== r.to).sort(rank)
  const selected = selection || changes[0] || rows[0]
  const cell = (from: string, to: string) => rows.filter((r) => r.from === from && r.to === to)
  const selectedRows = cell(selected.from, selected.to)
  const stageRows = archive.stages.map(({ name }) => ({
    name,
    ...summarize(all.filter((r) => r.stage === name)),
  }))
  stageRows.sort((x, y) => (sort === 'n' ? y.n - x.n : sort === 'asc' ? x.net - y.net : y.net - x.net))
  const maxNet = Math.max(1, ...stageRows.map((s) => Math.abs(s.net)))
  const total = summarize(all)
  const best = changes[0],
    worst = changes.at(-1)
  const maxCell = Math.max(
    1,
    ...actions.flatMap((x) => actions.map((y) => Math.abs(summarize(cell(x, y))[metric]))),
  )
  function changePair(x: number, y: number) {
    setPair([x, y])
    select(undefined)
  }
  function focus(stage: string, move?: Pick<Movement, 'from' | 'to'>, jump = false) {
    filter(stage)
    select(move)
    if (jump) detail.current?.focus()
  }
  function exportRows(data: Movement[], name: string) {
    download(
      'CoffeeBar-' + name + '-' + label(stage) + '-' + arms[a].id + '-vs-' + arms[b].id,
      csv(differenceRows(archive, a, b, data, source.name)),
    )
  }
  const options = arms.map(({ id, name }, i) => (
    <option key={id} value={i}>
      {name}
    </option>
  ))
  return (
    <>
      <div className="dv-line">
        <label>
          评估策略
          <select
            aria-label="评估策略"
            value={a}
            onChange={(e) => changePair(+e.target.value, +e.target.value === b ? a : b)}
          >
            {options}
          </select>
        </label>
        <button onClick={() => changePair(b, a)} aria-label="交换评估与参照策略">
          <ArrowLeftRight />
          交换
        </button>
        <label>
          参照策略
          <select
            aria-label="参照策略"
            value={b}
            onChange={(e) => changePair(+e.target.value === a ? b : a, +e.target.value)}
          >
            {options}
          </select>
        </label>
        <label>
          入组阶段
          <select aria-label="入组阶段" value={stage} onChange={(e) => focus(e.target.value)}>
            <option value="">全部会员</option>
            {archive.stages.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => exportRows(rows, '决策差异')}>
          <Download />
          导出汇总
        </button>
      </div>
      <small>
        {label(stage)} · {count(stats.n)} 人均有两侧记录，覆盖
        100%。每人只计首次决策，差值为评估减参照。合成差额不能证明线上增量。
      </small>
      <Overview s={stats} refunds={source.refunds} rows={rows} />
      <section>
        <div className="dv-head">
          <h3>哪些会员贡献了差异</h3>
          <select aria-label="分群排序" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="desc">正贡献优先</option>
            <option value="asc">负贡献优先</option>
            <option value="n">人数优先</option>
          </select>
        </div>
        <p>各行按入组前的会员阶段划分，合计 {count(total.n)} 人。选择阶段可筛选上方汇总和下方矩阵。</p>
        <Table
          heads={[
            '入组阶段',
            '人数',
            '动作变化',
            '变化率',
            '净收益差',
            ...(total.net > 0 ? ['贡献率'] : []),
            '人均净差',
          ]}
        >
          {[{ name: '', ...total }, ...stageRows].map((s) => (
            <tr key={s.name} className={s.name === stage ? 'dv-active' : ''}>
              <td>
                <button
                  className="dv-link"
                  aria-pressed={s.name === stage}
                  onClick={() => focus(s.name)}
                >
                  {label(s.name)}
                </button>
              </td>
              <td>{count(s.n)}</td>
              <td>{count(s.changed)}</td>
              <td>{ratio(s.changed, s.n)}</td>
              <td className={tone(s.net)}>
                {s.name && (
                  <span className="dv-bar">
                    <i style={{ width: (Math.abs(s.net) / maxNet) * 100 + '%' }} />
                  </span>
                )}
                {cash(s.net, true)}
              </td>
              {total.net > 0 && <td>{ratio(s.net, total.net, true)}</td>}
              <td>{cash(s.net / s.n, true, 3)}</td>
            </tr>
          ))}
        </Table>
      </section>
      <section>
        <div className="dv-head">
          <h3>动作变化 · {label(stage)}</h3>
          <select
            value={metric}
            onChange={(e) => setMetric(e.target.value as typeof metric)}
            aria-label="矩阵指标"
          >
            <option value="n">人数</option>
            <option value="gross">实收差</option>
            <option value="cost">成本差</option>
            <option value="net">净收益差</option>
          </select>
        </div>
        <p>
          行是{arms[b].name}，列是{arms[a].name}
          。点击有人的格子查看明细。对角线为同人同动作，共用同一模拟结果。
        </p>
        <div className="dv-grid">
          <Table heads={['参照 ↓  /  评估 →', ...actions.map((id) => actionNames[id])]}>
            {actions.map((from) => (
              <tr key={from}>
                <td>{actionNames[from]}</td>
                {actions.map((to) => {
                  const result = summarize(cell(from, to))
                  const value = result[metric]
                  const text = metric === 'n' ? count(value) : cash(value, true)
                  const color =
                    metric === 'n'
                      ? '139,58,112'
                      : (metric === 'cost' ? -value : value) > 0
                        ? '22,103,73'
                        : '163,44,33'
                  return (
                    <td key={to}>
                      {result.n ? (
                        <button
                          aria-pressed={selected.from === from && selected.to === to}
                          aria-label={path({ from, to }) + ' ' + text}
                          style={{
                            backgroundColor:
                              from === to
                                ? '#f3f3f3'
                                : 'rgba(' +
                                  color +
                                  ',' +
                                  (0.04 + 0.22 * Math.sqrt(Math.abs(value) / maxCell)) +
                                  ')',
                          }}
                          onClick={() => focus(stage, { from, to }, true)}
                        >
                          {text}
                        </button>
                      ) : (
                        <span>—</span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </Table>
        </div>
        <div className="dv-jumps">
          {[
            best && summarize([best]).net > 0 ? best : null,
            worst && summarize([worst]).net < 0 ? worst : null,
          ].map(
            (r, i) =>
              r && (
                <button key={i} onClick={() => focus(r.stage, r, true)}>
                  <small>
                    {i ? '最大损失' : '最大收益'} · {r.stage}
                  </small>
                  <span>
                    {path(r)}{' '}
                    <b className={tone(summarize([r]).net)}>{cash(summarize([r]).net, true)}</b>
                  </span>
                </button>
              ),
          )}
        </div>
        <details>
          <summary>
            {changes.length} 条分群变更明细 · 合计 {cash(stats.net, true)}
          </summary>
          {!!changes.length && (
            <>
              <Table
                heads={['入组阶段', '参照 → 评估', '人数', '付费人数差', '实收差', '成本差', '净收益差']}
              >
                {changes.map((r) => (
                  <tr key={r.stage + path(r)}>
                    <td>{r.stage}</td>
                    <td>
                      <button className="dv-link" onClick={() => focus(r.stage, r, true)}>
                        {path(r)}
                      </button>
                    </td>
                    <DeltaCells s={summarize([r])} />
                  </tr>
                ))}
              </Table>
              <button onClick={() => exportRows(changes, '分群变更')}>
                <Download />
                导出变更明细
              </button>
            </>
          )}
        </details>
      </section>
      <section className="dv-detail" tabIndex={-1} ref={detail}>
        <div className="dv-head">
          <h3>
            {label(stage)} · {path(selected)}
          </h3>
          {!!stage && <button onClick={() => focus('')}>清除阶段筛选</button>}
        </div>
        <Selection
          key={[stage, a, b, path(selected)].join('|')}
          source={source}
          a={a}
          b={b}
          stage={stage}
          rows={selectedRows}
          n={stats.n}
          drill={(r) => focus(r.stage, r)}
          onLongTerm={onLongTerm}
        />
      </section>
    </>
  )
}

function DeltaCells({ s }: { s: Ledger }) {
  return (
    <>
      <td>{count(s.n)}</td>
      <td>{sign(s.paid) + count(Math.abs(s.paid))}</td>
      <td>{cash(s.gross, true)}</td>
      <td>{cash(s.cost, true)}</td>
      <td className={tone(s.net)}>{cash(s.net, true)}</td>
    </>
  )
}

function Overview({ s, refunds, rows }: { s: Ledger; refunds: boolean; rows: Movement[] }) {
  const baseline = s.b.gross - s.b.cost
  return (
    <section>
      <div className="dv-metrics">
        <div>
          <small>入组人数</small>
          <strong>{count(s.n)}</strong>
          <small>相同动作 {count(s.n - s.changed)} 人</small>
        </div>
        <div>
          <small>动作变化率</small>
          <strong>{ratio(s.changed, s.n)}</strong>
          <small>改变 {count(s.changed)} 人</small>
        </div>
        <div>
          <small>人均净收益差</small>
          <strong className={tone(s.net)}>{cash(s.net / s.n, true, 3)}</strong>
          <small>分母含未付费、未触达者</small>
        </div>
        <div>
          <small>总净收益差</small>
          <strong className={tone(s.net)}>{cash(s.net, true)}</strong>
          <small>
            {baseline > 0 ? '较参照 ' + ratio(s.net, baseline, true) : '参照净收益非正，省略比例'}
          </small>
        </div>
      </div>
      <details>
        <summary>
          核对净差 · 实收差 {cash(s.gross, true)} 减去营销成本差 {cash(s.cost, true)}
        </summary>
        <Table heads={['核算项', '参照', '评估', '差值']}>
          {[
            { name: '付费人数', x: s.a.paid, y: s.b.paid, integer: true },
            ...(refunds ? [{ name: '退款', x: s.a.refund, y: s.b.refund }] : []),
            { name: refunds ? '实收（已扣退款）' : '实收', x: s.a.gross, y: s.b.gross },
            { name: '渠道费', x: s.a.cost - s.a.gift - s.a.coupon, y: s.b.cost - s.b.gift - s.b.coupon },
            { name: '券补贴', x: s.a.coupon, y: s.b.coupon },
            { name: '赠品成本', x: s.a.gift, y: s.b.gift },
            { name: '营销成本合计', x: s.a.cost, y: s.b.cost },
            { name: '净收益', x: s.a.gross - s.a.cost, y: baseline },
          ].map(({ name, x, y, integer }) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{integer ? count(y) : cash(y)}</td>
              <td>{integer ? count(x) : cash(x)}</td>
              <td>{integer ? sign(x - y) + count(Math.abs(x - y)) : cash(x - y, true)}</td>
            </tr>
          ))}
        </Table>
        <small>
          付费人数按窗口内实收大于零计。净收益未扣商品等经营成本。
          {refunds ? '按实际计费，未送达也可能收费。' : '此模拟没有退款事件。'}
        </small>
      </details>
      <Table heads={['动作类型', '人数', '付费人数差', '实收差', '成本差', '净收益差']}>
        {categories.map((c) => (
          <tr key={c}>
            <td>{c}</td>
            <DeltaCells s={summarize(rows.filter((r) => category(r) === c))} />
          </tr>
        ))}
      </Table>
      <p>
        评估策略有 {count(s.forced + s.skip)} 人未触达。其中 {count(s.forced)} 人没有可用渠道，
        {count(s.skip)} 人有渠道可用但策略选择不发。
      </p>
    </section>
  )
}

type DetailProps = {
  source: Source
  a: number
  b: number
  stage: string
  rows: Movement[]
  n: number
  drill: (r: Movement) => void
  onLongTerm?: Props['onLongTerm']
}
function Selection({ source, a, b, stage, rows, n, drill, onLongTerm }: DetailProps) {
  const s = summarize(rows)
  const first = rows.reduce((prev, r) => (r.example.ordinal < prev.example.ordinal ? r : prev))
  const { from, to } = first
  return (
    <>
      <p>
        此格 {count(s.n)} 人，占当前 {count(n)} 人的 {ratio(s.n, n)}。每位格内会员平均净差{' '}
        {cash(s.net / s.n, true, 3)}。
      </p>
      <Table heads={['72 小时结算', '付费人数', '实收', '营销成本', '净收益']}>
        {[
          { title: '参照 · ' + actionNames[from], bill: s.b },
          { title: '评估 · ' + actionNames[to], bill: s.a },
        ].map(({ title, bill }) => (
          <tr key={title}>
            <td>{title}</td>
            <td>{count(bill.paid)}</td>
            <td>{cash(bill.gross)}</td>
            <td>{cash(bill.cost)}</td>
            <td>{cash(bill.gross - bill.cost)}</td>
          </tr>
        ))}
        <tr className="dv-active">
          <td>差值</td>
          <td>{sign(s.paid) + count(Math.abs(s.paid))}</td>
          <td>{cash(s.gross, true)}</td>
          <td>{cash(s.cost, true)}</td>
          <td className={tone(s.net)}>{cash(s.net, true)}</td>
        </tr>
      </Table>
      <small>
        成本差中，渠道费 {cash(s.channel, true)}，赠品 {cash(s.gift, true)}，券 {cash(s.coupon, true)}。
        {s.n < 100 ? '该格人数少，仅作为复查线索。' : ''}
      </small>
      {!stage && (
        <div className="dv-line">
          <small>按入组阶段细看</small>
          {rows
            .slice()
            .sort(rank)
            .map((r) => (
              <button key={r.stage} onClick={() => drill(r)}>
                {r.stage} · {count(r.n)} 人 · {cash(summarize([r]).net, true)}
              </button>
            ))}
        </div>
      )}
      <Example sample={first.example} source={source} a={a} b={b} />
      {from !== to && <Draft source={source} stage={stage} from={from} to={to} />}
      {onLongTerm && (
        <div className="dv-line">
          <button onClick={() => onLongTerm(stage)}>
            查看 90 天价值
            <ArrowRight />
          </button>
          <small>仅带入「{label(stage)}」，在长期实验中重新取两组全体会员，不按事后动作选人。</small>
        </div>
      )}
    </>
  )
}

const rule: Record<string, string> = {
  cart: '有未付款购物车且 Push 已授权，优先发提醒。',
  gift: '未命中加购提醒，距上次购买至少 21 天且短信已授权。',
  member: '未命中加购或沉默召回，会员进度至少 85% 且邮件已授权。',
  menu: '未命中优先条款，按 Push 授权发送新品推送。',
  no_action: '未命中可用的规则条款，选择不发。',
}
function decisionReason(
  arm: string,
  outcome: Movement['example']['outcomes'][number],
  sample: Movement['example'],
) {
  if (sample.candidates.length === 1) return '没有可用渠道，仅剩不触达。'
  if (arm === 'rules') return rule[outcome.action]
  if (arm === 'none') return '本策略固定不触达。'
  if (arm === 'random') return '在有资格的动作中均匀随机选择。'
  if (arm === 'stage') return '在相同阶段、符合资格的动作中，选择训练集人均净收益最高的一项。'
  if (arm === 'fine')
    return '按入组阶段和行为查训练集人均净收益。某个动作细分样本不足 100 人时，改用该阶段的估值。'
  if (outcome.exploring) return '记录显示本次进行了显式探索。'
  if ((arm === 'uplift' || arm === 'explore10') && sample.uplift?.length) {
    if (outcome.action !== 'no_action') return '选择预计增量净收益最高的正收益动作。'
    if (sample.uplift.every((s) => s.effectCents == null))
      return '各候选的有效对照或处理样本不足，选择不发。'
    return '有渠道可用，达到样本门槛的候选均无正的预计增量净收益，选择不发。'
  }
  return outcome.action === 'no_action' ? '有可用渠道，策略选择不发。' : ''
}
const fields: Record<string, string> = {
  days: '距上次购买（天）',
  orders: '历史订单',
  progress: '会员进度（%）',
  cart: '加购未付',
  push: 'Push 授权',
  sms: '短信授权',
  email: '邮件授权',
  views: '30 天菜单浏览',
  coupon: '90 天券点击率（%）',
  engagement: '30 天内容互动率（%）',
}
function Example({
  source,
  a,
  b,
  sample,
}: {
  source: Source
  a: number
  b: number
  sample: Movement['example']
}) {
  const { profile, candidates, segment, id, seed } = sample
  const pair = [b, a]
  const excluded = actions.filter((id) => !candidates.includes(id))
  const arms = source.archive.arms
  return (
    <details className="dv-example" open>
      <summary>
        首条回放 · {id} · {segment}
      </summary>
      <small>
        按生成顺序取格内第一人，与支付结果无关。{seed !== undefined ? '决策种子 ' + seed + '。' : ''}
        {sample.trialSeed !== undefined && '本轮模拟种子 ' + sample.trialSeed + '。'}
      </small>
      {profile && (
        <p>
          {Object.keys(fields)
            .filter((f) => profile[f] != null)
            .map(
              (f) =>
                fields[f] +
                ' ' +
                (['cart', 'push', 'sms', 'email'].includes(f)
                  ? +profile[f]
                    ? '是'
                    : '否'
                  : profile[f]),
            )
            .join('　')}
        </p>
      )}
      <p>可选动作　{candidates.map((id) => actionNames[id]).join('、')}</p>
      {excluded.length > 0 && (
        <small>
          排除　{excluded.map((id) => actionNames[id] + '（需' + available[id] + '）').join('、')}
        </small>
      )}
      {pair.map((i) => {
        const arm = arms[i],
          result = sample.outcomes[i],
          scores = sample.scores?.[arm.id]
        const title = (i === a ? '评估' : '参照') + ' · ' + arm.name + ' → ' + actionNames[result.action]
        const reason = decisionReason(arm.id, result, sample)
        const uplift = arm.id === 'uplift' || arm.id === 'explore10' ? sample.uplift : undefined
        const byMean = scores?.slice().sort((x, y) => y.net - x.net)
        const byDraw = scores?.slice().sort((x, y) => y.draw - x.draw)
        return (
          <div className="dv-reason" key={arm.id}>
            <b>{title}</b>
            {reason && <p>{reason}</p>}
            {byMean?.length && byDraw?.length ? (
              <>
                <p>
                  {source.model && source.model + ' · '}预计净收益最高的是{actionNames[byMean[0].id]}（
                  {cash(byMean[0].net)}），当次抽样第一为{actionNames[byDraw[0].id]}（
                  {cash(byDraw[0].draw)}）。抽样分以元表示，不代表选中概率。
                </p>
                <Table
                  heads={[
                    '候选动作',
                    '预计实收',
                    '预计成本',
                    '预计净收益',
                    '均值排名',
                    '当次抽样分',
                    '抽样排名',
                  ]}
                >
                  {byDraw.map((score, i) => (
                    <tr key={score.id} className={score.id === result.action ? 'dv-active' : ''}>
                      <td>{actionNames[score.id]}</td>
                      <td>{cash(score.gross)}</td>
                      <td>{cash(score.cost)}</td>
                      <td>{cash(score.net)}</td>
                      <td>{byMean.indexOf(score) + 1}</td>
                      <td>{cash(score.draw)}</td>
                      <td>{i + 1}</td>
                    </tr>
                  ))}
                </Table>
              </>
            ) : uplift?.length ? (
              <Table heads={['候选动作', '有效处理样本', '有效不触达样本', '预计增量净收益']}>
                {uplift.map((s) => (
                  <tr key={s.id} className={s.id === result.action ? 'dv-active' : ''}>
                    <td>{actionNames[s.id]}</td>
                    <td>{count(s.treatedN)}</td>
                    <td>{count(s.controlN)}</td>
                    <td>{s.effectCents == null ? '样本不足' : cash(s.effectCents, true, 3)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              !['random', 'rules', 'none'].includes(arm.id) &&
              candidates.length > 1 && <small>该策略没有留存本次候选估值和抽样排名。</small>
            )}
          </div>
        )
      })}
      <Table
        heads={[
          '模拟结算',
          '送达回执',
          ...(source.refunds ? ['退款'] : []),
          '实收',
          '营销成本',
          '净收益',
        ]}
      >
        {pair.map((i) => {
          const o = sample.outcomes[i]
          return (
            <tr key={i}>
              <td>
                {i === a ? '评估' : '参照'} · {actionNames[o.action]}
              </td>
              <td>{o.action === 'no_action' ? '无需触达' : o.delivery || '未记录'}</td>
              {source.refunds && <td>{o.refundCents != null ? cash(o.refundCents) : '未记录'}</td>}
              <td>{cash(o.grossCents)}</td>
              <td>{cash(o.costCents)}</td>
              <td>{cash(o.grossCents - o.costCents)}</td>
            </tr>
          )
        })}
      </Table>
      <small>模拟无线上回写。未收到回执时不推断送达状态，渠道费以账单为准。</small>
    </details>
  )
}

function Draft({
  source,
  stage,
  from,
  to,
}: {
  source: Source
  stage: string
  from: string
  to: string
}) {
  const canExcludePush = [from, to].every((a) => a !== 'menu' && a !== 'cart')
  const [withoutPush, exclude] = useState(
    canExcludePush &&
      stage === '加购未付' &&
      [from, to].includes('gift') &&
      [from, to].includes('no_action'),
  )
  const [sd, setSd] = useState('')
  const [mde, setMde] = useState('0.20')
  const pool = eligiblePool(source.archive, stage, from, to, withoutPush)
  const conditions = [
    label(stage),
    ...[from, to].filter((a) => a !== 'no_action').map((a) => available[a]),
    ...(withoutPush ? ['无 Push 授权'] : []),
  ].join(' · ')
  const valid = Number.isFinite(+sd) && Number.isFinite(+mde) && +sd > 0 && +mde > 0 && +sd / +mde < 1e7
  const perArm = valid ? planSamples(+sd, +mde, 0.95, 0.8, 1) : null
  const gap = perArm ? Math.max(0, 2 * perArm - pool) : null
  const guards = '撤权率、触达次数、无补贴复购率、营销费用，阈值由运营预先登记'
  const assignment = '新批次按会员 1:1 随机分组，后续营销条件一致，按首次入组统计'
  function exportDraft() {
    download(
      'CoffeeBar-实验草稿-' + from + '-vs-' + to,
      csv([
        ['状态', '草稿，未发布'],
        ['入组前条件', conditions],
        ['参照动作', from, actionNames[from]],
        ['评估动作', to, actionNames[to]],
        ['分组', assignment],
        ['主指标', '90 天人均净收益差（元）'],
        ['护栏', guards],
        ['回放依据', source.name, '种子', source.archive.seed, '轮数', source.archive.rounds],
        ['回放中符合条件人数', pool],
        ['标准差_元', valid ? +sd : '待补'],
        ['最小检测差_元', +mde > 0 ? +mde : '待补'],
        ['双侧置信水平', 0.95],
        ['功效', 0.8],
        ['每组所需人数', perArm ?? '待估'],
        ['按回放规模估算缺口', gap ?? '待估'],
      ]),
    )
  }
  return (
    <details className="dv-draft">
      <summary>生成下一轮实验草稿</summary>
      <p>
        {conditions}。参照组用{actionNames[from]}，评估组用{actionNames[to]}。{assignment}。
      </p>
      {canExcludePush && (
        <label className="dv-check">
          <input type="checkbox" checked={withoutPush} onChange={(e) => exclude(e.target.checked)} />
          只纳入无 Push 授权者
        </label>
      )}
      <p>
        按入组前条件重算，有 {count(pool)} 名模拟会员符合资格，包括未曾走过这条路径的人。该规模仅供参考。
      </p>
      <div className="dv-line">
        <label>
          90 天净收益标准差（元）
          <input
            type="number"
            min="0.01"
            step="0.01"
            placeholder="填写同类历史会员数据"
            value={sd}
            onChange={(e) => setSd(e.target.value)}
          />
        </label>
        <label>
          最小可检测人均净差（元）
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={mde}
            onChange={(e) => setMde(e.target.value)}
          />
        </label>
      </div>
      <p role="status">
        {perArm
          ? '每组至少 ' +
            count(perArm) +
            ' 人，共 ' +
            count(perArm * 2) +
            ' 人。按回放规模还差 ' +
            count(gap!) +
            ' 人。'
          : '请填写有效的 90 天标准差和最小检测差，再计算所需样本与缺口。'}
      </p>
      <small>双侧 95% 置信水平、80% 功效，主指标为 90 天人均净收益差。护栏包括{guards}。</small>
      <button disabled={!pool} onClick={exportDraft}>
        <Download />
        导出实验草稿
      </button>
      <small>仅导出设置供后续复核，不含会员名单，不创建实验或发送消息。</small>
    </details>
  )
}
