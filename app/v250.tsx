import { useId } from 'react'
import {
  hasDifferentWindows,
  modelWindow,
  money,
  percent,
  upliftRequirement,
  usesReceipts,
  v250Defaults,
  v262Defaults,
  v295Defaults,
  type Decision,
  type Evaluation,
  type Policy,
  type Score,
} from '@/lib/domain'
import { count, Select } from './ui'

type Uplift = NonNullable<NonNullable<Policy['revenue']>['uplift']>
type Settings = NonNullable<Uplift['v250']>
const options = [
  ['stability', '持续学习与恢复', '用近期已结算的表现识别路径失效，保留探索机会以发现恢复。'],
  [
    'fastRecovery',
    '快速恢复（V2.5.1）',
    '渠道失效后加快复核，仍需本分群的触达与对照样本。保持已设探索上限。关闭后回到 V2.5.0。',
  ],
  ['hierarchy', '分层贝叶斯', '小样本分群参考其他分群的证据，降低估计波动。'],
  ['exploration', '动态探索', '按路径表现和预计机会成本调整探索流量。随机触达仍会产生费用。'],
  ['individual', '个体增量', '用决策前的数值特征估计个人差异。缺少有效特征时沿用分群估计。'],
  [
    'longTerm',
    '长期价值',
    '在窗口内净收益之外，计入窗口结束至第 90 天的预计增量净收益。成熟数据不足时只用短期估计。',
  ],
  ['explain', '决策解释', '在决策详情记录推荐理由和特征贡献。关闭后仍保留分配概率。'],
] as const

type VersionFlags = Pick<
  Settings,
  | 'integrated'
  | 'adaptive'
  | 'responsive'
  | 'intelligent'
  | 'balanced'
  | 'sparseEvidence'
  | 'horizonBalance'
  | 'preciseCredit'
  | 'earlyGuard'
> & {
  fastRecovery?: unknown
}

export function jointVersion(settings?: VersionFlags) {
  if (settings?.earlyGuard) return 'V2.9.9'
  if (settings?.preciseCredit) return 'V2.9.8'
  if (settings?.horizonBalance) return 'V2.9.7'
  if (settings?.sparseEvidence) return 'V2.9.6'
  if (settings?.balanced) return 'V2.9.5'
  if (settings?.intelligent) return 'V2.8.0'
  if (settings?.responsive) return 'V2.7.0'
  if (settings?.adaptive) return 'V2.6.5'
  if (settings?.integrated) return 'V2.6.2'
  return settings?.fastRecovery ? 'V2.5.1' : 'V2.5.0'
}

const releases = {
  'V2.9.5': 'V2.9.5 · 净收益保护与共享预算',
  'V2.9.6': 'V2.9.6 · 小流量恢复增强',
  'V2.9.7': 'V2.9.7 · 长期价值动态平衡',
  'V2.9.8': 'V2.9.8 · 同金额订单归因',
  'V2.9.9': 'V2.9.9 · 首日付费率保护',
}
const automatic = (s: Settings) => s.horizonBalance && s.shortLossBps == null && s.thirtyLossBps == null

export function v250Label(settings: Settings) {
  return [
    jointVersion(settings),
    ...(settings.earlyGuard ? ['首日付费率保护'] : []),
    ...(settings.preciseCredit ? ['同金额订单归因'] : []),
    ...(settings.sparseEvidence ? ['小流量恢复增强'] : []),
    ...(settings.balanced ? ['净收益保护与共享预算'] : []),
    ...(settings.balanced && settings.longTerm
      ? automatic(settings)
        ? ['长期价值动态平衡']
        : [
            '短期损失上限 ' + percent((settings.shortLossBps ?? v295Defaults.shortLossBps) / 10000),
            '30 天损失上限 ' + percent((settings.thirtyLossBps ?? v295Defaults.thirtyLossBps) / 10000),
          ]
      : []),
    ...(settings.balanced && settings.sharedDailyCents != null
      ? ['共享日预算 ' + money(settings.sharedDailyCents)]
      : []),
    ...(settings.intelligent ? ['同价归因与智能迁移'] : []),
    ...(settings.responsive ? ['小时减发与小流量恢复'] : []),
    ...(settings.adaptive ? ['放量保护与动态归因'] : []),
    ...(settings.integrated ? ['联合归因与分群恢复'] : []),
    ...options
      .filter(([key]) => settings[key])
      .map(([key, label]) => (key === 'fastRecovery' ? '快速恢复' : label)),
    ...(settings.donorId
      ? ['冷启动来源 ' + settings.donorId]
      : settings.intelligent
        ? ['自动筛选来源']
        : []),
  ].join(' · ')
}

