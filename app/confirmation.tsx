import { SmartPlanning } from './smart-planning'
import { useState } from 'react'
import {
  experimentArms as labels,
  format,
  money,
  percent,
  type Confirmation,
  type Experiment,
  type Policy,
} from '@/lib/domain'
import type { ExperimentReport } from '@/lib/experiment-report'
import type { ConfirmationReport } from '@/lib/confirmation-report'
import { OptimizationEditor } from './optimization'
import { armNames, confirmationModes, planConfirmation } from '@/lib/confirmation-plan'
import { count, Select, Table, Tabs, Tag } from './ui'

export function confirmationIssue(p: Policy) {
  const e = p.experiment,
    c = e?.confirmation
  if (!c || !e) return
  const o = e.optimization
  const a = o?.autonomy
  const i = o?.intelligence
  if (
    i &&
    (!/^[a-zA-Z0-9_-]{0,48}$/.test(i.family) ||
      ![i.floorPercent, i.loginCents, i.payerCents, i.refundReservePercent].every(
        Number.isSafeInteger,
      ) ||
      i.floorPercent < 1 ||
      i.floorPercent > 10 ||
      i.refundReservePercent < 10 ||
      i.refundReservePercent > 100 ||
      i.loginCents < 0 ||
      i.payerCents < 0 ||
      Math.max(i.loginCents, i.payerCents) > 1000000)
  )
    return '请检查 V3.9 探测比例、准备金、辅助目标和活动族标识。'
  if (
    a &&
    (!Object.entries(a).every(
      ([k, v]) =>
        typeof v === 'boolean' ||
        (Number.isSafeInteger(v) &&
          v > 0 &&
          v <=
            ({ openUsers: 1e7, priorWeight: 100, failPercent: 100, dropPercent: 100, batchCap: 5000 }[
              k
            ] ?? 1e12)),
    ) ||
      a.openCents < a.unitCents ||
      a.unitCents < (e.economics?.sendCostCents ?? 0) + (e.economics?.aiCostCents ?? 0))
  )
    return '请检查风险参数。单人风险需覆盖发送与 AI 费，在途限额至少覆盖 1 人。'
  if (
    o &&
    ((o.users == null) !== (o.ratePercent == null) ||
      !Number.isInteger(o.layers) ||
      o.layers < 1 ||
      o.layers > 1000 ||
      !(o.coveragePercent > 0 && o.coveragePercent <= 100) ||
      (o.users != null && (!Number.isSafeInteger(o.users) || o.users < 1 || o.users > 1e9)) ||
      (o.ratePercent != null && !(o.ratePercent >= 0 && o.ratePercent <= 100)))
  )
    return '请核对合格人数、历史目标率、资格层数和画像覆盖率。'
  if (c.mode !== 'pilot' && (!c.baselineReference?.trim() || p.validHours < 168))
    return '正式确认需填写人工策略核验记录，并设置至少 7 天的入组期。'
  if (!Number.isInteger(c.refundHours) || c.refundHours < 0 || c.refundHours > 8760)
    return '退款期需填写 0 至 8760 的整数小时。'
  if (
    c.dailyUsers != null &&
    (!Number.isInteger(c.dailyUsers) || c.dailyUsers < 1 || c.dailyUsers > 1e8)
  )
    return '每日入组人数需为正整数。'
  if (c.mode === 'commercial') {
    if (e.economics?.sendCostCents == null || e.economics.aiCostCents == null)
      return '商业确认需填写发送和 AI 单价，免费请填 0。'
    if (
      !c.commercial ||
      ![c.commercial.manualMarginCents, c.commercial.holdoutMarginCents].every(
        (n) => Number.isFinite(n) && n >= 0,
      )
    )
      return '请填写两项非负净收益门槛。'
  }
  const plan = planConfirmation(e)
  if (!plan) return '请核对分组、静默基线和收益假设。AI 目标须高于两组基线，标准差和检出差额须大于零。'
  if (c.mode !== 'pilot' && plan.days && plan.days * 24 > p.validHours)
    return '预计流量不足，请延长计划入组期或调整实验设计。'
}

