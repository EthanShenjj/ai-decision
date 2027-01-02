import { IntelligenceEditor } from './intelligence'
import { useState } from 'react'
import {
  autonomyDefaults,
  money,
  format,
  type Policy,
  type Experiment,
  type Binding,
} from '@/lib/domain'
import { capacityPlan } from '@/lib/exploration'
import type { Readiness } from '@/lib/business-readiness'
import type { runAutonomyDemo } from '@/lib/autonomy-demo'
import { count, Tag, Table, type Props } from './ui'

export function Capacity({ value: v }: { value: ReturnType<typeof capacityPlan> }) {
  return (
    <div className="stack exp-interim">
      <div className="between">
        <strong>首档放量评估</strong>
        <Tag tone={v.feasible ? 'green' : 'orange'}>{v.feasible ? '预计人数达标' : '首档人数不足'}</Tag>
      </div>
      <p>
        按 {v.coverage}% 初始覆盖，最小组预计 {count(Math.round(v.expectedSmallest))} 人，每组至少{' '}
        {count(v.minimum)} 人。预计需 {count(v.needed)} 名合格用户
        {v.days ? '，按日流量约需 ' + v.days + ' 天' : ''}。
      </p>
      <small>
        观察与回查合计至少 {v.matureHours} 小时。按当前在途上限，同一时间最多容纳 {count(v.available)}{' '}
        人。
        {v.minHours
          ? '首档预计入组 ' +
            count(v.enrolled) +
            ' 人，按满额连续入组至少需 ' +
            count(v.cycles!) +
            ' 批、' +
            count(v.minHours) +
            ' 小时才能全部结算。'
          : ''}
        {v.learningDays ? '按探测上限估算学习样本需 ' + v.learningDays + ' 天。' : ''}
        首档人数只用于监控，商业验证另算。
      </small>
    </div>
  )
}

const inputs = [
  ['priorWeight', '每条路径先验权重上限', 100],
  ['batchCap', '单次请求人数上限', 5000],
  ['openUsers', '在途人数上限', 1e7],
  ['unitCents', '单人预估风险（分）', 1e12],
  ['openCents', '在途风险限额（分）', 1e12],
  ['complaints', '投诉熔断人数', 1e12],
  ['optouts', '退订熔断人数', 1e12],
  ['failPercent', '渠道失败率上限（%）', 100],
  ['dropPercent', '相对人工转化降幅上限（%）', 100],
] as const
export function AutonomyEditor({ p, set }: { p: Policy; set: (v: Experiment) => void }) {
  const e = p.experiment!,
    o = e.optimization!,
    a = o.autonomy
  const update = (autonomy: typeof a) =>
    set({
      ...e,
      optimization: { ...o, autonomy, intelligence: autonomy ? o.intelligence : undefined },
      confirmation:
        !autonomy && e.confirmation ? { ...e.confirmation, candidateDigest: undefined } : e.confirmation,
    })
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          checked={!!a}
          onChange={(ev) => update(ev.target.checked ? { ...autonomyDefaults } : undefined)}
        />
        V3.8 自主学习与实时风控
      </label>
      {a && (
        <div className="preview stack">
          <label className="row">
            <input
              type="checkbox"
              checked={a.transfer}
              onChange={(ev) => update({ ...a, transfer: ev.target.checked, riskAccepted: false })}
            />
            复用同项目已验证的历史实验
          </label>
          <small>
            仅探索轮使用历史先验。样本不足且先验有效时，探测率最多 10%。正式轮独立训练候选模型。
          </small>
          <details>
            <summary>在途风险与熔断设置</summary>
            <div className="fields">
              {inputs.map(([k, label, max]) => (
                <label key={k}>
                  {label}
                  <input
                    type="number"
                    min={1}
                    max={max}
                    step={1}
                    value={a[k] || ''}
                    onChange={(ev) =>
                      update({ ...a, [k]: Number(ev.target.value), riskAccepted: false })
                    }
                  />
                </label>
              ))}
            </div>
            <small>
              每个新入组用户按同一估值占用额度，包括不触达组。按发送、AI、优惠和潜在损失保守估计。账单成熟前限制新增人数，实际亏损仍可能超出估值。
            </small>
          </details>
          <IntelligenceEditor p={p} set={set} />
          <label className="row">
            <input
              type="checkbox"
              checked={a.riskAccepted}
              onChange={(ev) => update({ ...a, riskAccepted: ev.target.checked })}
            />
            已复核风险估值与阈值，允许联调入组
          </label>
          <small>此项不会开启外部发送。联调还要求投诉与退订反馈在最近 30 分钟内更新。</small>
          {o.users != null && o.ratePercent != null && (
            <Capacity value={capacityPlan(p, o.users, (o.users * o.ratePercent) / 100)} />
          )}
        </div>
      )}
    </>
  )
}