export function V250Controls({
  p,
  set,
  sources,
}: {
  p: Policy
  set: (next: Uplift) => void
  sources: Pick<Policy, 'id' | 'name'>[]
}) {
  const lossOptions = useId()
  const revenue = p.revenue
  if (!revenue) return null
  const config = revenue.uplift
  const settings = config?.v250
  const base = { exploreBps: config?.exploreBps ?? 1000, minSamples: config?.minSamples ?? 100 }
  const hours = modelWindow(p)
  const active = { ...base, v250: { ...v250Defaults, longTerm: hours < 90 * 24 } }
  const integrated = {
    ...base,
    v250: settings
      ? { ...settings, stability: true, fastRecovery: true, integrated: true }
      : { ...v262Defaults, longTerm: hours < 90 * 24 },
  }
  const adaptive = { ...base, v250: { ...integrated.v250, adaptive: true } }
  const responsive = { ...base, v250: { ...adaptive.v250, responsive: true } }
  const intelligent = { ...base, v250: { ...responsive.v250, intelligent: true } }
  const balanced = {
    ...base,
    v250: {
      ...intelligent.v250,
      balanced: true,
      shortLossBps: settings?.shortLossBps ?? v295Defaults.shortLossBps,
      thirtyLossBps: settings?.thirtyLossBps ?? v295Defaults.thirtyLossBps,
    },
  }
  const validate = (uplift: Uplift) => upliftRequirement({ ...p, revenue: { ...revenue, uplift } })
  const issue = validate(active)
  const integratedIssue = validate(integrated)
  const adaptiveIssue = validate(adaptive)
  const responsiveIssue = validate(responsive)
  const intelligentIssue = validate(intelligent)
  const balancedIssue = validate(balanced)
  const needsIntegrated = !!p.multiTouch || hasDifferentWindows(p) || usesReceipts(p)
  const keepIntegrated = settings?.integrated && needsIntegrated
  const update = (values: Partial<Settings>) => {
    if (!settings) return
    const next = { ...settings, ...values }
    if (!next.integrated) delete next.integrated
    if (!next.integrated || !next.adaptive) delete next.adaptive
    if (!next.adaptive || !next.responsive) delete next.responsive
    if (!next.responsive || !next.intelligent) delete next.intelligent
    if (!next.intelligent || !next.balanced) {
      delete next.balanced
      delete next.sparseEvidence
      delete next.horizonBalance
      delete next.preciseCredit
      delete next.earlyGuard
      delete next.shortLossBps
      delete next.thirtyLossBps
      delete next.sharedDailyCents
    }
    for (const k of ['sparseEvidence', 'horizonBalance', 'preciseCredit', 'earlyGuard'] as const)
      if (!next[k]) delete next[k]
    if (next.shortLossBps == null) delete next.shortLossBps
    if (next.thirtyLossBps == null) delete next.thirtyLossBps
    if (!next.stability || !next.fastRecovery) delete next.fastRecovery
    set({ ...base, v250: next })
  }
  const choices = new Map(sources.filter((v) => v.id !== p.id).map((v) => [v.id, v.name + ' · ' + v.id]))
  if (settings?.donorId && !choices.has(settings.donorId))
    choices.set(settings.donorId, settings.donorId + '（未找到）')
  return (
    <>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings}
            disabled={keepIntegrated || (!settings && !!issue)}
            onChange={(e) =>
              set(
                e.target.checked
                  ? active
                  : {
                      ...base,
                      ...(p.features.some((f) => !f.eligibilityOnly && f.type === 'number') && {
                        individual: true,
                      }),
                    },
              )
            }
          />
          {jointVersion(settings)} 联合决策
        </label>
        <small>
          {settings
            ? 'Hermes 继续控制发送时间和频次。关闭联合决策后使用基础增量设置。'
            : ((needsIntegrated ? '当前归因设置需要 V2.6.2 或更高版本，请使用下方开关。' : issue) ??
              '按增量净收益选路，同时约束付费率。启用后替换旧版增量开关，保留探索比例和样本门槛。')}
        </small>
      </div>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings?.integrated}
            disabled={
              settings?.adaptive || keepIntegrated || (!settings?.integrated && !!integratedIssue)
            }
            onChange={(e) => (e.target.checked ? set(integrated) : update({ integrated: false }))}
          />
          {settings?.adaptive ? '联合归因与分群恢复' : '联合归因与分群恢复（V2.6.2）'}
        </label>
        <small>
          {settings?.integrated
            ? '不同分群可独立恢复放量。可在「候选路径」设置分路径时长、发送或送达回执及多触点上下文。'
            : (integratedIssue ??
              '同时开启联合决策、持续学习与快速恢复。保留探索上限和现有归因设置，支持按分群恢复放量。')}
          {settings?.integrated &&
            !settings.adaptive &&
            (keepIntegrated
              ? '回退前，请先在「候选路径」关闭多触点，统一各路径窗口并改为从决策生效起算。'
              : '关闭此项回到 V2.5.1。')}
          {keepIntegrated &&
            !settings?.adaptive &&
            revenue.costs?.some((c) => c.billing === 'sent') &&
            '当前有按实际发送计费的路径，回退前还需调整计费时点。'}
        </small>
      </div>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings?.adaptive}
            disabled={settings?.responsive || (!settings?.adaptive && !!adaptiveIssue)}
            onChange={(e) => (e.target.checked ? set(adaptive) : update({ adaptive: false }))}
          />
          {settings?.responsive ? '放量保护与动态归因' : '放量保护与动态归因（V2.6.5）'}
        </label>
        <small>
          {adaptiveIssue ??
            '渠道失效后加快减发，恢复后复核放量表现。结合历史关联订单和不触达对照识别自然付费，证据不足时沿用原归因窗口。'}
          {!settings?.responsive &&
            (settings?.adaptive
              ? '关闭此项回到 V2.6.2，保留分路径窗口、回执和多触点设置。'
              : !adaptiveIssue && '同时开启联合归因、持续学习和快速恢复，保留原探索上限与归因设置。')}
        </small>
      </div>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings?.responsive}
            disabled={settings?.intelligent || (!settings?.responsive && !!responsiveIssue)}
            onChange={(e) => (e.target.checked ? set(responsive) : update({ responsive: false }))}
          />
          {settings?.intelligent ? '小时减发与小流量恢复' : '小时减发与小流量恢复（V2.7.0）'}
        </label>
        <small>
          {responsiveIssue ??
            '按小时检查执行和付费表现，异常时减少分配，保留随机探索。小流量和局部分群可跨日积累恢复证据。联合模型的历史样本权重每 90 天减半。'}
          {!settings?.intelligent &&
            (settings?.responsive
              ? '关闭此项回到 V2.6.5。'
              : !responsiveIssue && '同时开启放量保护与动态归因，保留探索上限和归因设置。')}
        </small>
      </div>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings?.intelligent}
            disabled={settings?.balanced || (!settings?.intelligent && !!intelligentIssue)}
            onChange={(e) => (e.target.checked ? set(intelligent) : update({ intelligent: false }))}
          />
          {settings?.balanced ? '同价归因与智能迁移' : '同价归因与智能迁移（V2.8.0）'}
        </label>
        <small>
          {intelligentIssue ??
            '对同金额订单优先核对来源，再结合成交时延与触达历史判断。开启长期价值后，可用覆盖完整的 90 天数据自动计算后续净收益。'}
          {!intelligentIssue && !settings?.donorId && '未指定冷启动来源时，自动筛选兼容画布。'}
          {!settings?.balanced &&
            (settings?.intelligent
              ? '关闭此项回到 V2.7.0。'
              : !intelligentIssue && '同时开启小时减发与小流量恢复。')}
        </small>
      </div>
      <div>
        <label className="row">
          <input
            type="checkbox"
            checked={!!settings?.balanced}
            disabled={!settings?.balanced && !!balancedIssue}
            onChange={(e) => (e.target.checked ? set(balanced) : update({ balanced: false }))}
          />
          净收益保护与共享预算（V2.9.5）
        </label>
        <small>
          {balancedIssue ??
            (settings?.balanced
              ? '关闭此项回到 V2.8.0，清除以下损失上限和共享日预算，保留各路径限额。'
              : '同时开启同价归因与智能迁移等前置能力，保留现有探索设置和路径限额。')}
        </small>
      </div>
      {settings?.balanced && (
        <>
          <label>
            联合决策版本
            <Select
              label="联合决策版本"
              value={jointVersion(settings)}
              options={releases}
              onChange={(version) =>
                update({
                  sparseEvidence: version >= 'V2.9.6',
                  horizonBalance: version >= 'V2.9.7',
                  preciseCredit: version >= 'V2.9.8',
                  earlyGuard: version >= 'V2.9.9',
                  ...(version < 'V2.9.7' && {
                    shortLossBps: balanced.v250.shortLossBps,
                    thirtyLossBps: balanced.v250.thirtyLossBps,
                  }),
                })
              }
            />
            <small>
              各版本包含前序能力。切换保留已有手工上限和预算。
              {settings.sparseEvidence && '小流量恢复时分群独立确认，并减少恢复后的探索。'}
              {settings.preciseCredit && '同价订单结合渠道响应和自然付费时延校准。'}
              {settings.earlyGuard && '首日观察发送失败和早期付费，证据充分时提前减发。'}
            </small>
          </label>
          {settings.horizonBalance && (
            <div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={!!automatic(settings)}
                  disabled={!settings.longTerm}
                  onChange={(e) =>
                    update(
                      e.target.checked
                        ? { shortLossBps: undefined, thirtyLossBps: undefined }
                        : { shortLossBps: 1000, thirtyLossBps: 1000 },
                    )
                  }
                />
                长期价值动态平衡
              </label>
              <small>
                开启后取代手工上限，结合短期和 30 天回款分流，力争将预计 90
                天价值相对长期方案的损失控制在 5% 内。证据不完整时沿用固定保护。关闭后两项上限重设为
                10%。
              </small>
            </div>
          )}
          {!automatic(settings) && (
            <>
              <div className="fields">
                {(['shortLossBps', 'thirtyLossBps'] as const).map((key) => (
                  <label key={key}>
                    {key === 'shortLossBps' ? '短期' : '30 天'}净收益损失上限（%）
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.01}
                      list={lossOptions}
                      disabled={!settings.longTerm}
                      value={balanced.v250[key] / 100}
                      onChange={(e) => update({ [key]: Math.round(Number(e.target.value) * 100) })}
                    />
                  </label>
                ))}
              </div>
              <datalist id={lossOptions}>
                {[0, 5, 10, 15, 20].map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <small>
                {settings.longTerm
                  ? '以满足相同付费率约束的短期方案为参考，限制引入长期价值后预计净收益的降幅。可填 0–100%，0 表示不接受下降。30 天样本不足时只检查短期。目标冲突时优先保障付费率，实际结算可能有偏差。'
                  : '开启下方「长期价值」后应用这两项上限。共享日预算可独立使用。'}
              </small>
            </>
          )}
          <label>
            跨渠道共享日预算（分，可选）
            <input
              type="number"
              min={0}
              max={1_000_000_000}
              step={1}
              placeholder="留空不限制共享额度"
              value={settings.sharedDailyCents ?? ''}
              onChange={(e) =>
                update({ sharedDailyCents: e.target.value === '' ? undefined : Number(e.target.value) })
              }
            />
            <small>
              按北京时间自然日统计，本策略所有路径共用。每次按路径预算单价与短信加渠道费中的较高值预留，另加触达即发的礼包成本。支付后核销的费用另计。
              {settings.sharedDailyCents === 0
                ? '当前仅允许不触达或预留费用为零的路径。'
                : '当花费快于时间或批量进度时，优先选择每分预算预计增量净收益更高的路径。'}
            </small>
          </label>
        </>
      )}
      {settings && (
        <>
          {options.map(([key, label, hint]) => (
            <div key={key}>
              <label className="row">
                <input
                  type="checkbox"
                  checked={!!settings[key]}
                  disabled={
                    (key === 'fastRecovery' && !settings.stability) ||
                    (!!settings.integrated && (key === 'fastRecovery' || key === 'stability'))
                  }
                  onChange={(e) => update({ [key]: e.target.checked })}
                />
                {settings.integrated && key === 'fastRecovery' ? '快速恢复' : label}
              </label>
              <small>
                {settings.integrated && key === 'fastRecovery'
                  ? jointVersion(settings) + ' 需要持续学习与快速恢复。保持已设探索上限。'
                  : hint}
                {key === 'fastRecovery' &&
                  (!settings.stability
                    ? '请先开启持续学习与恢复。'
                    : settings.hierarchy
                      ? '可参考同一渠道在兼容分群中的恢复证据。'
                      : '分层贝叶斯已关闭，仅使用本分群证据。')}
              </small>
            </div>
          ))}
          <label>
            跨画布冷启动来源
            <Select
              label="跨画布冷启动来源"
              value={settings.donorId ?? ''}
              onChange={(id) => update({ donorId: id || undefined })}
              options={{
                '': settings.intelligent ? '自动筛选兼容画布' : '不迁移',
                ...Object.fromEntries(choices),
              }}
            />
            <small>
              {settings.intelligent &&
                (settings.donorId
                  ? '只使用指定来源，若不兼容则跳过迁移。'
                  : settings.balanced
                    ? '按分群筛选最多 3 个兼容来源，证据不足或与本画布表现冲突时跳过迁移。'
                    : '最多选取 3 个对最优路径判断一致的来源。证据不足或与本画布表现冲突时跳过迁移。')}
              仅使用兼容策略的随机分配历史。显式重置时不继承。
              {settings.explain && '是否采用可在决策详情核对。'}
            </small>
          </label>
        </>
      )}
    </>
  )
}

