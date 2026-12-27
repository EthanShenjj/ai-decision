import {
  dateKey,
  DEFAULT_ADAPTIVE_CEILING_BPS,
  money,
  type CorrectionLimit,
  percent,
  type PayCostControl,
  type PayCorrection,
  type PayPlan,
  type Evaluation,
  type PayGuard,
  type Policy,
} from '@/lib/domain'
import type { paySummary } from '@/lib/pay-guard'
import { correctionLimits } from '@/lib/pay-correction'
import { count } from './ui'

export function guardLabel(g: PayGuard, incremental = false) {
  const reference =
    g.referenceBps === undefined
      ? '当前合格路径最高预计付费率'
      : '固定付费率 ' + percent(g.referenceBps / 10000)
  return (
    (incremental ? '按增量净收益选路，参考' : '按净收益选路，参考') +
    reference +
    '，允许下降 ' +
    g.maxDropBps / 100 +
    ' 个百分点' +
    (g.autoCorrect ? '，已开启付费率自动纠偏' : '') +
    (g.maxCorrectionLossBps != null
      ? (g.adaptiveCorrectionLimit
          ? '，动态调整纠偏上限，预计净收益损失硬上限 '
          : '，纠偏预计净收益损失上限 ') + percent(g.maxCorrectionLossBps / 10000)
      : '')
  )
}

export function GuardEditor({
  guard,
  incremental = false,
  set,
}: {
  guard: PayGuard
  incremental?: boolean
  set: (g: PayGuard) => void
}) {
  const baseline = guard.referenceBps
  const adaptive = !!guard.adaptiveCorrectionLimit
  return (
    <div className="stack">
      <h3>付费率约束</h3>
      <div className="fields">
        <label>
          允许付费率下降（百分点）
          <input
            type="number"
            min={0}
            step={0.01}
            max={100}
            value={guard.maxDropBps / 100}
            onChange={(e) => set({ ...guard, maxDropBps: Math.round(Number(e.target.value) * 100) })}
          />
        </label>
        <label>
          固定基准付费率（%，可选）
          <input
            type="number"
            min={0.01}
            step={0.01}
            max={100}
            placeholder="留空按合格路径动态估计"
            value={baseline === undefined ? '' : baseline / 100}
            onChange={(e) =>
              set({
                ...guard,
                referenceBps:
                  e.target.value === '' ? undefined : Math.round(Number(e.target.value) * 100),
              })
            }
          />
        </label>
      </div>
      <p>
        {baseline === undefined
          ? '每次以合格路径中最高的预计付费率为基准。'
          : baseline < guard.maxDropBps
            ? '允许降幅不能大于基准付费率。'
            : '目标付费率至少 ' + percent((baseline - guard.maxDropBps) / 10000) + '。'}
        {incremental
          ? '以实际付费率衡量达标情况，包含自然购买。模型在预计达标的分流方案中优先选择相对不触达增量净收益高的组合。'
          : '模型在预计达标的分流方案中优先选择净收益高的组合。'}
        {guard.maxCorrectionLossBps == null
          ? '目标无法满足时优先保护付费率。'
          : '两项目标冲突时，在损失上限内尽量提高付费率。'}
        冷启动、探索和抽样波动可能导致实际付费率低于目标。
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={!!guard.autoCorrect}
          onChange={(e) =>
            set({
              ...guard,
              autoCorrect: e.target.checked,
              adaptiveCorrectionLimit: e.target.checked ? guard.adaptiveCorrectionLimit : undefined,
              maxCorrectionLossBps: e.target.checked ? guard.maxCorrectionLossBps : undefined,
            })
          }
        />
        付费率自动纠偏
      </label>
      {guard.autoCorrect && (
        <>
          <p>
            按决策日汇总成熟反馈。实际付费率明显或持续低于原下限时，校准路径预测，额外预留最多{' '}
            {correctionLimits.maxExtra * 100} 个百分点。恢复后逐步放松。纠偏可能减少净收益。
          </p>
          <label className="row">
            <input
              type="checkbox"
              checked={adaptive}
              onChange={(e) =>
                set({
                  ...guard,
                  adaptiveCorrectionLimit: e.target.checked || undefined,
                  maxCorrectionLossBps: e.target.checked
                    ? (guard.maxCorrectionLossBps ?? DEFAULT_ADAPTIVE_CEILING_BPS)
                    : guard.maxCorrectionLossBps,
                })
              }
            />
            动态调整纠偏上限
          </label>
          {adaptive && (
            <p>
              模型根据付费率缺口、近期渠道表现和换路后的提升空间，逐次调整损失上限，最高不超过下方设置。
              当已结算的反馈显示付费率突降、相关渠道表现明显低于预测时，模型可将本次上限直接提高到硬上限。
              突降后连续两天达标，且从突降当天起的累计付费率高于目标时，模型可缩减额外预留。 若近 7
              天合计或最近两个已结算日各自的预计损失率超过硬上限的 60%，模型可进一步控制成本。
              若连续两天大部分方案都因预算不足而削减了纠偏力度，或原方案的成本已充分回落，两日窗口不再缩减预留。两个窗口共用一份付费率余量，保留原目标和模型安全余量。
              关闭动态调整后，系统会把下方数值作为固定上限。
            </p>
          )}
          <label>
            {adaptive ? '纠偏净收益损失硬上限（%，必填）' : '纠偏净收益损失上限（%，可选）'}
            <input
              type="number"
              min={0}
              max={100}
              step={0.01}
              required={adaptive}
              value={guard.maxCorrectionLossBps == null ? '' : guard.maxCorrectionLossBps / 100}
              placeholder={adaptive ? '请输入 0 至 100' : '留空不限制'}
              onChange={(e) =>
                set({
                  ...guard,
                  maxCorrectionLossBps:
                    e.target.value === '' ? undefined : Math.round(Number(e.target.value) * 100),
                })
              }
            />
          </label>
          <p>
            相对同一次决策关闭纠偏时的分流，限制每次方案的预计净收益降幅。填 0
            只允许预计净收益不下降的调整。实际结算可能超出预估。
          </p>
        </>
      )}
    </div>
  )
}

