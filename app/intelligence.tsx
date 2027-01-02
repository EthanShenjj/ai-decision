import { ProgramEditor } from './commercial'
import { useState } from 'react'
import { intelligenceDefaults, money, type Experiment, type Policy } from '@/lib/domain'
import { learningCapacity, type Capacity39 } from '@/lib/intelligent-plan'
import type { Readiness } from '@/lib/business-readiness'
import type { OfflineResult, OfflineMetric } from '@/lib/offline-policy'
import type { runIntelligenceDemo } from '@/lib/intelligence-demo'
import { count, Table, Tag, type Props } from './ui'

export function LearningPlan({ plan: v, scenario }: { plan: Capacity39; scenario?: Capacity39 }) {
  return (
    <div className="stack exp-interim">
      <div className="between">
        <strong>智能冷启动 2.0</strong>
        <Tag tone={v.activePercent ? 'green' : 'orange'}>{v.reason}</Tag>
      </div>
      <p>
        按全额预占估算，入组期最多容纳 {count(v.enrolled)} 人，期内最多成熟 {count(v.mature)} 人。每批需{' '}
        {v.wait} 小时。
      </p>
      <p>
        当前配置探测率 {v.activePercent}%，预计每层探测 {v.activePercent ? v.probes.toFixed(1) : '0'} 人
        {v.activePercent && v.events != null ? '，约 ' + v.events.toFixed(2) + ' 人达成目标' : ''}。
      </p>
      {scenario && (
        <small>
          若确认成本、授权保底且符合入组条件，按 AI 组 {scenario.percent}% 探测，每层预计{' '}
          {scenario.probes.toFixed(2)} 人
          {scenario.events == null ? '' : '，约 ' + scenario.events.toFixed(3) + ' 人达成目标'}
          。仅供规划，未执行。
        </small>
      )}
      <small>
        {v.traffic == null
          ? '未提供流量预测，按容量上限展示。'
          : '预计合格人数 ' + count(v.traffic) + '。'}
        {v.needed ? '基础学习每层至少需 ' + count(v.needed) + ' 次有效探测。' : ''}
        实际可用量还受资格、预算与账单时效影响。
      </small>
    </div>
  )
}

export function IntelligenceEditor({ p, set }: { p: Policy; set: (e: Experiment) => void }) {
  const e = p.experiment!,
    o = e.optimization!,
    a = o.autonomy!,
    i = o.intelligence
  const update = (intelligence: typeof i) =>
    set({
      ...e,
      optimization: { ...o, autonomy: { ...a, riskAccepted: false }, intelligence },
      confirmation: e.confirmation && {
        ...e.confirmation,
        candidateDigest: intelligence ? e.confirmation.candidateDigest : undefined,
      },
    })
  const pilot = e.confirmation?.mode === 'pilot'
  return (
    <div className="stack">
      <label className="row">
        <input
          type="checkbox"
          checked={!!i}
          onChange={(ev) => update(ev.target.checked ? { ...intelligenceDefaults } : undefined)}
        />
        V3.9 智能学习与动态预算
      </label>
      {i && (
        <>
          <ProgramEditor p={p} change={(program) => update({ ...i, program, seedAccepted: false })} />
          {pilot && <LearningPlan plan={learningCapacity(p)} />}
          <details>
            <summary>知识库、保底探测与多目标设置</summary>
            <div className="fields">
              <label>
                活动族标识
                <input
                  maxLength={48}
                  value={i.family}
                  onChange={(ev) => update({ ...i, family: ev.target.value, seedAccepted: false })}
                />
              </label>
              <label>
                退款准备金比例（%）
                <input
                  type="number"
                  min={10}
                  max={100}
                  step={1}
                  value={i.refundReservePercent || ''}
                  onChange={(ev) => update({ ...i, refundReservePercent: Number(ev.target.value) })}
                />
              </label>
              {pilot && (
                <label>
                  保底探测率（%）
                  <input
                    type="number"
                    min={1}
                    max={10}
                    step={1}
                    value={i.floorPercent || ''}
                    onChange={(ev) =>
                      update({ ...i, floorPercent: Number(ev.target.value), seedAccepted: false })
                    }
                  />
                </label>
              )}
              {e.adaptiveLearning?.objective === 'incremental_net_value' &&
                (['loginCents', 'payerCents'] as const).map((k) => (
                  <label key={k}>
                    {k === 'loginCents' ? '转化偏好（分）' : '付费偏好（分）'}
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      step={1}
                      value={i[k]}
                      onChange={(ev) =>
                        update({ ...i, [k]: Number(ev.target.value), seedAccepted: false })
                      }
                    />
                  </label>
                ))}
            </div>
            <small>
              活动族留空仅复用同策略。字母、数字、下划线和短横线可用。同族仍需身份、动作、成本和观察口径一致。辅助偏好只参与选路，不计入账单。准备金默认全额，降低后仍需核齐首份账单并保留费用及退款敞口。
            </small>
            {pilot && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={i.seedAccepted}
                  onChange={(ev) => update({ ...i, seedAccepted: ev.target.checked })}
                />
                授权在样本不足且无历史先验时保底探测
              </label>
            )}
          </details>
          <small>
            探索使用上下文 Thompson 采样。历史先验辅助探测上限为
            10%。缺少预测时按低流量处理，缺少必要成本或画像时不探测。
          </small>
        </>
      )}
    </div>
  )
}
const label = (row: OfflineResult['comparisons'][number]) =>
  (row.policy === 'mixed' ? '含探测' : '纯推荐') +
  ' 对 ' +
  (row.baseline === 'manual' ? '人工' : '不触达')
