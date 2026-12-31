import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { experimentArms, type Experiment, type Policy } from '@/lib/domain'
import { isLearningMode } from '@/lib/paths'
import { adaptiveDefaults, coldDefaults } from '@/lib/coffeebar-v310'
import { conversionPlan } from '@/lib/increment-validation'
import { ConfirmationEditor, confirmationIssue } from './confirmation'
import { count } from './ui'

const verificationDefaults = { baselinePercent: 0.5, targetPercent: 0.6, graceMinutes: 30 }

export function planFor(e: Experiment) {
  const v = e.verification
  return v && conversionPlan(e, v.baselinePercent / 100, v.targetPercent / 100)
}

export function ExperimentPlan({ config }: { config: Experiment }) {
  const v = config.verification
  const plan = planFor(config)
  if (!v || !plan) return null
  return (
    <p>
      {config.confirmation && '仅 AI 对人工的转化规划 · '}
      人工基线 {v.baselinePercent}% → AI 目标 {v.targetPercent}%，预计三组共需 {count(plan.total)} 人。
      AI 组至少 {count(plan.ai)} 人，人工策略组至少 {count(plan.comparison)} 人。 回执宽限期{' '}
      {v.graceMinutes} 分钟。
    </p>
  )
}

export function defaultExperiment(p: Policy): Experiment {
  return {
    ai: 40,
    manual: 40,
    holdout: 20,
    priority: p.actions.filter((a) => a.id !== 'no_action').map((a) => a.id),
  }
}

export function experimentIssue(p: Policy) {
  const e = p.experiment
  if (!e) return
  if (p.audienceSync || !isLearningMode(p.algorithm) || p.monitor)
    return '自动实验需使用本地学习算法和属性分流，并关闭独立路径预警。'
  if ([e.ai, e.manual, e.holdout].some((v) => !Number.isInteger(v) || v < 1 || v > 98))
    return '每组流量需填写 1 到 98 之间的整数。'
  if (e.ai + e.manual + e.holdout !== 100)
    return '当前流量合计 ' + (e.ai + e.manual + e.holdout) + '%，请调整至 100%。'
  if (!e.priority.length) return '请至少选择一条人工策略路径。'
  if (e.economics) {
    if (p.revenue) return '金额目标使用原有渠道与补贴成本，请先清除实验成本。'
    if (
      Object.values(e.economics).some(
        (v) => v != null && (!Number.isInteger(v) || v < 0 || v > 1_000_000_000),
      )
    )
      return '成本需填写 0 至 1000000000 的整数，单位为分。'
  }
  if (e.uplift) {
    const { minPerAction, minLiftPercent } = e.uplift
    if (
      p.algorithm !== 'contextual' ||
      p.mode !== 'realtime' ||
      p.revenue ||
      p.warmStart ||
      p.multiTouch ||
      p.learning === 'recent' ||
      p.actions.some(
        (a) =>
          (a.attributionFrom ?? 'decision') !== 'decision' ||
          (a.attributionHours ?? p.hours) !== p.hours,
      )
    )
      return '增量建模仅支持统一决策窗口的实时个性化转化实验，请关闭历史预热、多触点和近期优先。'
    if (!e.verification || !e.coldStart?.explorePercent)
      return '增量建模需要执行对账、冷启动保护和 1% 至 50% 的随机探测比例。'
    if (!Number.isInteger(minPerAction) || minPerAction < 1 || minPerAction > 100000)
      return '每条路径最低样本数须为 1 至 100000 的整数。'
    if (!Number.isFinite(minLiftPercent) || minLiftPercent < 0 || minLiftPercent > 100)
      return '最低增量须为 0 至 100 个百分点。'
  }
  if (e.verification) {
    if (p.revenue) return '增量验证仅适用于转化率目标，请先关闭验证。'
    const { graceMinutes } = e.verification
    if (!Number.isInteger(graceMinutes) || graceMinutes < 1 || graceMinutes > 10080)
      return '回执宽限期须为 1 至 10080 分钟的整数。'
    if (!planFor(e)) return '请填写 0% 到 100% 之间的转化率，并确保 AI 目标高于人工基线且样本量可估算。'
  }
  if (e.coldStart) {
    const { minSamples, explorePercent } = e.coldStart
    if (p.revenue) return '冷启动保护仅适用于转化率目标，请先关闭保护。'
    if (
      !Number.isInteger(minSamples) ||
      minSamples < 1 ||
      minSamples > 100000 ||
      !Number.isInteger(explorePercent) ||
      explorePercent < 0 ||
      explorePercent > 50
    )
      return '冷启动样本门槛须为 1 至 100000 的整数，探索比例须为 0 至 50 的整数。'
  }
  return confirmationIssue(p)
}