export function ConfirmationEditor({ p, set }: { p: Policy; set: (value: Experiment) => void }) {
  const e = p.experiment!,
    c = e.confirmation
  const update = (patch: Partial<Confirmation>) =>
    set({
      ...e,
      confirmation: { ...c!, ...patch },
      optimization:
        e.optimization && patch.mode && patch.mode !== 'pilot'
          ? {
              ...e.optimization,
              users: undefined,
              ratePercent: undefined,
              intelligence: e.optimization.intelligence && {
                ...e.optimization.intelligence,
                seedAccepted: false,
                ...(patch.mode === 'conversion' && { loginCents: 0, payerCents: 0 }),
              },
              autonomy: e.optimization.autonomy && { ...e.optimization.autonomy, riskAccepted: false },
            }
          : e.optimization,
      adaptiveLearning:
        e.adaptiveLearning && patch.mode && patch.mode !== 'pilot'
          ? { objective: patch.mode === 'commercial' ? 'incremental_net_value' : 'conversion' }
          : e.adaptiveLearning,
    })
  const plan = c && planConfirmation(e)
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          checked={!!c}
          onChange={(ev) =>
            set({
              ...e,
              adaptiveLearning: undefined,
              optimization: undefined,
              confirmation: ev.target.checked
                ? {
                    mode: 'pilot',
                    holdoutBaselinePercent: e.verification!.baselinePercent,
                    refundHours: 168,
                  }
                : undefined,
            })
          }
        />
        V3.5 三组财务对账与统计确认
      </label>
      {c && (
        <>
          <label className="row">
            <input
              type="checkbox"
              checked={!!e.adaptiveLearning}
              onChange={(ev) =>
                set({
                  ...e,
                  coldStart: { ...e.coldStart!, adaptive: true },
                  optimization: undefined,
                  adaptiveLearning: ev.target.checked
                    ? { objective: c.mode === 'conversion' ? 'conversion' : 'incremental_net_value' }
                    : undefined,
                })
              }
            />
            V3.6 自适应冷启动与持续学习
          </label>
          {e.adaptiveLearning && (
            <>
              {c.mode === 'pilot' ? (
                <Select
                  label="学习目标"
                  value={e.adaptiveLearning.objective}
                  options={{ incremental_net_value: '增量净收益', conversion: '转化率增量' }}
                  onChange={(objective) =>
                    set({
                      ...e,
                      optimization: e.optimization && {
                        ...e.optimization,
                        intelligence: e.optimization.intelligence && {
                          ...e.optimization.intelligence,
                          seedAccepted: false,
                          loginCents: 0,
                          payerCents: 0,
                        },
                        autonomy: e.optimization.autonomy && {
                          ...e.optimization.autonomy,
                          riskAccepted: false,
                        },
                        users: undefined,
                        ratePercent: undefined,
                      },
                      adaptiveLearning: {
                        objective: objective as 'incremental_net_value' | 'conversion',
                      },
                    })
                  }
                />
              ) : (
                <small>
                  本轮冻结{c.mode === 'commercial' ? '增量净收益' : '转化率增量'}
                  候选模型，须填写已通过独立验证的来源绑定。
                </small>
              )}
              <small>
                {c.mode === 'pilot'
                  ? '非探测用户执行人工规则，模型在后台给出建议。独立验证通过后可新建确认轮。'
                  : '确认轮保持探测比例和模型固定，未获支持的人群沿用人工。'}
                {e.adaptiveLearning.objective === 'incremental_net_value' &&
                  '按每人扣退款收入减发送与账单成本学习。与人工和静默比较时另扣一次 AI 费。'}
              </small>
              {e.adaptiveLearning.objective === 'incremental_net_value' &&
                (e.economics?.sendCostCents == null || e.economics.aiCostCents == null) && (
                  <small>
                    当前缺少单价，预检会回退至人工策略。请填写发送、AI 两项成本后再开始净收益探测。
                  </small>
                )}
            </>
          )}
          <Select
            label="实验目的"
            value={c.mode}
            options={confirmationModes}
            onChange={(mode) =>
              update({
                mode: mode as Confirmation['mode'],
                candidateBinding: mode === 'pilot' ? undefined : c.candidateBinding,
                candidateDigest: mode === c.mode ? c.candidateDigest : undefined,
                commercial:
                  mode === 'commercial'
                    ? (c.commercial ?? {
                        sdCents: 0,
                        manualGapCents: 0,
                        holdoutGapCents: 0,
                        manualMarginCents: 0,
                        holdoutMarginCents: 0,
                      })
                    : undefined,
              })
            }
          />
          <small>
            联调与探索仅展示估算。正式确认冻结模型、人工规则、抽样比例和入组期限，使用独立新用户。三组均须按用户回传账单。
          </small>
          <div className="arm-inputs">
            <label>
              静默基线（%）
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                value={c.holdoutBaselinePercent || ''}
                onChange={(ev) => update({ holdoutBaselinePercent: ev.target.valueAsNumber })}
              />
            </label>
            <label>
              退款期（小时）
              <input
                type="number"
                min="0"
                max="8760"
                value={Number.isNaN(c.refundHours) ? '' : c.refundHours}
                onChange={(ev) => update({ refundHours: ev.target.valueAsNumber })}
              />
            </label>
            <label>
              每日入组人数
              <input
                type="number"
                min="1"
                placeholder="待估算"
                value={c.dailyUsers ?? ''}
                onChange={(ev) =>
                  update({ dailyUsers: ev.target.value ? ev.target.valueAsNumber : undefined })
                }
              />
            </label>
          </div>
          {c.mode !== 'pilot' && (
            <div className="fields">
              <label>
                人工策略核验记录
                <input
                  maxLength={128}
                  placeholder="例：规则比对工单号"
                  value={c.baselineReference ?? ''}
                  onChange={(ev) => update({ baselineReference: ev.target.value || undefined })}
                />
              </label>
              <label>
                候选模型来源绑定 ID
                <input
                  maxLength={100}
                  placeholder="联调环境需填已完成探索轮的绑定 ID"
                  value={c.candidateBinding ?? ''}
                  onChange={(ev) =>
                    update({
                      candidateBinding: ev.target.value.trim() || undefined,
                      candidateDigest: undefined,
                    })
                  }
                />
              </label>
            </div>
          )}
          {c.mode === 'commercial' && c.commercial && (
            <>
              <div className="fields">
                {(
                  [
                    ['sdCents', '人均净收益标准差'],
                    ['manualMarginCents', '对人工最低收益'],
                    ['holdoutMarginCents', '对静默最低收益'],
                    ['manualGapCents', '对人工超过门槛的检出差额'],
                    ['holdoutGapCents', '对静默超过门槛的检出差额'],
                  ] as const
                ).map(([key, title]) => (
                  <label key={key}>
                    {title}（分）
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={Number.isNaN(c.commercial![key]) ? '' : c.commercial![key]}
                      onChange={(ev) =>
                        update({ commercial: { ...c.commercial!, [key]: ev.target.valueAsNumber } })
                      }
                    />
                  </label>
                ))}
              </div>
              <small>
                按独立历史方差估计双基线联合功效。须另行验证大额订单和稀疏支付风险。商业确认不触发自动放量。
              </small>
            </>
          )}
          {e.adaptiveLearning && <OptimizationEditor p={p} set={set} />}
          <SmartPlanning p={p} set={set} />
          {plan && (
            <div className="preview" aria-live="polite">
              {plan.commercial ? (
                <p>净收益规划 · 两项联合功效约 {percent(plan.commercial.jointPower)}，等标准差近似。</p>
              ) : (
                <p>AI 对不触达单独需要约 {count(plan.holdout.total)} 人。两项比较各按 80% 功效规划。</p>
              )}
              <p>
                三组合计约 {count(plan.total)} 人，
                {armNames.map((a) => labels[a] + '至少 ' + count(plan.minimum[a]) + ' 人').join('，')}。
              </p>
              <small>
                {plan.projectedCostCents != null
                  ? '按计划比例、AI 和人工组每人发送一次估算，发送与 AI 费用合计 ' +
                    money(plan.projectedCostCents) +
                    '，另计履约等账单成本。'
                  : '补齐发送和 AI 单价后可估算费用。'}
              </small>
              <small>
                {plan.days
                  ? '预计入组 ' + count(plan.days) + ' 天，再等末批观察与结算。'
                  : '填写每日入组人数可估算周期。'}{' '}
                结果仅用于规划，实际按各组人数核验。
              </small>
            </div>
          )}
        </>
      )}
    </>
  )
}

