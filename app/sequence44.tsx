import { experimentArms, money, percent } from '@/lib/domain'
import type { center44 } from '@/lib/center44'
import { count, Table, Tag } from './ui'
type Data = ReturnType<typeof center44>
const stages = ['触达顺序', '计划', '已回写', '已发送', '已点击', '待执行', '已抑制']
const drivers = [
  'AI 对照组',
  '发送差（次）',
  '支付差',
  '退款差',
  '成本差',
  '净收益差',
  '每千人增量净收益',
]
const number = (x: number | null) => (x == null ? '—' : count(Math.round(x * 100) / 100))
export function SequencePanel({ v }: { v: Data }) {
  return (
    <div className="stack">
      <div className="between">
        <strong>多步执行与收益拆解</strong>
        <Tag tone={v.ready ? 'green' : 'orange'}>{v.ready ? '已核算' : '等待完整对账'}</Tag>
      </div>
      <Table heads={stages}>
        {v.steps.map((x) => (
          <tr key={x.index}>
            <td>第 {x.index} 次</td>
            {[x.planned, x.accepted, x.sent, x.clicked, x.waiting, x.halted].map((n, i) => (
              <td key={i}>{number(n)}</td>
            ))}
          </tr>
        ))}
      </Table>
      <small>
        待消息回执 {count(v.pending)}{' '}
        条。每人只入组一次，每条已发消息单独计费。点击未覆盖整个观察窗时显示为 —。
      </small>
      <Table heads={drivers}>
        {v.comparisons.map((x) => (
          <tr key={x.against}>
            <td>{experimentArms[x.against]}</td>
            <td>{number(x.contacts)}</td>
            {[x.gross, x.refund, x.cost, x.net, x.perThousand].map((n, i) => (
              <td key={i}>{money(n)}</td>
            ))}
          </tr>
        ))}
      </Table>
      <small>按 AI 组人数折算。支付差扣除退款差和成本差得到净收益差。每千人按实际组均值换算。</small>
      <details className="exp-interim">
        <summary>随机基准与再次触达</summary>
        {[...v.repeat, v.benchmark].map((x, i) => (
          <p key={i}>
            {'index' in x ? '第 ' + x.index + ' 次继续与停止' : '自适应与均匀探测'} · {x.a} 人 / {x.o} 人
            · 人均净收益差 {money(x.delta)} · 95% 区间 {money(x.low)} 至 {money(x.high)}
          </p>
        ))}
        <small>仅比较探测中随机分配的用户。每侧至少 30 人且完成核算后显示近似区间，不用于放量。</small>
      </details>
      <details className="exp-interim">
        <summary>模型验证记录 · {v.model}</summary>
        <p>
          成熟探测 {count(v.trained)} 人，支付 {count(v.payers)} 人。下一批目标 {count(v.threshold)}{' '}
          人。已评估再次触达 {v.continued} 个分层。影子模型 {v.shadow ?? '待训练'}。
        </p>
        {v.heads.map((h, i) => (
          <p key={i}>
            {h.id} · 训练支付 {count(h.support)} 人 · 两阶段收益模型权重 {percent(h.weight)}
          </p>
        ))}
        {v.scorecard.length ? (
          <Table heads={['模型', '影子', '成熟样本', '通过层数', '对人工下界', '状态']}>
            {v.scorecard.map((x, i) => (
              <tr key={i}>
                <td>{x.model}</td>
                <td>{x.shadow ?? '—'}</td>
                <td>{count(x.trained)}</td>
                <td>
                  {x.passed} / {x.total}
                </td>
                <td>{money(x.lower)}</td>
                <td>{x.state}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <p>等待学习任务完成。</p>
        )}
        <small>有影子版本时展示它的留出验证结果。下界取已评估分层中的最低值，仅供筛选。</small>
      </details>
    </div>
  )
}
export function rows44(v: Data) {
  return [
    ['V4.4 多步执行与收益拆解'],
    stages,
    ...v.steps.map((x) => [x.index, x.planned, x.accepted, x.sent, x.clicked, x.waiting, x.halted]),
    ['按 AI 组人数折算，金额单位为分'],
    drivers,
    ...v.comparisons.map((x) => [
      experimentArms[x.against],
      x.contacts,
      x.gross,
      x.refund,
      x.cost,
      x.net,
      x.perThousand,
    ]),
    ['探测随机比较', '实验人数', '对照人数', '人均差（分）', '95% 下界', '95% 上界'],
    ...[...v.repeat, v.benchmark].map((x) => [
      'index' in x ? '第 ' + x.index + ' 次继续与停止' : '自适应与均匀探测',
      x.a,
      x.o,
      x.delta,
      x.low,
      x.high,
    ]),
    ['模型', '影子', '成熟样本', '通过层数', '总层数', '下界（分）', '状态'],
    ...v.scorecard.map((x) => [x.model, x.shadow ?? '', x.trained, x.passed, x.total, x.lower, x.state]),
  ]
}