export function autonomyRows(v: Readiness) {
  return [
    [],
    ['V3.8 实验就绪检查', '阶段', '结果', '说明'],
    ...v.checks.map((c) => [c.name, c.stage, c.ok ? '通过' : '待处理', c.detail]),
    ['在途人数', '预占风险（分）', '在途限额（分）', '可新增人数', '投诉', '退订', '失败', '停止原因'],
    [
      v.risk.open,
      v.risk.reserved,
      v.risk.ceiling,
      v.risk.remaining,
      v.risk.complaints,
      v.risk.optouts,
      v.risk.failures,
      v.risk.stop,
    ],
    ['来源绑定', '历史版本', '账单版本', '核验层数'],
    ...v.sources.map((d) => [d.binding, d.version, d.ledger, d.layers]),
    ['资格层', '路径', '历史权重', '本地有效样本', '收缩均值', '先验已撤回'],
    ...v.layers.flatMap((l) =>
      l.cells.map((c) => [
        l.actions.join('/'),
        c.action,
        c.prior,
        c.local,
        c.mean,
        c.rejected ? '是' : '否',
      ]),
    ),
    ['旁路版本', '完整样本', '累计影子评分', '漂移', '下一轮建议'],
    [
      v.parallel?.version,
      v.parallel?.samples,
      v.parallel?.totalScored,
      v.parallel?.drift.map((t) => t.feature).join('/'),
      v.parallel?.next?.run,
    ],
  ]
}