function LimitDecision({ limit }: { limit: CorrectionLimit }) {
  const { adaptive } = limit
  const status = {
    within: '原纠偏方案在上限内',
    substitute: '已切换到满足原纠偏目标的低成本组合',
    reduced: '已降低纠偏幅度，优先守住净收益下限',
  }[limit.status]
  return (
    <p>
      {adaptive ? (
        <>
          纠偏净收益损失硬上限 {percent(adaptive.ceilingBps / 10000)}，本次生效上限{' '}
          {percent(limit.maxLossBps / 10000)}。近期付费率缺口信号（已去噪和封顶）
          {(adaptive.signalRate * 100).toFixed(2)} 个百分点，近期渠道付费率高估{' '}
          {(adaptive.channelDrop * 100).toFixed(2)} 个百分点，相对关闭纠偏最多可提升{' '}
          {(adaptive.headroom * 100).toFixed(2)} 个百分点。
        </>
      ) : (
        <>纠偏净收益损失上限 {percent(limit.maxLossBps / 10000)}。</>
      )}
      {adaptive?.saving && '缩减额外预留前，'}
      {status}。 每次分流预计净收益 · 关闭纠偏 {money(limit.baselineNetCents)} · 无上限{' '}
      {money(limit.unlimitedNetCents)} · 最低要求 {money(limit.minimumNetCents)} · 当前方案{' '}
      {money(limit.planNetCents)}。
      {limit.status === 'reduced' && <>原纠偏方案要求付费率达到 {percent(limit.requestedRate)}。</>}
    </p>
  )
}

// The two-day step starts at the weekly step's endpoint. Use the same
// snapshot for decision details and CSV so savings are attributed once.
export function costControlAudit(plan?: PayPlan) {
  const limit = plan?.lossLimit
  const weekly = limit?.adaptive?.control
  const recent = limit?.adaptive?.recentSaving
  const step = (before: typeof weekly, after?: typeof recent) => {
    if (!before || !limit || !plan) return
    const afterNetCents = after?.beforeNetCents ?? limit.planNetCents
    return {
      ...before,
      afterRate: after?.beforeRate ?? plan.planRate,
      afterNetCents,
      savedCents: afterNetCents - before.beforeNetCents,
    }
  }
  return { weekly: step(weekly, recent), recent: step(recent) }
}