export function ExperimentEditor({ p, set }: { p: Policy; set: (v?: Experiment) => void }) {
  const e = p.experiment
  const allowed = isLearningMode(p.algorithm) && !p.audienceSync && !p.monitor
  const label = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  const arms = ['ai', 'manual', 'holdout'] as const
  function move(index: number, delta: number) {
    if (!e) return
    const priority = e.priority.slice()
    priority.splice(index + delta, 0, ...priority.splice(index, 1))
    set({ ...e, priority })
  }
  return (
    <section className="experiment-editor stack">
      <label className="row">
        <input
          type="checkbox"
          checked={!!e}
          disabled={!e && !allowed}
          onChange={(event) => set(event.target.checked ? defaultExperiment(p) : undefined)}
        />
        开启三组自动实验
      </label>
      {e ? (
        <>
          <small>
            同一玩家在本轮只入组一次。AI 自主选路，人工策略作为主对照，不触达组衡量自然转化。
          </small>
          <div className="arm-inputs">
            {arms.map((arm) => (
              <label key={arm}>
                {experimentArms[arm]}（%）
                <input
                  type="number"
                  min={1}
                  max={98}
                  step={1}
                  value={e[arm] || ''}
                  onChange={(event) => set({ ...e, [arm]: Number(event.target.value) })}
                />
              </label>
            ))}
          </div>
          <div className="arm-strip" aria-hidden>
            {arms.map((arm) => (
              <i key={arm} style={{ flexGrow: Math.max(0, e[arm]) }} />
            ))}
          </div>
          <label className="row">
            <input
              type="checkbox"
              checked={!!e.uplift}
              disabled={!!p.revenue && !e.uplift}
              onChange={(event) =>
                set(
                  event.target.checked
                    ? {
                        ...e,
                        uplift: { minPerAction: 30, minLiftPercent: 0 },
                        verification: e.verification ?? verificationDefaults,
                        coldStart: {
                          ...(e.coldStart ?? adaptiveDefaults),
                          explorePercent: e.coldStart?.explorePercent || adaptiveDefaults.explorePercent,
                        },
                      }
                    : {
                        ...e,
                        uplift: undefined,
                        confirmation: undefined,
                        adaptiveLearning: undefined,
                        optimization: undefined,
                      },
                )
              }
            />
            Uplift 增量建模
          </label>
          <small>
            {e.adaptiveLearning ? (
              '按相同可选动作分层，比较每条路径与不触达的预期差额。'
            ) : (
              <>
                适用于实时个性化转化实验。AI
                估计每条路径相对不触达的转化率提升，模型接管后只向预计提升为正且达到门槛的用户发送。
                {e.uplift && '启用后保留固定比例的随机探测，同时开启执行对账和冷启动保护。'}
              </>
            )}
          </small>
          {e.uplift && (
            <div className="fields">
              {(
                [
                  ['minPerAction', '每条路径最低样本数'],
                  ['minLiftPercent', '最低增量（百分点）'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    type="number"
                    min={key === 'minPerAction' ? 1 : 0}
                    max={key === 'minPerAction' ? 100000 : 100}
                    step={key === 'minPerAction' ? 1 : 'any'}
                    disabled={
                      key === 'minLiftPercent' &&
                      e.adaptiveLearning?.objective === 'incremental_net_value'
                    }
                    value={Number.isNaN(e.uplift![key]) ? '' : e.uplift![key]}
                    onChange={(event) =>
                      set({
                        ...e,
                        uplift: { ...e.uplift!, [key]: event.target.valueAsNumber },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          )}
          <label className="row">
            <input
              type="checkbox"
              checked={!!e.verification}
              disabled={!!e.uplift || (!!p.revenue && !e.verification)}
              onChange={(event) =>
                set({
                  ...e,
                  verification: event.target.checked ? verificationDefaults : undefined,
                })
              }
            />
            Hermes 执行对账与增量验证
          </label>
          {e.verification && (
            <>
              <small>
                请接入 Hermes 执行回执。下列默认转化率为示例，请按预期填写。发布后锁定主比较与样本计划。
              </small>
              <div className="arm-inputs">
                {(
                  [
                    ['baselinePercent', '人工基线（%）'],
                    ['targetPercent', 'AI 目标（%）'],
                    ['graceMinutes', '回执宽限期（分钟）'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      min={key === 'graceMinutes' ? 1 : 0}
                      max={key === 'graceMinutes' ? 10080 : 100}
                      step={key === 'graceMinutes' ? 1 : 'any'}
                      value={Number.isNaN(e.verification![key]) ? '' : e.verification![key]}
                      onChange={(event) =>
                        set({
                          ...e,
                          verification: { ...e.verification!, [key]: event.target.valueAsNumber },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="preview" aria-live="polite">
                <ExperimentPlan config={e} />
                <small>
                  按当前分流比例估算 AI 与人工策略的转化率差异，双侧显著性水平 5%，检验功效 80%，
                  对三次比较做校正。不触达组计入预计总人数。
                </small>
              </div>
            </>
          )}
          {e.uplift && <ConfirmationEditor p={p} set={set} />}
          {(!p.revenue || e.economics) && (
            <>
              <strong>
                增量 ROI 成本{e.confirmation?.mode === 'commercial' ? '（必填）' : '（选填）'}
              </strong>
              <div className="fields">
                {(
                  [
                    ['sendCostCents', '单次发送成本（分）'],
                    ['aiCostCents', '每位 AI 用户额外成本（分）'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      min={0}
                      max={1_000_000_000}
                      step={1}
                      placeholder={key === 'sendCostCents' || e.confirmation ? '未知' : '默认 0'}
                      value={e.economics?.[key] ?? ''}
                      onChange={(event) => {
                        const economics = { ...e.economics }
                        if (!event.target.value) delete economics[key]
                        else economics[key] = event.target.valueAsNumber
                        set({ ...e, economics: Object.keys(economics).length ? economics : undefined })
                      }}
                    />
                  </label>
                ))}
              </div>
              <small>
                按实际发送次数计费。免费发送请填 0，留空表示未知。AI 额外成本按 AI 组入组人数计费，
                {e.confirmation ? '留空表示未知' : '默认 0'}。
                仅在收入和成本可核实且增量成本为正时计算增量 ROI。
              </small>
            </>
          )}
          <strong>人工策略执行顺序</strong>
          <small>
            从上到下选第一条符合授权、频控和预算的路径。都不可用时不发，仍计入人工组。
            {e.coldStart && 'AI 组沿用人工策略时也按此顺序选路。'}
          </small>
          {e.priority.map((id, i) => (
            <div className="row" key={id}>
              <span>
                {i + 1}　{label(id)}
              </span>
              <button
                className="icon"
                aria-label={'上移 ' + label(id)}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                className="icon"
                aria-label={'下移 ' + label(id)}
                disabled={i === e.priority.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
              <button
                className="icon"
                aria-label={'移除 ' + label(id)}
                onClick={() => set({ ...e, priority: e.priority.filter((a) => a !== id) })}
              >
                <X />
              </button>
            </div>
          ))}
          <div className="row">
            {p.actions
              .filter((a) => a.id !== 'no_action' && !e.priority.includes(a.id))
              .map((a) => (
                <button key={a.id} onClick={() => set({ ...e, priority: [...e.priority, a.id] })}>
                  <Plus />
                  添加 {a.name}
                </button>
              ))}
          </div>
          <label className="row">
            <input
              type="checkbox"
              checked={!!e.coldStart}
              disabled={!!e.uplift || (!!p.revenue && !e.coldStart)}
              onChange={(event) =>
                set({
                  ...e,
                  coldStart: event.target.checked
                    ? { ...(p.id === 'coffeebar_0682' ? adaptiveDefaults : coldDefaults) }
                    : undefined,
                })
              }
            />
            AI 组冷启动保护
          </label>
          {e.coldStart && (
            <div className="stack">
              {!e.uplift && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={!!e.coldStart.adaptive}
                    onChange={(event) =>
                      set({ ...e, coldStart: { ...e.coldStart!, adaptive: event.target.checked } })
                    }
                  />
                  自适应冷启动
                </label>
              )}
              <div className="fields">
                <label>
                  最低有效样本数
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={e.coldStart.minSamples || ''}
                    onChange={(event) =>
                      set({
                        ...e,
                        coldStart: { ...e.coldStart!, minSamples: Number(event.target.value) },
                      })
                    }
                  />
                </label>
                <label>
                  {e.uplift
                    ? '随机探测比例（%）'
                    : e.coldStart.adaptive
                      ? '探索上限（%）'
                      : '探索比例（%）'}
                  <input
                    type="number"
                    min={e.uplift ? 1 : 0}
                    max={50}
                    value={e.coldStart.explorePercent}
                    onChange={(event) =>
                      set({
                        ...e,
                        coldStart: { ...e.coldStart!, explorePercent: Number(event.target.value) },
                      })
                    }
                  />
                </label>
              </div>
              <small>
                {e.adaptiveLearning ? (
                  e.confirmation?.mode === 'pilot' ? (
                    '填写初始随机探测上限。样本充足并通过校准后上限降至 15%，通过保留验证后降至 5%。缺少画像时不探测，候选不接管。'
                  ) : (
                    '确认轮固定使用此探测比例。模型只在有验证支持的资格层参与选路。'
                  )
                ) : e.uplift ? (
                  <>
                    有可用画像的 AI 组用户中，{e.coldStart.explorePercent}%
                    随机分配至可选路径（含不触达）。
                    仅用同一可选路径组合的随机样本学习。总量及每条路径均达到门槛，且转化与未转化至少各 5
                    人后才按增量选路。 缺少画像或样本不足时，非探测用户沿用人工策略。
                  </>
                ) : e.coldStart.adaptive ? (
                  <>
                    {p.algorithm === 'contextual'
                      ? '保护期内按画像完整度调整探索概率。缺少可用画像时沿用人工策略。'
                      : '全局策略不依赖个人画像，按完整画像计算探索概率。'}
                    受保护用户探索其他合格路径（含不触达）的概率不超过 {e.coldStart.explorePercent}%。
                    本轮有效 AI
                    样本达到门槛后，仍无转化会逐步减少探索。出现转化后，按决策置信度逐步交由模型选路。
                  </>
                ) : (
                  <>
                    保护期内，约 {100 - e.coldStart.explorePercent}% 的 AI
                    组用户沿用人工策略，其余用户探索其他合格路径（含不触达）。本轮有效 AI
                    样本达到门槛且至少有一次转化后放开。
                    {p.algorithm === 'contextual' && '缺少可用画像的用户继续受保护。'}
                  </>
                )}{' '}
                人工组和不触达组不参与学习。
              </small>
            </div>
          )}
          <small>
            窗口从入组开始统一计算 {p.hours} 小时。当前主指标为
            {p.revenue ? '人均净收益' : p.event + ' 转化率'}，可在「转化目标」中调整。
          </small>
        </>
      ) : (
        <small>
          {allowed
            ? '默认由 Hermes 分组。开启后，工作台接收全量目标人群并自动比较三组表现。'
            : '仅适用于未开启独立路径预警的本地学习算法和属性分流。'}
        </small>
      )}
    </section>
  )
}