const pair = (p: ConfirmationReport['pairs'][number]) => labels[p.left] + ' − ' + labels[p.right]
const precise = (n: number) => '¥' + (n / 100).toFixed(4)
const signed = (n: number | null, fmt: (x: number) => string) =>
  n == null ? '—' : (n < 0 ? '−' : n > 0 ? '+' : '') + fmt(Math.abs(n))
export function confirmationRows(
  e: Experiment,
  cohorts: [string, ExperimentReport | NonNullable<ExperimentReport['mature']>][],
) {
  const c = e.confirmation!
  return cohorts.flatMap(([scope, cohort]) => {
    const r = cohort.confirmation!
    const f = r.finance
    return [
      [],
      [
        '统计范围',
        '确认目的',
        '实验计划版本',
        '模型',
        '截止（北京时间）',
        '报告时间',
        '快照',
        '上版快照',
        '结论',
        '原因',
        '发送单价（分）',
        'AI 单价（分）',
        '人工核验记录',
        '退款期（小时）',
        '候选模型版本',
        '模型来源绑定',
        '财务状态',
      ],
      [
        scope,
        confirmationModes[c.mode],
        r.plan.version,
        r.plan.model,
        format(r.plan.deadline),
        format(r.asOf),
        r.snapshot,
        r.previous,
        r.label,
        r.reasons.join(' / '),
        e.economics?.sendCostCents,
        e.economics?.aiCostCents,
        c.baselineReference,
        c.refundHours,
        r.plan.candidateVersion,
        c.candidateBinding,
        f.status,
      ],
      ['财务版次', '核账人数', '订单', '退款单', '最早账单水位', '最晚个人账期', '币种'],
      [
        f.version,
        f.summary.settled,
        f.summary.orders,
        f.summary.refunds,
        format(f.through ?? undefined),
        format(f.requiredThrough ?? undefined),
        'CNY',
      ],
      [
        '实验组',
        '入组',
        '最低计划人数',
        '核账人数',
        '实付（分）',
        '退款（分）',
        '扣退款收入（分）',
        '成本（分）',
        '净收益（分）',
      ],
      ...r.arms.map((a) => [
        labels[a.arm],
        a.assigned,
        r.plan.minimum[a.arm],
        a.settled,
        a.grossCents,
        a.refundCents,
        a.revenueCents,
        a.costCents,
        a.netCents,
      ]),
      [
        '原始组均值比较',
        '折算人数',
        '多转化人数',
        '增量收入（分）',
        '增量成本（分）',
        '增量净收益（分）',
        '增量 ROI',
        'ROI 说明',
      ],
      ...r.pairs.flatMap((a, i) =>
        [a.n, 10000].map((n) => [
          r.contest ? pair(a).replace(labels.ai, 'AI 合计') : pair(a),
          n,
          ...[a.conversions, a.revenueCents, a.costCents, a.netCents].map((x) =>
            x == null || !a.n ? null : (x * n) / a.n,
          ),
          a.roi,
          roiNote(a, !r.contest && r.statistics?.comparisons[i]?.roiUnstable),
        ]),
      ),
      ...(r.statistics
        ? [
            [
              '分层比较',
              '人均净收益差（分）',
              '下限（分）',
              '上限（分）',
              '单项置信度',
              '重抽次数',
              '种子',
              '说明',
              '预设门槛（分）',
            ],
            ...r.statistics.comparisons.map((a, i) => [
              r.contest ? pair(r.pairs[i]).replace(labels.ai, '挑战者') : pair(r.pairs[i]),
              a.netCents,
              a.interval?.low,
              a.interval?.high,
              r.statistics!.confidence,
              r.statistics!.replicates,
              r.statistics!.seed,
              a.reasons.join(' / '),
              i === 0
                ? c.commercial?.manualMarginCents
                : i === 1
                  ? c.commercial?.holdoutMarginCents
                  : null,
            ]),
          ]
        : []),
    ]
  })
}
function roiNote(a: ConfirmationReport['pairs'][number], unstable?: boolean) {
  return a.costCents == null
    ? '待核验'
    : a.costCents < 0
      ? '节省成本'
      : a.costCents === 0
        ? '成本持平'
        : a.roi == null
          ? '待核验'
          : unstable
            ? '分母不稳定'
            : '描述性估算'
}