export function AutonomyPanel({
  view: v,
  b,
  post,
  openCandidate,
}: {
  view: Readiness
  b: Binding
  post: Props['post']
  openCandidate: (p: Policy) => void
}) {
  const r = v.risk,
    shadow = v.parallel,
    next = b.config.experiment?.optimization?.intelligence?.program ? undefined : shadow?.next
  const blockers = v.checks.filter((item) => !item.ok && item.stage === '入组')
  const active = b.config.experiment!.confirmation!.mode === 'pilot'
  return (
    <section className="exp-guard stack">
      <div className="between">
        <strong>V3.8 · 实验就绪检查</strong>
        <Tag tone={r.stop ? 'red' : v.intake ? 'green' : 'orange'}>
          {r.stop ? '已熔断' : v.intake ? '可入组' : '暂停入组'}
        </Tag>
      </div>
      <dl className="exp-adaptive">
        {[
          ['在途人数', count(r.open)],
          ['预估风险', money(r.reserved)],
          ['当前风险限额', money(r.ceiling)],
          ['剩余额度', count(r.remaining) + ' 人'],
        ].map(([k, x]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{x}</dd>
          </div>
        ))}
      </dl>
      {r.stop && <p role="alert">{r.stop}。新分配已停止，请核查记录并重新建轮。</p>}
      <p>
        {v.test ? '联调环境' : '模拟环境'} ·{' '}
        {active ? (v.learningEligible ? '支持探索' : '探索受限') : '线上版本冻结'} ·{' '}
        {v.reconciled ? '完成对账' : '等待对账'} · {v.commercial ? '商业确认通过' : '未获发布资格'}
      </p>
      {!!blockers.length && <p>入组待处理项为 {blockers.map((c) => c.name).join('、')}。</p>}
      <details open={v.test && !!blockers.length}>
        <summary>查看 {v.checks.length} 项检查</summary>
        <Table heads={['阶段', '检查项', '结果', '依据与处理方式']}>
          {v.checks.map((c) => (
            <tr key={c.name}>
              <td>{c.stage}</td>
              <td>{c.name}</td>
              <td>
                <Tag tone={c.ok ? 'green' : 'orange'}>{c.ok ? '通过' : '待处理'}</Tag>
              </td>
              <td>{c.detail}</td>
            </tr>
          ))}
        </Table>
      </details>
      <small>
        投诉 {r.complaints} 人 · 退订 {r.optouts} 人 · 渠道失败或拦截 {r.failures} 人 · 安全反馈{' '}
        {r.through ? format(r.through) : '待接入'}。预估风险无法保证实际亏损上限。
      </small>
      {v.capacity && <Capacity value={v.capacity} />}
      {active && (
        <>
          <strong>历史迁移与小流量学习</strong>
          <p>
            锁定 {v.sources.length} 份历史先验，辅助本轮探测 {count(v.borrowed)}{' '}
            人。只有本轮成熟探测进入训练和验证。
          </p>
          {v.sources.map((d) => (
            <small key={d.binding}>
              来源 {d.binding} · 截止 {format(d.end)} · 账单版本 {d.ledger} · {d.layers} 个资格层
            </small>
          ))}
          {!!v.layers.length && (
            <details>
              <summary>查看分层估计</summary>
              <Table heads={['路径', '历史权重', '本地有效样本', '估计值', '迁移状态']}>
                {v.layers.flatMap((l) =>
                  l.cells.map((c) => (
                    <tr key={l.actions.join('/') + ':' + c.action}>
                      <td>
                        {c.action}
                        <br />
                        <small>{l.actions.join(' / ')}</small>
                      </td>
                      <td>{c.prior.toFixed(1)}</td>
                      <td>{c.local.toFixed(1)}</td>
                      <td>
                        {b.config.experiment?.adaptiveLearning?.objective === 'conversion'
                          ? (100 * c.mean).toFixed(2) + '%'
                          : money(c.mean)}
                      </td>
                      <td>{c.rejected ? '已撤回' : c.prior ? '使用先验' : '仅本地'}</td>
                    </tr>
                  )),
                )}
              </Table>
            </details>
          )}
        </>
      )}
      {!active && (
        <>
          <strong>旁路持续学习</strong>
          <p>
            当前冻结模型 {b.confirmationPlan?.model}，旁路版本 {shadow?.model ?? '待训练'}。独立样本{' '}
            {count(shadow?.samples ?? 0)} 人，累计影子评分 {count(shadow?.totalScored ?? 0)} 人。
          </p>
          <small>
            {shadow?.drift.length
              ? '检测到变化，暂缓竞争。涉及 ' + shadow.drift.map((d) => d.feature).join('、')
              : shadow?.qualified
                ? '已通过本地筛选，需新一轮独立确认。'
                : '等待足够的成熟探测样本。'}
            {shadow?.reasons.join('、')}
          </small>
          {next && (
            <button
              disabled={!next.available}
              onClick={async () => {
                const config = await post<Policy>(
                  'experiments/' + b.id + '/challenger',
                  { version: next.version },
                  '',
                  false,
                )
                if (config) openCandidate(config)
              }}
            >
              {next.available ? '打开下一轮候选草稿' : '等待本轮结束再建草稿'}
            </button>
          )}
        </>
      )}
    </section>
  )
}
export function AutonomyExercise({ post }: Pick<Props, 'post'>) {
  const [demo, set] = useState<ReturnType<typeof runAutonomyDemo>>(),
    [busy, wait] = useState(false)
  return (
    <div className="exp-guard stack">
      <div className="between">
        <strong>V3.8 · 学习与风控演练</strong>
        <button
          disabled={busy}
          onClick={async () => {
            wait(true)
            try {
              set(
                await post<ReturnType<typeof runAutonomyDemo>>(
                  'experiments/rehearse',
                  { version: 'v380' },
                  '',
                  false,
                ),
              )
            } finally {
              wait(false)
            }
          }}
        >
          {busy ? '正在核验合成账单…' : '演练迁移与熔断'}
        </button>
      </div>
      <small>
        使用独立合成用户，检查小流量探测、旁路训练、财务确认和在途限额。不会发送消息或改变现有实验。
      </small>
      {demo && (
        <>
          <strong>已验证在途拦截与投诉熔断</strong>
          <p>
            迁移 {demo.transfer.sources} 份先验，小流量探测 {demo.transfer.borrowed} 人，模型接管{' '}
            {demo.transfer.adopted} 人。合成账单核齐 {count(demo.commercial.settled)}{' '}
            人，在线模型保持冻结。
          </p>
          <p>
            旁路训练 {demo.parallel.versions} 版，累计影子评分 {count(demo.parallel.scoredTotal)} 人。
            {demo.parallel.draft ? '已生成独立竞争草稿。' : '等待本地验证。'}
          </p>
          <p>
            在途 {demo.risk.open} 人，预估风险 {money(demo.risk.reserved)}，拦截 {demo.risk.blocked}{' '}
            人。收到 {demo.risk.complaints} 人投诉，覆盖降至 {demo.risk.remainingCoverage}%。
          </p>
        </>
      )}
    </div>
  )
}
