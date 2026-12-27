import { useMemo } from 'react'
import coffee from '../examples/coffeebar/policy.json'
import { metrics } from '../lib/metrics'
import type { Evaluation } from '../lib/domain'
import { count, Table, type Filter, type Props } from './ui'

export type ObservationContext = Pick<Props, 'b' | 's' | 'go'> & { filter: Filter }

// A read-only reconstruction on the recorded candidate set. Never rerun a live
// policy, infer missing entitlements, or attach an outcome to an unexecuted path.
function frozenRule(e: Evaluation) {
  const f = e.features
  if (
    !(coffee.features[0].values as string[]).includes(String(f.customer_stage)) ||
    coffee.actions.some((a) => a.condition && typeof f[a.condition] !== 'boolean') ||
    f.cart_allowed !== (f.customer_stage === '加购未付' && f.push_allowed)
  )
    return
  const allowed = coffee.actions.filter((a) => !a.condition || f[a.condition])
  if (
    allowed.some((a) => a.id in e.excluded || !e.scores.some((v) => v.id === a.id)) ||
    e.scores.length !== allowed.length ||
    !allowed.some((a) => a.id === e.action)
  )
    return
  return f.cart_allowed
    ? 'cart'
    : f.customer_stage === '沉默会员' && f.sms_allowed
      ? 'gift'
      : f.customer_stage === '临近升级' && f.email_allowed
        ? 'member'
        : f.push_allowed
          ? 'menu'
          : 'no_action'
}
export default function Observed({
  s,
  b,
  filter,
  go,
  example,
  toggle,
}: ObservationContext & { example: boolean; toggle: () => void }) {
  const { from, to, action } = filter
  const m = useMemo(() => metrics(s, from, to, action), [s, from, to, action])
  const p = b.config
  const comparable =
    p.id === coffee.id &&
    p.point === coffee.point &&
    p.actions.length === coffee.actions.length &&
    coffee.actions.every((a) =>
      p.actions.some((v) => v.id === a.id && v.condition === a.condition && v.name === a.name),
    )
  const paths = new Map<string, number>()
  const label = (id: string) => p.actions.find((v) => v.id === id)?.name ?? id
  let matched = 0,
    changed = 0
  if (comparable)
    for (const d of m.rows) {
      const ref = frozenRule(d.eval)
      if (!ref) continue
      matched++
      if (ref !== d.eval.action) changed++
      const key = label(ref) + ' → ' + label(d.eval.action)
      paths.set(key, (paths.get(key) ?? 0) + 1)
    }
  return (
    <section className="dv">
      <div className="between">
        <h2>
          {p.name} · V{b.version} · {p.run}
        </h2>
        <button onClick={() => go(3, filter)}>查看决策记录</button>
      </div>
      <div>
        <p>
          {s.env === 'test' ? '联调环境' : '模拟数据'} · {from || '开始'} 至 {to || '今天'} ·{' '}
          {action ? label(action) : '全部路径'} · 有效决策 {count(m.total)} 次，涉及{' '}
          {count(new Set(m.rows.map((d) => d.player)).size)} 人
        </p>
        {matched ? (
          <>
            <h3>按决策时的候选动作复算 CoffeeBar 固定规则 R01</h3>
            <p>
              共 {count(matched)} 次可比较，覆盖 {((100 * matched) / m.total).toFixed(1)}%。其中{' '}
              {count(changed)} 次决策不同，变化率 {((100 * changed) / matched).toFixed(1)}%。另有{' '}
              {count(m.total - matched)} 次缺少一致的资格快照。未执行路径的结算不可观测。
            </p>
            <Table heads={['固定规则 → 已选动作', '决策次数']}>
              {[...paths].map(([k, n]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{count(n)}</td>
                </tr>
              ))}
            </Table>
          </>
        ) : (
          <>
            <h3>等待对照数据</h3>
            <p>
              当前范围内缺少可核对的规则和候选动作快照。下表只统计本策略的选择与执行，无法计算另一策略的收益。
            </p>
          </>
        )}
      </div>
      <Table heads={['实际路径', '有效决策', '已结算', '已确认执行', '执行异常', '明细']}>
        {m.actions
          .filter((v) => !action || v.id === action)
          .map((v) => (
            <tr key={v.id}>
              <td>{v.name}</td>
              <td>{count(v.total)}</td>
              <td>{count(v.settled)}</td>
              <td>{v.execution.tracked ? count(v.execution.confirmed) : '未跟踪'}</td>
              <td>{v.execution.tracked ? count(v.execution.failed) : '未跟踪'}</td>
              <td>
                <button className="text" onClick={() => go(3, { ...filter, action: v.id })}>
                  查看
                </button>
              </td>
            </tr>
          ))}
      </Table>
      <div>
        <button onClick={toggle}>{example ? '收起独立模拟' : '查看独立的 CoffeeBar 模拟'}</button>
        <p>模拟使用独立合成会员，与当前策略日志分开计算。</p>
      </div>
    </section>
  )
}