function metric(m?: OfflineMetric, rate = false) {
  const format = (n: number) => (rate ? (n * 100).toFixed(2) + ' pp' : money(n))
  return m ? (
    <>
      {format(m.difference)}
      <br />
      <small>
        {format(m.low)} ～ {format(m.high)}
      </small>
    </>
  ) : (
    '—'
  )
}
function OfflineTable({ result: r }: { result: OfflineResult }) {
  return (
    <>
      <small>
        独立留出 {count(r.n)} 人，有效样本 {r.ess.toFixed(1)}，与推荐动作匹配的有效样本{' '}
        {r.matchEss.toFixed(1)}，最小观测动作概率 {(100 * r.minProbability).toFixed(1)}%。
      </small>
      <Table heads={['策略', '转化率差', '付费率差', '人均收入差', '人均净收益差']}>
        {r.comparisons.map((row) => (
          <tr key={label(row)}>
            <td>{label(row)}</td>
            <td>{metric(row.metrics.conversion, true)}</td>
            <td>{metric(row.metrics.payer, true)}</td>
            <td>{metric(row.metrics.revenue)}</td>
            <td>{metric(row.metrics.net)}</td>
          </tr>
        ))}
      </Table>
      <small>
        双重稳健估计，附近似 95% 区间。pp 表示百分点。仅用于离线筛选，正式增量需独立三组验证。
      </small>
    </>
  )
}
export function IntelligencePanel({ view: v }: { view: Readiness }) {
  const data = v.smart
  if (!data) return null
  return (
    <section className="stack exp-guard">
      <div className="between">
        <strong>V3.9 · 智能学习</strong>
        <Tag>{data.pilot ? '探索轮' : '冻结模型 · 影子评估'}</Tag>
      </div>
      {data.pilot && <LearningPlan plan={data.capacity} />}
      <p>
        实际随机探测 {count(data.probes)} 人，其中上下文采样 {count(data.contextual)} 人。
        {data.forecastSource ? '流量预测参考 ' + data.forecastSource + '。' : ''}
      </p>
      {data.early > 0 && (
        <small>
          另有 {count(data.early)} 条已核实转化等待账单，只辅助下一批探测，未计入净收益训练。
        </small>
      )}
      <strong>动态风险预算</strong>
      <p>
        已结算 {count(v.risk.settled ?? 0)} 人，待核对 {count(v.risk.pendingCheck ?? 0)} 人，等待退款回查{' '}
        {count(v.risk.pendingRefund ?? 0)} 人，保留准备金 {money(v.risk.refundCents ?? 0)}。
      </p>
      <details>
        <summary>统一实验知识库 · {data.catalog.length} 份兼容记录</summary>
        {data.catalog.length ? (
          <Table heads={['活动', '来源轮次', '证据', '状态']}>
            {data.catalog.map((d) => (
              <tr key={d.binding}>
                <td>{d.campaign}</td>
                <td>{d.binding}</td>
                <td>{d.kind === 'limited' ? '低样本先验' : '通过验证'}</td>
                <td>{!d.valid ? '已失效' : d.active ? '本轮使用' : '候选'}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <small>尚无可用历史。发布探索轮时自动筛选同项目已结束的兼容记录。</small>
        )}
      </details>
      <strong>离线策略评估</strong>
      {!data.offline.length && <small>等待包含真实动作概率的成熟探测，以及独立的校准和留出批次。</small>}
      {data.offline.map((item) => (
        <details key={item.actions.join('/')} open={!!item.results}>
          <summary>
            {item.actions.join(' / ')} · {item.passed ? '筛选通过' : '待验证'}
          </summary>
          {item.results && <OfflineTable result={item.results} />}
          <small>{item.reasons.join('、')}</small>
        </details>
      ))}
    </section>
  )
}
export function intelligenceRows(v: Readiness) {
  const d = v.smart
  if (!d) return []
  return [
    [],
    ['V3.9 智能学习', '探测人数', '上下文采样', '等待退款', '准备金（分）', '已结算'],
    [
      d.capacity.reason,
      d.probes,
      d.contextual,
      v.risk.pendingRefund,
      v.risk.refundCents,
      v.risk.settled,
    ],
    ['知识库来源', '活动', '证据', '本轮锁定', '有效'],
    ...d.catalog.map((ref) => [
      ref.binding,
      ref.campaign,
      ref.kind,
      ref.active ? '是' : '否',
      ref.valid ? '是' : '否',
    ]),
    [
      '离线评估（非实测增量）',
      '对比',
      '指标（比例或分）',
      '差值',
      '下界',
      '上界',
      '有效样本',
      '筛选通过',
    ],
    ...d.offline.flatMap(
      (l) =>
        l.results?.comparisons.flatMap((c) =>
          Object.entries(c.metrics).map(([k, m]) => [
            l.actions.join('/'),
            label(c),
            k,
            m.difference,
            m.low,
            m.high,
            l.results!.ess,
            l.passed ? '是' : '否',
          ]),
        ) ?? [],
    ),
  ]
}
export function IntelligenceExercise({ post }: Pick<Props, 'post'>) {
  const [demo, set] = useState<ReturnType<typeof runIntelligenceDemo>>(),
    [busy, wait] = useState(false)
  return (
    <section className="stack exp-guard">
      <div className="between">
        <strong>V3.9 · 冷启动与策略评估演练</strong>
        <button
          disabled={busy}
          onClick={async () => {
            wait(true)
            try {
              set(
                await post<ReturnType<typeof runIntelligenceDemo>>(
                  'experiments/rehearse',
                  { version: 'v390' },
                  '',
                  false,
                ),
              )
            } finally {
              wait(false)
            }
          }}
        >
          {busy ? '正在核验策略…' : '演练智能学习与预算'}
        </button>
      </div>
      <small>合成数据，验证保底探测、跨活动迁移、个性化推荐和准备金释放。与真实项目隔离。</small>
      {demo && (
        <>
          <strong>合成演练完成</strong>
          <p>
            保底探测 {100 * demo.authorized.probeRate}%，历史辅助 {100 * demo.borrowed.probeRate}
            %。跨活动复用 {demo.catalog} 份先验，辅助探测 {demo.transferred} 人。
          </p>
          <p>
            合成训练轮核齐 {count(demo.settled)} 人，随机探测 {demo.probes} 人，上下文采样{' '}
            {demo.contextual} 人。两类用户推荐路径为 {demo.scores.join('、')}。
          </p>
          <p>
            风险预占 {money(demo.budget.before.reserved)}，初次核账后保留{' '}
            {money(demo.budget.interim.reserved)}，完整结算后剩余预占 {money(demo.budget.final.reserved)}
            。
          </p>
          {demo.offline && <OfflineTable result={demo.offline} />}
        </>
      )}
    </section>
  )
}
