import { useState } from 'react'
import { ArrowDownToLine, Users, FileSpreadsheet } from 'lucide-react'
import { DomainError, anchorNames } from '@/lib/domain'
import { conditionLabel } from '@/lib/constraints'
import {
  fileLimit,
  populationAdapters,
  sampleLimit,
  templateColumns,
  type Source,
} from '@/lib/agent/populations'
import type { Plan } from '@/lib/agent/plan'
import type { Simulation, Scenario } from '@/lib/agent/simulation'
import { colors, count, csv, download, Modal } from './ui'
import './strategy-simulation.css'

export type Selection = { source: Source; size: number; name: string }
export const sample = (size = 1000): Selection => ({
  source: { kind: 'sample', size },
  size,
  name: '模拟人群',
})
export function PopulationPicker({
  selected,
  initialKind,
  apply,
  close,
}: {
  initialKind: Source['kind']
  selected: Selection
  apply: (value: Selection) => void
  close: () => void
}) {
  const [kind, setKind] = useState(initialKind)
  const [size, setSize] = useState(selected.source.kind === 'sample' ? selected.size : 1000)
  const [content, setContent] = useState(selected.source.kind === 'csv' ? selected.source.text : '')
  const [name, setName] = useState(selected.source.kind === 'csv' ? selected.name : '')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  function confirm() {
    if (kind === 'sample') {
      if (!Number.isInteger(size) || size < 1 || size > sampleLimit)
        return setError('模拟人数应为 1 至 10,000 的整数')
      return apply(sample(size))
    }
    try {
      const source = { kind: 'csv' as const, text: content }
      const { members } = populationAdapters.csv(source)
      apply({ source, size: members.length, name: name || 'CSV 人群' })
    } catch (e) {
      setError(
        e instanceof DomainError ? [e.field, e.code].filter(Boolean).join(' · ') : '无法解析该文件',
      )
    }
  }
  return (
    <Modal title="选择试算人群" close={close}>
      <div className="sim-switch">
        {(['sample', 'csv'] as const).map((k) => (
          <button
            key={k}
            aria-pressed={kind === k}
            onClick={() => {
              setKind(k)
              setError('')
            }}
          >
            {k === 'sample' ? (
              <>
                <Users />
                模拟人群
              </>
            ) : (
              <>
                <FileSpreadsheet />
                上传 CSV
              </>
            )}
          </button>
        ))}
      </div>
      {kind === 'sample' ? (
        <>
          <label>
            模拟人数
            <input
              type="number"
              min={1}
              max={sampleLimit}
              value={size || ''}
              onChange={(e) => setSize(+e.target.value)}
            />
          </label>
          <div className="row">
            {[100, 1000, 5000, 10000].map((n) => (
              <button key={n} onClick={() => setSize(n)}>
                {count(n)} 人
              </button>
            ))}
          </div>
          <small>
            固定生成 0–30 天未登录、A/B 分段、不同付费金额、渠道授权与近 14
            天触达历史。用于验证规则，不代表实际用户分布。
          </small>
        </>
      ) : (
        <>
          <div className="between">
            <label className="button">
              <FileSpreadsheet />
              选择 CSV 文件
              <input
                hidden
                type="file"
                disabled={reading}
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  if (!f) return
                  e.target.value = ''
                  setContent('')
                  setName('')
                  setError('')
                  if (f.size > fileLimit) return setError('文件不能超过 1.5 MB')
                  setReading(true)
                  try {
                    setContent(await f.text())
                    setName(f.name)
                  } catch {
                    setError('读取文件失败')
                  } finally {
                    setReading(false)
                  }
                }}
              />
            </label>
            <button
              className="text"
              onClick={() =>
                download(
                  '策略模拟人群',
                  csv([
                    templateColumns,
                    ['demo_01', 7, 100, 'A', 1, 1, 1, 0, 1, '12;36'],
                    ['demo_02', 3, 0, 'B', 0, 1, 1, 1, 0, ''],
                  ]),
                )
              }
            >
              <ArrowDownToLine />
              下载模板
            </button>
          </div>
          <label>
            {name || '或粘贴 CSV 内容'}
            <textarea
              aria-label="试算 CSV 内容"
              rows={5}
              disabled={reading}
              value={content}
              onChange={(e) => {
                setContent(e.target.value)
                setName('')
                setError('')
              }}
            />
          </label>
          <small>
            UTF-8，最多 5,000 行、1.5 MB。请提供唯一的 player_key、策略字段与各渠道授权列（1 或
            0）。contact_hours_ago 可填 12;36 表示 12 和 36
            小时前各触达一次。空值代表零次，整列缺省则读取当前环境记录。
          </small>
          <small>请使用脱敏标识。试算时明细只提交到当前工作台，不发送到大模型，不保存名单。</small>
        </>
      )}
      {error && (
        <p role="alert" className="sim-error">
          {error}
        </p>
      )}
      <button className="primary" disabled={reading} onClick={confirm}>
        使用该人群
      </button>
    </Modal>
  )
}
const money = (v: number) => '¥' + (v / 100).toFixed(2)
function signed(n: number, format = count) {
  return (n > 0 ? '+' : n < 0 ? '−' : '') + format(Math.abs(n))
}
const exclusions = {
  filtered: '人群过滤',
  frequency: '频控拦截',
  unauthorized: '无渠道授权',
  budgetBlocked: '预算拦截',
  voluntary: '主动不触达',
}
const keys = Object.keys(exclusions) as (keyof typeof exclusions)[]
export function narrative(data: Simulation, label?: string) {
  const a = data.current.totals,
    b = data.baseline?.totals
  const main = keys.slice().sort((i, j) => a[j] - a[i])[0]
  const cost =
    a.covered === a.unpriced && a.covered
      ? '已分配渠道均未定价。'
      : '已定价渠道预计消耗 ' + money(a.spent) + '。'
  const change = (n: number, format = count) =>
    n === 0 ? '不变' : (n > 0 ? '增加' : '减少') + format(Math.abs(n))
  const comparison = b
    ? '与' +
      label +
      '相比，预计覆盖' +
      (a.covered === b.covered ? '人数不变' : change(a.covered - b.covered) + '人') +
      (a.unpriced === a.covered && b.unpriced === b.covered
        ? ''
        : '，已定价消耗' + change(a.spent - b.spent, money)) +
      '。'
    : ''
  return (
    '已试算 ' +
    count(a.input) +
    ' 人，预计覆盖 ' +
    count(a.covered) +
    ' 人。' +
    cost +
    (a.unpriced && a.unpriced !== a.covered ? '另有 ' + count(a.unpriced) + ' 人所在渠道未定价。' : '') +
    comparison +
    (a[main] ? '未覆盖的首要原因是' + exclusions[main] + '（' + count(a[main]) + ' 人）。' : '')
  )
}
function channelMetrics(data: Scenario) {
  return data.channels.map((c) => (
    <div key={c.id} className="sim-channel">
      <div className="between">
        <span>
          {c.name} · {count(c.count)} 人
        </span>
        <strong>{c.unit === null ? '未定价' : money(c.spent) + ' / ' + money(c.budget!)}</strong>
      </div>
      {c.unit !== null && (
        <small>
          单次 {money(c.unit)} · 余额 {money(c.budget! - c.spent)} · {count(c.limited)}{' '}
          人因预算未能参与此渠道
        </small>
      )}
    </div>
  ))
}
function description(p: Plan) {
  const r = p.rules
  const names = { sms: '短信', email: '邮件', push: 'Push', in_app: '站内信', webhook: 'Webhook' }
  return [
    r?.audience.length ? r.audience.map(conditionLabel).join(' 且 ') : '不限人群',
    r?.frequency ? r.frequency.hours + ' 小时内最多 ' + r.frequency.max + ' 次' : '不限次数',
    ...(r?.budgets.map(
      (b) =>
        (names[b.action as keyof typeof names] ?? b.action) +
        ' 每日 ' +
        money(b.dailyCents) +
        '，单次 ' +
        money(b.unitCents),
    ) ?? []),
    p.channels
      .map(
        (id) =>
          names[id] +
          (p.attributionFrom?.[id] ? '（' + anchorNames[p.attributionFrom[id]] + '起算）' : ''),
      )
      .join(' / '),
    p.algorithm === 'thompson' ? '全局流量分配' : '个性化选路（' + p.features.join('、') + '）',
    p.attributionHours
      ? p.event +
        ' · 默认 ' +
        p.hours +
        ' 小时，' +
        Object.entries(p.attributionHours)
          .map(([id, h]) => (names[id as keyof typeof names] ?? '不触达') + ' ' + h + ' 小时')
          .join('、')
      : p.hours + ' 小时内 ' + p.event,
  ].join(' · ')
}
export function SimulationPanel({
  data,
  plan,
  base,
  label,
  source,
}: {
  data: Simulation
  plan: Plan
  base?: Plan
  label?: string
  source: Selection
}) {
  const a = data.current.totals,
    b = data.baseline?.totals
  const ids = [
    ...new Set([...data.current.channels, ...(data.baseline?.channels ?? [])].map((c) => c.id)),
  ]
  const diff = (title: string, v: number, old?: number, format = count) => (
    <div className="sim-line" key={title}>
      <span>{title}</span>
      {old !== undefined && <span>{format(old)}</span>}
      <strong>{format(v)}</strong>
      {old !== undefined && <span>{signed(v - old, format)}</span>}
    </div>
  )
  const costUnknown = a.unpriced > 0 && a.unpriced === a.covered
  return (
    <section className={'sim-report' + (b ? ' comparing' : '')} aria-label="策略模拟结果">
      <div className="between">
        <h3>{b ? '方案对比' : '策略模拟'}</h3>
        <small>
          {source.name} · {count(a.input)} 人
        </small>
      </div>
      <div className="sim-kpis">
        <div>
          <small>预计覆盖人数</small>
          <strong>{count(a.covered)}</strong>
          <small>占输入 {((a.covered / a.input) * 100).toFixed(1)}%</small>
        </div>
        <div>
          <small>预计预算消耗</small>
          <strong>{costUnknown ? '未定价' : money(a.spent)}</strong>
          <small>{a.unpriced ? count(a.unpriced) + ' 人未计价' : '已定价渠道合计'}</small>
        </div>
      </div>
      <div className="sim-bar" aria-hidden>
        {data.current.channels.map((c, i) => (
          <span key={c.id} style={{ width: (c.count / a.input) * 100 + '%', background: colors[i] }} />
        ))}
      </div>
      <div className="sim-legend">
        {data.current.channels.map((c, i) => (
          <span key={c.id}>
            <i style={{ background: colors[i] }} />
            {c.name} {count(c.count)}
          </span>
        ))}
        <span>
          <i />
          未覆盖 {count(a.input - a.covered)}
        </span>
      </div>
      {base && (
        <details>
          <summary>核对两版策略</summary>
          <small>
            {label} · {description(base)}
          </small>
          <small>当前 · {description(plan)}</small>
        </details>
      )}
      <div className="sim-line sim-head">
        <span>人群去向</span>
        {b && <span>{label}</span>}
        <span>当前</span>
        {b && <span>变化</span>}
      </div>
      {diff('输入人数', a.input, b?.input)}
      {keys.map((k) => diff(exclusions[k], a[k], b?.[k]))}
      {diff('预计覆盖', a.covered, b?.covered)}
      <div className="sim-line sim-head">
        <span>渠道分配</span>
        {b && <span>{label}</span>}
        <span>当前</span>
        {b && <span>变化</span>}
      </div>
      {ids.map((id) => {
        const cur = data.current.channels.find((c) => c.id === id),
          old = data.baseline?.channels.find((c) => c.id === id)
        return diff((cur ?? old)!.name, cur?.count ?? 0, b ? (old?.count ?? 0) : undefined)
      })}
      {diff('不触达', a.input - a.covered, b && b.input - b.covered)}
      {!!(a.unpriced || b?.unpriced) && diff('未定价人数', a.unpriced, b?.unpriced)}
      {(!costUnknown || (b && b.unpriced < b.covered)) && diff('已定价消耗', a.spent, b?.spent, money)}
      <div className="sim-channel-list">
        <h3>当前渠道预算</h3>
        {channelMetrics(data.current)}
      </div>
      <small>
        按行顺序分配，使用冷启动模型和固定种子 {data.seed}。频控采用
        {{ generated: '模拟记录', provided: 'CSV 历史', platform: '当前环境记录' }[data.history]}
        。每版独立使用完整日预算，未定价渠道不计入消耗。覆盖指选中触达路径，不保证送达或转化。
      </small>
    </section>
  )
}