const reasons = {
  explore: '随机探索',
  pay_guard: '付费率约束调整',
  no_action: '没有证据充分的正增量路径，主动不触达',
  value: '预计增量净收益最优',
}

export function V250Reason({
  log,
  name,
}: {
  log: NonNullable<NonNullable<Evaluation['uplift']>['v250']>
  name: (id: string) => string
}) {
  return (
    <p>
      <strong>
        {jointVersion(log)} · {reasons[log.reason]}
      </strong>
      <small>
        付费率约束前推荐「{name(log.best)}」。
        {log.longTerm ? '已计入长期价值。' : '本次仅按短期收益估计。'}
        {log.transferred && '已采用跨画布历史。'}
        本次分配的预计探索机会成本 {money(log.exploreLossCents)}。
      </small>
      {!!log.drift.length && <small>检测到表现变化 · {log.drift.map(name).join('、')}</small>}
      {!!log.recovered.length && <small>表现恢复 · {log.recovered.map(name).join('、')}</small>}
      {!!log.hourly?.length && <small>小时减发中 · {log.hourly.map(name).join('、')}</small>}
      {!!log.sparse?.length && <small>小流量或局部分群恢复 · {log.sparse.map(name).join('、')}</small>}
      {!!log.fastRecovery?.reviewing.length && (
        <small>失效后复核中 · {log.fastRecovery.reviewing.map(name).join('、')}</small>
      )}
      {!!log.fastRecovery?.pooled.length && (
        <small>
          结合本分群与兼容分群的证据加快恢复 · {log.fastRecovery.pooled.map(name).join('、')}
        </small>
      )}
      {log.touchMatched && (
        <small>
          {log.touchMatched.length
            ? '匹配历史触达上下文的路径 · ' + log.touchMatched.map(name).join('、')
            : '没有路径匹配可用的触达上下文，沿用分群估计。'}
        </small>
      )}
    </p>
  )
}