function CostControlSignal({ weekly, recent }: { weekly?: PayCostControl; recent?: PayCostControl }) {
  const signal = recent ?? weekly
  if (!signal) return null
  return (
    <>
      已结算的可比动态纠偏方案成本控制目标为 {percent(signal.targetRate)}。
      {weekly && <>近 7 天预计损失率为 {percent(weekly.lossRate)}。</>}
      {recent && <>最近两个已结算日均超过目标，两日合计预计损失率为 {percent(recent.lossRate)}。</>}
      {weekly && recent && '两个窗口的余量取较大值，不重复计入。'}
      最多可释放 {(Math.max(weekly?.credit ?? 0, recent?.credit ?? 0) * 100).toFixed(3)} 个百分点。
    </>
  )
}

function CostControlStep({
  label,
  step,
}: {
  label: string
  step: ReturnType<typeof costControlAudit>['weekly']
}) {
  if (!step) return <>{label}本次未调整。</>
  return (
    <>
      {label}调整后，预计付费率从 {(step.beforeRate * 100).toFixed(3)}% 调整为{' '}
      {(step.afterRate * 100).toFixed(3)}%，预计净收益从 {money(step.beforeNetCents)} 提升至{' '}
      {money(step.afterNetCents)}，多节省 {money(step.savedCents)}。
    </>
  )
}

