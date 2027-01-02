import { AutonomyEditor } from './autonomy'
import { useState } from 'react'
import { format, money, percent, type Experiment, type Policy, type Binding } from '@/lib/domain'
import type { ExperimentReport } from '@/lib/experiment-report'
import { supplyPlan } from '@/lib/exploration'
import type { runReleaseDemo } from '@/lib/release-demo'
import type { Rollout } from '@/lib/rollout'
import { count, Table, Tag, type Props } from './ui'

export function Supply({ plan }: { plan: ReturnType<typeof supplyPlan> }) {
  if (!plan) return null
  return (
    <div className="stack">
      <div className="between">
        <strong>低流量冷启动评估</strong>
        <Tag tone={plan.scarce ? 'orange' : 'green'}>{plan.scarce ? '样本不足' : '可开始采样'}</Tag>
      </div>
      <p>
        忽略预算限制，预计每层 {count(Math.round(plan.probes))} 名探测用户，约 {plan.events.toFixed(2)}{' '}
        人达成目标。
        {plan.minimum == null
          ? '当前目标率无法估算所需人数。'
          : '按当前假设，全轮至少需要约 ' + count(plan.minimum) + ' 名合格用户。'}
      </p>
      <small>{plan.reason} 这是探测上限下的乐观估算，未计权重损耗和后期降档。商业验证需另算。</small>
    </div>
  )
}
export function OptimizationEditor({ p, set }: { p: Policy; set: (e: Experiment) => void }) {
  const e = p.experiment!,
    o = e.optimization
  const net = e.adaptiveLearning?.objective === 'incremental_net_value'
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          checked={!!o}
          onChange={(ev) =>
            set({
              ...e,
              optimization: ev.target.checked ? { layers: 1, coveragePercent: 100 } : undefined,
              confirmation: e.confirmation && { ...e.confirmation, candidateDigest: undefined },
            })
          }
        />
        V3.7 自适应探索与模型竞争
      </label>
      {o && <AutonomyEditor p={p} set={set} />}
      {o &&
        (e.confirmation?.mode === 'pilot' ? (
          <div className="stack preview">
            <strong>自适应探索</strong>
            <small>
              各动作保留等概率探测份额的
              40%。先补样本少的路径，校准后综合预测价值与不确定性。缺画像或必要单价时不探测。
            </small>
            <div className="fields">
              {(
                [
                  ['users', '全轮预计合格人数'],
                  ['ratePercent', net ? '历史付费率（%）' : '历史转化率（%）'],
                  ['layers', '预计资格层数'],
                  ['coveragePercent', '可探测画像覆盖率（%）'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    type="number"
                    min={key === 'ratePercent' ? 0 : key === 'coveragePercent' ? 0.001 : 1}
                    max={key === 'users' ? 1e9 : key === 'layers' ? 1000 : 100}
                    step={key === 'users' || key === 'layers' ? 1 : 'any'}
                    value={o[key] ?? ''}
                    onChange={(event) =>
                      set({
                        ...e,
                        optimization: {
                          ...o,
                          [key]: event.target.value === '' ? undefined : event.target.valueAsNumber,
                        },
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <small>
              人数和目标率取自独立历史数据。
              {o.intelligence
                ? '两项留空会在发布时匹配历史轮次。无可用历史时按低流量保护。实际计划以智能冷启动评估为准。'
                : '两项均留空时按实际成熟样本学习。预计不足时沿用人工策略，有经核验的历史先验时允许小比例探测。'}
            </small>
            <Supply plan={supplyPlan(e, p.actions.length)} />
          </div>
        ) : (
          <small>
            {net
              ? '若已有同策略冠军，AI 组内新旧模型各分配 50%，两边各自都要达到 AI 最低人数。三组试算未包含内部竞争的额外样本，请为竞争预留流量。发布需再次授权。'
              : '转化确认不授予净收益放量资格。'}
          </small>
        ))}
    </>
  )
}

function Timeline({ r }: { r: Rollout }) {
  return (
    <>
      <dl className="exp-adaptive">
        {[
          ['新用户覆盖', r.percent + '%'],
          ['已预占', money(r.reserved)],
          ['估计损失', money(r.loss)],
          ['损失限额', money(r.terms.lossCents)],
        ].map(([key, v]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p>{r.message}</p>
      {r.previous && (
        <small>
          上一冠军 {r.previous.binding} · {r.previous.model}
          。回滚只恢复有效冠军登记，继续发送需单独授权。
        </small>
      )}
      <details open>
        <summary>放量与回滚记录</summary>
        <Table heads={['时间（北京时间）', '覆盖', '操作依据']}>
          {r.history.map((v, i) => (
            <tr key={i}>
              <td>{format(v.at)}</td>
              <td>{v.percent}%</td>
              <td>{v.message}</td>
            </tr>
          ))}
        </Table>
      </details>
    </>
  )
}

export function ReleasePanel({
  b,
  post,
  select,
  report,
}: { b: Binding; report: ExperimentReport } & Pick<Props, 'post' | 'select'>) {
  const [busy, setBusy] = useState(false)
  const r = b.rollout,
    q = report.confirmation!,
    c = q.contest
  const opt = b.config.experiment!.optimization!
  async function send(body: Record<string, unknown>) {
    setBusy(true)
    try {
      const next = await post<Binding>('experiments/' + b.id + '/release', body, '已更新发布状态', false)
      if (next) select(next.id)
    } finally {
      setBusy(false)
    }
  }
  const approve =
    !r &&
    report.final &&
    q.status === 'positive' &&
    q.snapshot &&
    b.config.experiment?.confirmation?.mode === 'commercial' &&
    !b.demoExperiment &&
    (!report.autonomy || report.autonomy.commercial)
  return (
    <div className="stack exp-guard" inert={busy}>
      <div className="between">
        <strong>V3.7 · 模型竞争与受控放量</strong>
        <Tag>
          {r
            ? { active: '已授权', expired: '已到期', rolled_back: '已回滚' }[r.status]
            : approve
              ? '待授权'
              : b.contest
                ? '同期竞争'
                : '未放量'}
        </Tag>
      </div>
      {b.contest && (
        <p>
          原模型 {b.contest.binding} · {b.contest.model}。AI
          组内按用户固定对半分流。三组原始汇总包含两个版本，胜负以挑战者独立比较为准。
        </p>
      )}
      {c && (
        <p>
          冠军 {count(c.incumbent)} 人，挑战者 {count(c.challenger)} 人。挑战者相对冠军人均净收益差{' '}
          {money(c.headToHead?.netCents)}，区间 {money(c.headToHead?.interval?.low)} 至{' '}
          {money(c.headToHead?.interval?.high)}。
        </p>
      )}
      {r ? (
        <>
          <p>
            来源 {r.source.binding} · {r.source.model}，授权上限 {r.terms.cap}%，截止 {format(b.end)}
            。总预算 {money(r.terms.budgetCents)}，本档预占 {money(r.stepReserved)} /{' '}
            {money(r.terms.stepBudgetCents)}。
          </p>
          <Timeline r={r} />
          <small>
            本档 AI、人工、不触达成熟人数 {r.mature.join(' / ')}，每组至少 {r.terms.minPerArm}{' '}
            人。止损按各档 AI
            相对较优基线的估计损失累计。止损在账单结算后判断，损失可能超过限额。已发送消息无法撤回。
          </small>
          {r.status === 'active' && (
            <button onClick={() => send({ op: 'review' })}>重新检查放量条件</button>
          )}
        </>
      ) : (
        <>
          {b.config.experiment?.confirmation?.mode === 'pilot' && (
            <Supply plan={supplyPlan(b.config.experiment, b.config.actions.length, opt)} />
          )}
          <small>
            仅最终商业确认通过后可授权。按 5% → 20% → 50% → 100%
            扩大新用户覆盖，保持实验分组和模型冻结。每档需满足观察期、成熟人数和两条净收益门槛。发送前先检查预算。对账异常或达到损失限额会停止新分配。损失按成熟账单估算，反馈延迟可能导致超出止损线。
          </small>
        </>
      )}
      {(approve || r?.status === 'active') && (
        <details>
          <summary>{r ? '紧急回滚' : '配置发布授权'}</summary>
          <form
            className="stack"
            onSubmit={(ev) => {
              ev.preventDefault()
              const data = Object.fromEntries(new FormData(ev.currentTarget))
              const terms = Object.fromEntries(
                Object.entries(data).map(([k, v]) => [
                  k,
                  ['operator', 'reason', 'run'].includes(k) ? v : Number(v),
                ]),
              )
              void send(
                r ? { ...terms, op: 'rollback' } : { ...terms, op: 'approve', snapshot: q.snapshot },
              )
            }}
          >
            <div className="fields">
              <label>
                操作人 ID
                <input name="operator" required maxLength={100} />
              </label>
              <label>
                操作原因
                <input name="reason" required maxLength={180} />
              </label>
              {!r && (
                <>
                  <label>
                    独立发布轮次 ID
                    <input name="run" required maxLength={32} />
                  </label>
                  <label>
                    最大新用户覆盖
                    <select name="cap" defaultValue="5">
                      {[5, 20, 50, 100].map((n) => (
                        <option value={n} key={n}>
                          {n}%
                        </option>
                      ))}
                    </select>
                  </label>
                  {(
                    [
                      ['budgetCents', '发送与 AI 总预算（分）'],
                      ['stepBudgetCents', '每档预算（分）'],
                      ['lossCents', '估计损失限额（分）'],
                      ['minPerArm', '每档每组最低人数'],
                      ['stepHours', '每档最少观察小时'],
                      ['validHours', '授权有效小时'],
                    ] as const
                  ).map(([k, label]) => (
                    <label key={k}>
                      {label}
                      <input
                        type="number"
                        name={k}
                        min={k === 'minPerArm' ? 30 : k === 'validHours' ? 168 : 1}
                        required
                        step={1}
                      />
                    </label>
                  ))}
                </>
              )}
            </div>
            <label className="row">
              <input type="checkbox" required />
              {r
                ? '确认立即停止新分配并恢复上一有效冠军登记'
                : '已核对结算快照、授权范围及退订投诉等安全指标'}
            </label>
            <button type="submit">{r ? '确认回滚' : '授权并启动 5% 覆盖'}</button>
          </form>
        </details>
      )}
    </div>
  )
}

export function ReleaseExercise({ post }: Pick<Props, 'post'>) {
  const [demo, setDemo] = useState<ReturnType<typeof runReleaseDemo>>()
  const [busy, setBusy] = useState(false)
  const result = demo?.rounds[1],
    contest = result?.contest
  return (
    <div className="stack exp-guard">
      <div className="between">
        <strong>V3.7 · 发布沙箱</strong>
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              setDemo(
                await post<ReturnType<typeof runReleaseDemo>>('experiments/rehearse', {}, '', false),
              )
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? '正在训练并核对两轮账单…' : '演练模型竞争与回滚'}
        </button>
      </div>
      <small>
        仅使用合成样本。两轮独立训练及商业确认后，模拟新用户分档进入，并在最后一档反转偏好。不会修改当前实验或发送消息。
      </small>
      {result && contest && (
        <>
          <strong>{demo?.restored ? '已验证自动止损并恢复上一冠军' : '需检查回滚'}</strong>
          <p>
            原模型 {contest.incumbent} 人，挑战者 {contest.challenger} 人。同期人均净收益差{' '}
            {money(contest.headToHead?.netCents)}，{percent(contest.againstBaselines.confidence)}{' '}
            区间下限 {money(contest.headToHead?.interval?.low)}。仅为合成演练。
          </p>
          <Timeline r={result.release} />
        </>
      )}
    </div>
  )
}
export function releaseRows(b: Binding, report: ExperimentReport) {
  const r = b.rollout,
    c = report.confirmation?.contest
  return [
    [],
    ['V3.7 模型竞争', '冠军绑定', '原模型人数', '挑战者人数', '挑战者相对冠军（分/人）', '下限', '上限'],
    [
      report.confirmation?.label,
      b.contest?.binding,
      c?.incumbent,
      c?.challenger,
      c?.headToHead?.netCents,
      c?.headToHead?.interval?.low,
      c?.headToHead?.interval?.high,
    ],
    ...(r
      ? [
          [
            '发布状态',
            '快照',
            '覆盖上限（%）',
            '总预算（分）',
            '已预占（分）',
            '损失限额（分）',
            '估计损失（分）',
          ],
          [
            r.status,
            r.source.snapshot,
            r.terms.cap,
            r.terms.budgetCents,
            r.reserved,
            r.terms.lossCents,
            r.loss,
          ],
          ['时间', '覆盖比例（%）', '记录'],
          ...r.history.map((h) => [format(h.at), h.percent, h.message]),
        ]
      : []),
  ]
}