export function V250Estimate({
  estimate,
  signed,
}: {
  estimate: NonNullable<NonNullable<Score['uplift']>['v250']>
  signed: (value: number) => string
}) {
  const { shortCents, futureCents, combinedCents, donorWeight, priorWeight, contributions } = estimate
  return (
    <>
      <strong>{combinedCents == null ? '样本不足' : signed(combinedCents)}</strong>
      {shortCents != null && <small>窗口内 {signed(shortCents)}</small>}
      {futureCents != null && <small>窗口后至第 90 天 {signed(futureCents)}</small>}
      {priorWeight > 0 && <small>分层先验权重 {percent(priorWeight)}</small>}
      {donorWeight > 0 && <small>历史迁移权重 {percent(donorWeight)}</small>}
      {contributions.length > 0 && (
        <details>
          <summary>相比分群的特征贡献</summary>
          {contributions.map(({ feature, cents }) => (
            <small key={feature}>
              {feature} {signed(cents)}
            </small>
          ))}
        </details>
      )}
    </>
  )
}

export function V250Diagnostics({ rows }: { rows: Pick<Decision, 'eval' | 'creditAudit'>[] }) {
  const releaseCounts = new Map<string, number>()
  let explained = 0,
    total = 0,
    value = 0,
    donor = 0,
    drift = 0,
    recovered = 0,
    fast = 0,
    balanced = 0,
    guarded = 0,
    reduced = 0,
    missingThirty = 0,
    intelligent = 0,
    responsive = 0,
    hourly = 0,
    sparse = 0,
    timing = 0,
    adaptive = 0,
    integrated = 0,
    context = 0,
    matched = 0,
    reviewing = 0,
    pooled = 0,
    cost = 0
  for (const row of rows) {
    const allocation = row.eval.uplift
    if (!allocation) continue
    total++
    const guard = row.eval.payPlan?.valueGuard
    if (guard) {
      guarded++
      if (guard.longShare < 1) reduced++
      if (guard.missingThirty) missingThirty++
    }
    timing += row.creditAudit?.ambiguousTiming ?? 0
    const log = allocation.v250
    if (!log) continue
    explained++
    if (log.longTerm) value++
    if (log.transferred) donor++
    if (log.drift.length) drift++
    if (log.recovered.length) recovered++
    if (log.balanced) {
      balanced++
      const version = jointVersion(log)
      releaseCounts.set(version, (releaseCounts.get(version) ?? 0) + 1)
    } else if (log.intelligent) intelligent++
    else if (log.responsive) responsive++
    else if (log.adaptive) adaptive++
    else if (log.integrated) integrated++
    if (log.hourly?.length) hourly++
    if (log.sparse?.length) sparse++
    if (log.touchMatched) {
      context++
      if (log.touchMatched.length) matched++
    }
    if (log.fastRecovery) {
      fast++
      if (log.fastRecovery.reviewing.length) reviewing++
      if (log.fastRecovery.pooled.length) pooled++
    }
    cost += log.exploreLossCents
  }
  if (!total) return null
  return (
    <p>
      决策解释覆盖 {count(explained)} / {count(total)} 条。
      {timing > 0 && (
        <small>同价订单中有 {count(timing)} 笔来源不明，保留实际支付，未计入渠道响应。</small>
      )}
      {guarded > 0 && (
        <small>
          {count(guarded)} 条决策检查了预计净收益，其中 {count(reduced)} 条降低了长期方案占比，
          {count(missingThirty)} 条因 30 天样本不足只检查短期。
        </small>
      )}
      {explained > 0 && (
        <>
          其中 {count(value)} 条计入长期价值，{count(donor)} 条采用跨画布历史。
          {Array.from(releaseCounts, ([version, n]) => (
            <small key={version}>
              {releases[version as keyof typeof releases]} · {count(n)} 条决策。
            </small>
          ))}
          {intelligent > 0 && <small>V2.8.0 同价归因与智能迁移 · {count(intelligent)} 条决策。</small>}
          {responsive > 0 && <small>V2.7.0 小时减发与小流量恢复 · {count(responsive)} 条决策。</small>}
          {(responsive > 0 || intelligent > 0 || balanced > 0) && (
            <small>
              {count(hourly)} 条决策涉及小时减发，{count(sparse)} 条涉及小流量或局部分群恢复。
            </small>
          )}
          {adaptive > 0 && <small>V2.6.5 放量保护与动态归因 · {count(adaptive)} 条决策。</small>}
          {integrated > 0 && <small>V2.6.2 联合归因与分群恢复 · {count(integrated)} 条决策。</small>}
          {context > 0 && (
            <small>
              启用多触点的 {count(context)} 条决策中，{count(matched)}{' '}
              条至少有一条路径匹配历史触达上下文。
            </small>
          )}
          {fast > 0 && (
            <small>
              {integrated || adaptive || responsive || intelligent || balanced
                ? '快速恢复'
                : 'V2.5.1 快速恢复'}{' '}
              · {count(reviewing)} 条决策涉及失效渠道复核，
              {count(pooled)} 条参考兼容分群证据。 请结合渠道分配占比判断实际放量进度。
            </small>
          )}
          <small>
            检测到路径变化的决策 {count(drift)} 条，检测到恢复的决策 {count(recovered)} 条。
            预计探索机会成本合计 {money(cost)}。以上按决策次数统计，实际收益以独立实验为准。
          </small>
        </>
      )}
    </p>
  )
}