export function GuardDecision({ p, result }: { p: Policy; result: Evaluation }) {
  const g = p.revenue?.payGuard,
    plan = result.payPlan
  if (!g || result.blocked) return null
  if (!plan) {
    if (result.uplift)
      return (
        <p>
          {result.uplift.actualExploreRate === 1 || p.revenue?.uplift?.exploreBps === 10000
            ? '全量随机探索，本次不调整常规分流。'
            : '样本尚不足以规划付费率分流，保留原有探索和不触达策略。'}
        </p>
      )
    return <p>尚无所选路径的成熟付费样本，沿用冷启动探索，暂不估计分流下限。</p>
  }
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  const limit = plan.lossLimit
  const guard = plan.valueGuard
  const settings = p.revenue?.uplift?.v250
  const automatic =
    result.uplift?.v250?.horizonBalance &&
    settings?.longTerm &&
    settings.shortLossBps == null &&
    settings.thirtyLossBps == null
  const shock = limit?.adaptive?.shock
  const saving = limit?.adaptive?.saving
  const steps = costControlAudit(plan)
  const weekly = plan.correction?.costControl ?? steps.weekly
  const recent = plan.correction?.recentCost ?? steps.recent
  return (
    <div>
      <strong>
        付费率基准 {percent(plan.referenceRate)} · 下限 {percent(plan.floorRate)} · 方案预计{' '}
        {percent(plan.planRate)}
      </strong>
      <p>
        {result.uplift ? '付费率约束前推荐' : '原净收益抽样首选'} {name(plan.netAction)}。
        {plan.probeRate === 1
          ? '全量随机探索，只评估预计付费率，不调整分配。'
          : '常规流量分配 ' + plan.mix.map((x) => name(x.id) + ' ' + percent(x.share)).join('、') + '。'}
        {plan.probeRate > 0 && plan.probeRate < 1 && (
          <>
            另有 {percent(plan.probeRate)} {result.uplift ? '探索' : '独立监测'}流量，已计入预计付费率。
          </>
        )}
        {plan.reserve > 0 &&
          '考虑样本波动，额外预留最多 ' + (plan.reserve * 100).toFixed(2) + ' 个百分点。'}
        {plan.correction && (
          <>
            {plan.correction.extra > 0 ? (
              <>
                自动纠偏{plan.correction.mode === 'tighten' ? '收紧分流' : '逐步放松'}，额外预留最多{' '}
                {(plan.correction.extra * 100).toFixed(2)} 个百分点。
              </>
            ) : (
              '自动纠偏已取消额外预留，继续校准路径预测。'
            )}
            {Object.entries(plan.correction.discounts)
              .filter(([id]) => result.scores.some((s) => s.id === id))
              .map(([id, value]) => (
                <span key={id}>
                  {name(id)} 的预计付费率下调 {(value * 100).toFixed(2)} 个百分点。
                </span>
              ))}
          </>
        )}
        {plan.infeasible && plan.probeRate === 1 && '预计探索流量无法达到付费率下限。'}
        {plan.infeasible &&
          plan.probeRate < 1 &&
          (plan.lossLimit?.status === 'reduced'
            ? '当前损失上限内预计无法达到付费率下限。'
            : '当前候选路径预计无法达标，常规流量优先选择预计付费率最高的路径。')}
        {plan.partial &&
          (result.uplift
            ? '部分路径样本不足，仅参加探索，尚无观测的路径按零付费估计。'
            : '仅使用本次可选且已有样本的路径估计。')}
      </p>
      {guard && (
        <p>
          <strong>
            {guard.horizonBalance ? '多周期净收益平衡' : '净收益保护'} · 长期方案占比{' '}
            {percent(guard.longShare)}
          </strong>
          <small>
            每次决策预计净收益（短期参考方案 → 最终方案） · 短期 {money(guard.shortReference)} →{' '}
            {money(guard.shortPlanned)}
            {guard.thirtyReference != null && guard.thirtyPlanned != null && (
              <>
                {' '}
                · 30 天 {money(guard.thirtyReference)} → {money(guard.thirtyPlanned)}
              </>
            )}
          </small>
          {guard.horizonBalance && guard.ninetyReference != null && guard.ninetyPlanned != null && (
            <small>
              90 天累计净收益（长期参考方案 → 最终方案） · {money(guard.ninetyReference)} →{' '}
              {money(guard.ninetyPlanned)}。
              {guard.ninetyPlanned + 1e-7 <
              guard.ninetyReference - 0.05 * Math.max(0, guard.ninetyReference)
                ? '优先保障付费率，预计无法满足 90 天净收益保护目标。'
                : guard.ninetyLimited
                  ? '为控制 90 天预计损失，已限制分配给短期方案的流量。'
                  : '已检查 90 天预计损失，无需额外限制短期流量。'}
            </small>
          )}
          {automatic && !guard.horizonBalance && (
            <small>部分路径缺少成熟的 90 天样本，按默认 10% 上限保护近期净收益。</small>
          )}
          {guard.missingThirty && <small>30 天样本不足，本次未使用 30 天预计净收益。</small>}
          <small>以上为包含探索的分流估计，实际结算金额可能有偏差。</small>
        </p>
      )}
      {!guard && automatic && plan.probeRate < 1 && (
        <p>暂无可比较的长期方案，本次未启用多周期净收益平衡。</p>
      )}
      {shock && (
        <p>
          <strong>突降加速</strong> · 最近已结算的决策日，实际付费率低于下限{' '}
          {(shock.gap * 100).toFixed(2)} 个百分点，{name(shock.action)} 的实际付费率低于预测{' '}
          {(shock.overstatement * 100).toFixed(2)} 个百分点。本次允许按硬上限纠偏。
        </p>
      )}
      {limit && saving && (
        <p>
          <strong>恢复后降低纠偏成本</strong> · 自 {name(saving.action)} 突降当日起，累计付费率高于目标{' '}
          {(saving.surplusRate * 100).toFixed(2)}{' '}
          个百分点，最近两天均已达标。缩减额外预留后，预计付费率从 {percent(saving.beforeRate)} 调整为{' '}
          {percent(plan.planRate)}，预计净收益从 {money(saving.beforeNetCents)} 提升至{' '}
          {money(limit.planNetCents)}。相对原快速纠偏方案，预计节省{' '}
          {money(limit.planNetCents - saving.beforeNetCents)}。
        </p>
      )}
      {(weekly || recent) && (
        <p>
          <strong>纠偏成本控制</strong> · <CostControlSignal weekly={weekly} recent={recent} />
          {weekly && <CostControlStep label="7 日窗口" step={steps.weekly} />}
          {recent && <CostControlStep label="2 日窗口" step={steps.recent} />}
          {(steps.weekly || steps.recent) && '以上节省已计入恢复后预计节省总额。'}
        </p>
      )}
      {limit && <LimitDecision limit={limit} />}
    </div>
  )
}

function CorrectionStatus({ state, now }: { state?: PayCorrection; now: number }) {
  if (!state || now >= state.expires) return <p>暂无近期成熟反馈，等待完整决策日和归因窗口结束。</p>
  const label = {
    insufficient: '近 7 天可用样本不足 ' + correctionLimits.minSamples + ' 次，暂不纠偏',
    incomplete: '最近一日反馈覆盖率不足 ' + correctionLimits.coverageRequired * 100 + '%，暂停纠偏',
    stable: '无需纠偏',
    tighten: '正在收紧分流',
    release:
      state.adjustment?.costControl || state.adjustment?.recentCost
        ? '恢复后评估纠偏成本'
        : state.adjustment?.extra
          ? '正在逐步放松'
          : '仅保留路径预测校准',
  }[state.status]
  return (
    <p>
      当前模型 · {label}。{dateKey(state.through)} 已知结果覆盖 {percent(state.coverage)}，实际付费率{' '}
      {percent(state.latestRate)}，平均下限 {percent(state.latestFloor)}。 近 7 天可用样本{' '}
      {count(state.n)} 次，
      {state.n > 0 && (
        <>
          实际付费率 {percent(state.paid / state.n)}，平均下限 {percent(state.floor)}，
        </>
      )}
      含兼容轮次，不受页面筛选影响。
      {state.adjustment && state.adjustment.extra > 0 && (
        <>当前额外预留最多 {(state.adjustment.extra * 100).toFixed(2)} 个百分点。</>
      )}
      <CostControlSignal weekly={state.adjustment?.costControl} recent={state.adjustment?.recentCost} />
    </p>
  )
}