export function ConfirmationView({ report, config }: { report: ExperimentReport; config: Experiment }) {
  const [scale, setScale] = useState(0)
  const c = config.confirmation!,
    r = (report.mature ?? report).confirmation!
  const { finance: f, statistics: stats } = r
  return (
    <div className="stack exp-guard">
      <div className="between">
        <strong>{confirmationModes[c.mode]} · 三组增量</strong>
        <Tag tone={r.status === 'positive' ? 'green' : 'orange'}>{r.label}</Tag>
      </div>
      <small>
        {report.mature
          ? '仅统计入组截至 ' + format(report.mature.through) + ' 的成熟用户。'
          : '按原始入组统计，保留发送失败、回退和不触达用户。'}{' '}
        {c.mode === 'commercial'
          ? '商业主指标为分层后人均净收益差，转化仅作观察。'
          : '转化结果不能证明净收益。'}{' '}
        {config.optimization ? '正式发布需授权。' : '本页不会自动放量。'}
      </small>
      <dl className="exp-adaptive">
        {r.arms.map((a) => (
          <div key={a.arm}>
            <dt>{labels[a.arm]} · 入组 / 计划最低</dt>
            <dd>
              {count(a.assigned)} / {count(r.plan.minimum[a.arm])}
            </dd>
            <small>缺口 {count(Math.max(0, r.plan.minimum[a.arm] - a.assigned))} 人</small>
          </div>
        ))}
      </dl>
      <div className="between">
        <strong>同等人数下的增量</strong>
        <Tabs names={['按左组人数', '每万人']} index={scale} set={setScale} />
      </div>
      <Table heads={['比较', '折算人数', '多转化', '增量收入', '增量成本', '增量净收益', '增量 ROI']}>
        {r.pairs.map((a, i) => {
          const n = scale ? 10000 : a.n
          const scaled = (x: number | null, fmt: (n: number) => string = money) =>
            signed(x == null || !a.n ? null : (x * n) / a.n, fmt)
          return (
            <tr key={pair(a)}>
              <td>{r.contest ? pair(a).replace(labels.ai, 'AI 合计') : pair(a)}</td>
              <td>{count(n)}</td>
              <td>{scaled(a.conversions, (v) => v.toFixed(2) + ' 人')}</td>
              <td>{scaled(a.revenueCents)}</td>
              <td>{scaled(a.costCents)}</td>
              <td>{scaled(a.netCents)}</td>
              <td>
                {a.roi == null ? '—' : percent(a.roi)}{' '}
                <small>{roiNote(a, !r.contest && stats?.comparisons[i]?.roiUnstable)}</small>
              </td>
            </tr>
          )
        })}
      </Table>
      <small>
        按原始组均值差折算。增量 ROI = 增量净收益 ÷
        增量成本，仅在增量成本为正时计算。未核实的金额显示为“—”。
      </small>
      {stats && (
        <>
          <strong>分层后人均净收益差 · {percent(stats.confidence)} 单项区间</strong>
          <Table heads={['比较', '人均差值', '区间下限', '区间上限', '业务门槛']}>
            {stats.comparisons.map((a, i) => (
              <tr key={i}>
                <td>{r.contest ? pair(r.pairs[i]).replace(labels.ai, '挑战者') : pair(r.pairs[i])}</td>
                <td>{signed(a.netCents, precise)}</td>
                <td>{signed(a.interval?.low ?? null, precise)}</td>
                <td>{signed(a.interval?.high ?? null, precise)}</td>
                <td>
                  {i === 2
                    ? '诊断'
                    : precise(
                        i === 0 ? c.commercial!.manualMarginCents : c.commercial!.holdoutMarginCents,
                      )}
                </td>
              </tr>
            ))}
          </Table>
          <small>
            按三组共同的可选动作层权重调整。用户级重抽 {count(stats.replicates)} 次，
            {r.contest ? '新旧模型竞争按六项比较校正，同时控制 5%' : '三项比较同时控制 5%'}
            错误率。两项下限均须超过门槛。
          </small>
        </>
      )}
      <div className="between">
        <strong>财务对账 · 第 {f.version} 版</strong>
        <Tag tone={f.status === 'ready' ? 'green' : 'orange'}>
          {f.status === 'blocked' ? '异常' : f.status === 'ready' ? '已核齐' : '等待核账'}
        </Tag>
      </div>
      <p>
        已核 {count(f.summary.settled)} / {count(f.summary.assigned)} 人　订单 {count(f.summary.orders)}{' '}
        笔　退款 {count(f.summary.refunds)} 笔
      </p>
      <Table heads={['组别', '已核人数', '实付', '退款', '扣退款收入', '总成本', '净收益']}>
        {r.arms.map((a) => (
          <tr key={a.arm}>
            <td>{labels[a.arm]}</td>
            <td>{count(a.settled)}</td>
            <td>{money(a.grossCents)}</td>
            <td>{money(a.refundCents)}</td>
            <td>{money(a.revenueCents)}</td>
            <td>{money(a.costCents)}</td>
            <td>{money(a.netCents)}</td>
          </tr>
        ))}
      </Table>
      <small>
        发送单价 {money(config.economics?.sendCostCents)}，每位 AI 用户{' '}
        {money(config.economics?.aiCostCents)}，另计账单成本。最早账单水位{' '}
        {format(f.through ?? undefined)}，最晚个人账期 {format(f.requiredThrough ?? undefined)}
        ，逐人核验。
      </small>
      {r.reasons.map((reason) => (
        <p key={reason}>{reason}</p>
      ))}
      <small>
        计划 {r.plan.version.slice(0, 12)} · 模型 {r.plan.model} · 入组截止 {format(r.plan.deadline)} ·{' '}
        {r.snapshot ? '结算快照 ' + r.snapshot.slice(0, 12) : '未冻结报告'}
        {r.previous ? ' · 上版 ' + r.previous.slice(0, 12) : ''}
      </small>
    </div>
  )
}