export function GuardReport({
  guard,
  incremental = false,
  m,
  state,
  now,
}: {
  guard: PayGuard
  incremental?: boolean
  m: ReturnType<typeof paySummary>
  state?: PayCorrection
  now: number
}) {
  return (
    <div>
      <strong>
        付费率约束 ·{' '}
        {m.gap === null
          ? '等待可评估样本'
          : m.gap < -1e-10
            ? '低于目标 ' + (-m.gap * 100).toFixed(2) + ' 个百分点'
            : '达到目标'}
      </strong>
      <p>
        {guardLabel(guard, incremental)}。可评估 {count(m.eligible)} 次，实际付费率 {percent(m.actual)}
        ，同期平均下限 {percent(m.floor)}。
      </p>
      <p>
        已规划 {count(m.planned)} 次 · 两条路径分流 {count(m.mixed)} 次 · 改变原选择 {count(m.changed)}{' '}
        次 · 预计无法达标 {count(m.infeasible)} 次{!incremental && <> · 监测抽样 {count(m.probes)} 次</>}
        {guard.autoCorrect && <> · 应用纠偏 {count(m.correcting)} 次</>}
      </p>
      {m.adaptiveCount > 0 && (
        <p>
          动态调整纠偏上限 {count(m.adaptiveCount)} 次，生效上限范围 {percent(m.minLimitBps / 10000)} 至{' '}
          {percent(m.maxLimitBps / 10000)}，平均 {percent(m.averageLimitBps / 10000)}。
          {m.shockCount != null && <>其中 {count(m.shockCount)} 次决策触发突降加速。</>}
        </p>
      )}
      {m.savingCount > 0 && (
        <p>
          恢复后缩减预留 {count(m.savingCount)} 次。相对原快速纠偏方案，预计共节省{' '}
          {money(m.savedAfterRecoveryCents)}。
          {m.controlCount > 0 && (
            <>
              其中 7 日窗口调整 {count(m.controlCount)} 次，贡献 {money(m.controlledCents)}。
            </>
          )}
          {m.recentSavingCount > 0 && (
            <>
              2 日窗口额外调整 {count(m.recentSavingCount)} 次，贡献 {money(m.recentSavedCents)}。
            </>
          )}
          {m.controlCount > 0 && m.recentSavingCount > 0 && '同一决策可能同时应用两项调整。'}
          按决策时的分流估算，实际净收益以结算结果为准。
        </p>
      )}
      {guard.maxCorrectionLossBps != null && m.correcting > 0 && (
        <p>
          纠偏成本 · 改用低成本组合 {count(m.substituted)} 次，降低纠偏幅度 {count(m.reduced)}{' '}
          次，其中因上限预计跌破付费率下限 {count(m.limitedBelowFloor)} 次。 相对关闭纠偏，预计损失合计{' '}
          {money(m.estimatedLossCents)}
          {m.estimatedLossRate != null && <>，占正基准净收益 {percent(m.estimatedLossRate)}</>}
          。相对无上限纠偏，预计保留 {money(m.retainedCents)}。均按决策时的分流方案估算。
        </p>
      )}
      {guard.autoCorrect && <CorrectionStatus state={state} now={now} />}
      <p>
        按生效决策统计，确认失败计未付费。排除无合格触达 {count(m.blocked)} 次、待结算或未归属{' '}
        {count(m.pending)} 次。
        {guard.referenceBps === undefined
          ? '动态基准排除冷启动决策。'
          : '固定基准包含已有结果的冷启动决策。'}
        冷启动共 {count(m.cold)} 次。请在各路径归因完成后复核整体表现。
      </p>
    </div>
  )
}
