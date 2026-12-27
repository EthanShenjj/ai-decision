import {
  anchorNames,
  money,
  percent,
  upliftRequirement,
  windowHours,
  type ActionHealth,
  type Evaluation,
  type Policy,
  type Score,
  type SegmentGate,
} from '@/lib/domain'
import { count, Table } from './ui'
import { V250Controls, V250Estimate, V250Reason, v250Label } from './v250'

type Uplift = NonNullable<NonNullable<Policy['revenue']>['uplift']>

function rate(value: number) {
  return value > 0 && value < 0.0001 ? '<0.01%' : percent(value)
}

export function upliftLabel(config: Uplift) {
  return (
    '因果增量决策' +
    (config.v250 ? ' · ' + v250Label(config.v250) : '') +
    (config.swift ? ' · 快速恢复与止损复核' : '') +
    (config.resilience ? ' · 持续止损与渐进恢复' : '') +
    (config.actionGuard ? ' · 动作衰减监测与止损' : '') +
    (config.memory ? ' · 策略记忆与自动择优' : '') +
    (config.rapid ? ' · 快速衰减识别与恢复' : '') +
    (config.continual ? ' · 个体化持续学习' : '') +
    (config.recover ? ' · 个体化机会复核' : '') +
    (config.autoSegment ? ' · 自动分群选择与低成本探索' : '') +
    (config.individual ? ' · 分群内个体增量' : '') +
    (config.v250?.exploration
      ? ' · 探索上限 '
      : config.adaptive
        ? ' · 自适应探索与触达保护 · 初始探索 '
        : ' · 随机探索 ') +
    percent(config.exploreBps / 10000) +
    ' · 每组至少 ' +
    count(config.minSamples) +
    ' 个有效样本'
  )
}

export function UpliftEditor({
  p,
  set,
  sources = [],
}: {
  p: Policy
  set: (value?: Uplift) => void
  sources?: Pick<Policy, 'id' | 'name'>[]
}) {
  const config = p.revenue?.uplift
  const inputs = p.features.filter((f) => !f.eligibilityOnly)
  const numeric = inputs.filter((f) => f.type === 'number')
  const ready = numeric.length > 0 && numeric.length <= 6 && numeric.length < inputs.length
  const initial: Uplift = {
    exploreBps: 1000,
    minSamples: 100,
    ...(numeric.length > 0 && { individual: true }),
  }
  const reason = upliftRequirement(
    !config && p.revenue ? { ...p, revenue: { ...p.revenue, uplift: initial } } : p,
  )
  function toggle(
    key:
      | 'adaptive'
      | 'individual'
      | 'autoSegment'
      | 'recover'
      | 'continual'
      | 'rapid'
      | 'memory'
      | 'actionGuard'
      | 'resilience'
      | 'swift',
    checked: boolean,
  ) {
    if (!config) return
    const next = { ...config }
    if (!checked) {
      delete next[key]
      if (!next.individual || !next.adaptive) delete next.autoSegment
      if (!next.autoSegment) delete next.recover
      if (!next.recover) delete next.continual
      if (!next.continual) delete next.rapid
      if (!next.rapid) delete next.memory
      if (!next.memory) delete next.actionGuard
      if (!next.actionGuard) delete next.resilience
      if (!next.resilience) delete next.swift
    } else {
      next[key] = true
      if (next.swift) next.resilience = true
      if (next.resilience) next.actionGuard = true
      if (next.actionGuard) next.memory = true
      if (next.memory) next.rapid = true
      if (next.rapid) next.continual = true
      if (next.continual) next.recover = true
      if (next.recover) next.autoSegment = true
      if (next.autoSegment) next.individual = next.adaptive = true
    }
    set(next)
  }
  return (
    <div className="stack">
      <label className="row">
        <input
          type="checkbox"
          disabled={!config && !!reason}
          checked={!!config}
          onChange={(e) => set(e.target.checked ? initial : undefined)}
        />
        因果增量决策
      </label>
      {reason && !config ? (
        <p>基础增量设置 · {reason}</p>
      ) : (
        <p>
          估计每条路径比不触达多带来的净收益。
          {p.revenue?.payGuard
            ? '开启后，付费率约束只调整常规流量，在通过保护的正增量路径与不触达之间分配。样本不足或没有正增量时，常规流量不触达。'
            : '常规分配优先选择预计增量最大的路径，缺少样本或没有正增量时不触达。'}
          {!config && initial.individual && '已配置数值特征，勾选时会同时启用「分群内个体增量」。'}
        </p>
      )}
      <V250Controls p={p} set={set} sources={sources} />
      {config && (
        <>
          <div className="fields">
            <label>
              {config.v250?.exploration ? '随机探索比例上限（%）' : '随机探索比例（%）'}
              <input
                type="number"
                min={config.v250 ? 0.01 : 0}
                max={100}
                step={0.01}
                value={config.exploreBps / 100}
                onChange={(e) =>
                  set({ ...config, exploreBps: Math.round(Number(e.target.value) * 100) })
                }
              />
            </label>
            <label>
              每组最小有效样本量
              <input
                type="number"
                min={1}
                max={100000}
                step={1}
                value={config.minSamples || ''}
                onChange={(e) => set({ ...config, minSamples: Number(e.target.value) })}
              />
            </label>
          </div>
          {!config.v250 && (
            <>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.individual && !ready}
                    checked={!!config.individual}
                    onChange={(e) => toggle('individual', e.target.checked)}
                  />
                  分群内个体增量
                </label>
                <small>
                  {ready
                    ? '在同一分群内，用 ' +
                      numeric.map((f) => f.name).join('、') +
                      ' 修正个人的预计增量。只使用决策前已知的数值。触达和合格对照各需至少 ' +
                      count(Math.max(config.minSamples, 100, 30 * numeric.length)) +
                      ' 个特征完整的有效样本。证据不足时沿用分群基线。'
                    : '请在「特征与算法」保留枚举或布尔分群，并配置 1 至 6 个决策前已算好的数值特征，如近 30 天订单数。'}
                </small>
              </div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={!!config.adaptive}
                  onChange={(e) => toggle('adaptive', e.target.checked)}
                />
                自适应探索与触达保护
              </label>
              {config.adaptive && (
                <p>
                  {config.exploreBps > 0 && config.exploreBps < 10000
                    ? config.continual
                      ? '探索比例随样本量和近期验证结果调整，决策记录显示实际比例。'
                      : '各路径样本充足后，探索比例随最小有效样本量增加而下降，最低为 ' +
                        config.exploreBps / (config.autoSegment ? 5000 : 1000) +
                        '%。'
                    : '探索比例设为 0% 或 100% 时保持不变。'}
                  对照付费率达到 30% 的路径，预计净收益增量需超过 1.645
                  个标准误才能常规触达。无法估计标准误时也暂停常规触达。
                  {config.exploreBps > 0 && '随机探索仍可能选中这些路径。'}
                </p>
              )}
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.autoSegment && !ready}
                    checked={!!config.autoSegment}
                    onChange={(e) => toggle('autoSegment', e.target.checked)}
                  />
                  自动分群选择与低成本探索
                </label>
                <small>
                  {ready
                    ? '同时开启个体增量和自适应探索与触达保护。各分群单独做两折交叉验证，检查净收益提升和响应方向。证据不足时沿用带保护的分群增量。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.recover && !ready}
                    checked={!!config.recover}
                    onChange={(e) => toggle('recover', e.target.checked)}
                  />
                  个体化机会复核
                </label>
                <small>
                  {ready
                    ? '同时开启自动分群选择与低成本探索及其前置选项。常规验证未通过时，若两折响应方向一致、合并证据充足且验证净收益提升，可采用个体修正。仍需满足样本门槛和损失保护要求。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.recover && (
                  <small>
                    探索比例较低时，按各路径的共同覆盖程度降低样本权重，避免少数罕见路径主导学习。
                  </small>
                )}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.continual && !ready}
                    checked={!!config.continual}
                    onChange={(e) => toggle('continual', e.target.checked)}
                  />
                  个体化持续学习
                </label>
                <small>
                  {ready
                    ? '同时开启个体化机会复核及其前置选项。每次重训时，按分群监测近期已结算的净收益差，调整历史样本权重和探索比例。效果衰减时可暂停个体修正，回退到带保护的分群增量。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.continual && (
                  <small>
                    {config.exploreBps === 0
                      ? '随机验证随探索一同关闭，无法用新决策验证个体化效果。'
                      : config.exploreBps === 10000
                        ? config.rapid
                          ? '全量均匀探索时不额外分配定向验证。'
                          : '全量均匀探索时不额外分配定向验证。暂停后需要有新的定向验证结果才能恢复。'
                        : '当个体化和分群推荐不一致时，保留随机验证，用于判断是否继续或恢复个体修正。'}
                  </small>
                )}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.rapid && !ready}
                    checked={!!config.rapid}
                    onChange={(e) => toggle('rapid', e.target.checked)}
                  />
                  快速衰减识别与恢复
                </label>
                <small>
                  {ready
                    ? '同时开启个体化持续学习及其前置选项。结合本分群和其他分群的近期响应变化，调整新反馈权重和个体修正幅度。暂停后继续检查新证据，满足条件时自动恢复。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.rapid && <small>仅凭行为响应回升，无法确认个体化带来了额外净收益。</small>}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.memory && !ready}
                    checked={!!config.memory}
                    onChange={(e) => toggle('memory', e.target.checked)}
                  />
                  策略记忆与自动择优
                </label>
                <small>
                  {ready
                    ? '同时开启快速衰减识别与恢复及其前置选项。保留各分群表现好的历史策略，只用已结算的反馈比较新旧模型，证据支持时自动复用历史策略。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.memory && config.exploreBps > 0 && config.exploreBps < 10000 && (
                  <small>
                    暂停个体化期间，降低定向验证预算，继续复查恢复机会。随机验证仍可能产生触达费用。
                  </small>
                )}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.actionGuard && !ready}
                    checked={!!config.actionGuard}
                    onChange={(e) => toggle('actionGuard', e.target.checked)}
                  />
                  动作衰减监测与止损
                </label>
                <small>
                  {ready
                    ? '同时开启策略记忆与自动择优及其前置选项。按分群监测各动作已结算的净收益，效果衰减时自动切换，并对高成本动作加强止损保护。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.actionGuard && config.exploreBps > 0 && config.exploreBps < 10000 && (
                  <small>新旧模型推荐不同时，在原探索比例上限内定向探索，验证不同推荐的净收益。</small>
                )}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.resilience && !ready}
                    checked={!!config.resilience}
                    onChange={(e) => toggle('resilience', e.target.checked)}
                  />
                  持续止损与渐进恢复
                </label>
                <small>
                  {ready
                    ? '同时开启动作衰减监测与止损及其前置选项。用历史反馈校准预测，减少平稳期误判。保留止损状态，复查结果支持恢复时再逐步增加分配。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.resilience && config.exploreBps > 0 && config.exploreBps < 10000 && (
                  <small>在原探索比例上限内，按新旧模型的验证进度动态分配探索预算。</small>
                )}
              </div>
              <div>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!config.swift && !ready}
                    checked={!!config.swift}
                    onChange={(e) => toggle('swift', e.target.checked)}
                  />
                  快速恢复与止损复核
                </label>
                <small>
                  {ready
                    ? '同时开启持续止损与渐进恢复及其前置选项。持续止损前进行二次确认。强恢复信号出现时加速放量，新模型通过验证后可替换历史策略。'
                    : '请先按「分群内个体增量」的要求配置特征。'}
                </small>
                {config.swift && config.exploreBps < 10000 && (
                  <small>
                    复核期间，每次常规改选的预计机会损失上限为训练收入上限的 0.25%。实际损失可能更高。
                  </small>
                )}
                {config.swift && config.exploreBps === 10000 && (
                  <small>全量均匀探索期间不执行常规止损和恢复放量。</small>
                )}
              </div>
            </>
          )}
          <p role="status">
            {config.exploreBps === 0
              ? '探索已关闭。仅使用已有增量样本，新决策不参与增量训练。没有历史样本时将持续不触达。'
              : config.v250?.exploration && config.exploreBps < 10000
                ? '实际探索比例和路径份额根据当前证据动态分配。'
                : config.continual && config.exploreBps < 10000
                  ? '随机探索和验证可能产生触达费用。'
                  : config.autoSegment && config.exploreBps < 10000
                    ? '冷启动时均匀探索。证据充足后，探索比例最低可降至初始值的 2%，预计损失较大的路径获得更少探索流量，所有合格路径仍有机会被选中。'
                    : '探索流量在所有合格路径和不触达之间均匀随机分配，可能产生触达费用。'}
            {!config.v250 && '触达和不触达两组都需达到样本门槛。'}请一并回传不触达用户的自然购买。
            {p.revenue?.payGuard && (
              <>
                强制跳过不计入对照组和付费率评估。
                {config.exploreBps === 10000
                  ? '当前全部流量随机探索，没有常规流量可用于纠偏。'
                  : config.exploreBps > 0 && '探索流量计入整体付费率，纠偏不会改变其分配。'}
              </>
            )}
          </p>
        </>
      )}
    </div>
  )
}

function size(n: number) {
  return count(Math.floor(n * 100) / 100)
}

function signedCents(value: number) {
  if (value === 0) return '0 分'
  if (value !== 0 && Math.abs(value) < 0.001)
    return value > 0 ? '增加不足 0.001 分' : '减少不足 0.001 分'
  return (value > 0 ? '+' : '') + count(value) + ' 分'
}

function SegmentMonitor({ monitor }: { monitor: NonNullable<SegmentGate['monitor']> }) {
  const { fast, memory } = monitor
  const comparison = memory?.balancedMeanCents ?? memory?.meanCents
  const states = {
    watch: '持续观察中',
    stable: '近期验证净收益差均值为正',
    fallback: '已暂停个体修正，回退到带保护的分群增量',
    restored: fast?.recovery === 'memory' ? '历史策略试恢复中' : '已恢复个体修正',
  }
  const causes = {
    net:
      fast && monitor.upperCents != null && monitor.upperCents >= 0
        ? '近 30 天净收益触发预警。下方为 60 天观察窗口内的统计。'
        : '近期净收益触发预警。',
    response: '近期个体响应差异减弱。',
    hold: '尚无充分证据恢复，继续使用分群策略。',
    positive: '近期验证显示个体化带来正收益。',
    shared: '本分群与跨分群的近期响应均显示衰减。',
    rebound: '回退后行为响应回升，近期验证未见明显损失。',
  }
  return (
    <p>
      <strong>个体化持续学习 · {states[monitor.status]}</strong>
      <small>
        {monitor.trigger && fast?.recovery !== 'memory' && causes[monitor.trigger]}
        近期个体化和分群推荐不一致的已结算样本共 {count(monitor.n)} 条。
        {monitor.meanCents == null
          ? '暂无法估计两种推荐的人均净收益差。'
          : '个体化相比分群的人均净收益差 ' + signedCents(monitor.meanCents) + '。'}
        {monitor.upperCents != null && <>预警上界 {signedCents(monitor.upperCents)}。</>}
        {monitor.responseN > 0 && (
          <>
            响应监测样本 {count(monitor.responseN)} 条。
            {monitor.responseRatio != null && (
              <>
                同一路径内，近期实际净收益随行为变化的幅度为模型预估的 {percent(monitor.responseRatio)}
                ，仅作预警。
              </>
            )}
          </>
        )}
      </small>
      {fast && (
        <small>
          快速衰减识别与恢复 · 近期有预测的样本 {count(fast.recentN)} 条。
          {fast.pooledRatio == null
            ? '跨分群响应校准比暂不可用。'
            : '跨分群响应校准比为 ' + percent(fast.pooledRatio) + '。'}
          新反馈学习系数 {count(fast.recentWeight)}，个体修正倍数 {count(fast.gainScale)}。
          {monitor.status === 'restored' && fast.recovery === 'net' && '恢复依据为暂停后的净收益验证。'}
          {monitor.status === 'restored' &&
            fast.recovery === 'calibration' &&
            '恢复依据为暂停后的响应校准回升，仍需验证个体化带来的净收益增量。'}
          {monitor.status === 'restored' &&
            fast.recovery === 'memory' &&
            '历史策略在决策前给出的预测重新与实际响应吻合，暂停后积累的新反馈支持试恢复。尚未证实个体化带来额外净收益。'}
        </small>
      )}
      {memory && (
        <small>
          策略记忆与自动择优 ·
          {memory.selected === 'history'
            ? ' 复用历史策略。'
            : memory.selected === 'paused'
              ? ' 暂停个体化。'
              : ' 使用当前模型。'}
          当前版本 {memory.version}。
          {memory.saved ? <>已保存历史版本 {memory.saved}。</> : '暂无已保存的历史策略。'}
          {memory.review === 'quiet' && '暂停期间进行低成本复查。'}
          {memory.review === 'verify' && '近期响应回升，正在加密复查。'}
          新旧模型对比样本 {count(memory.compared)} 条。
          {memory.saved && memory.currentESS != null && memory.historyESS != null && (
            <>
              按分配概率折算，当前模型有效样本量 {size(memory.currentESS)}，历史策略有效样本量{' '}
              {size(memory.historyESS)}。
            </>
          )}
          {comparison == null ? (
            '暂无足够证据估计新旧模型的人均净收益差。'
          ) : (
            <>
              当前模型相对历史策略的人均净收益差
              {memory.balancedMeanCents != null ? '经分组权重归一化后为 ' : ' '}
              {signedCents(comparison)}。
              {memory.rawMeanCents != null && <>归一化前为 {signedCents(memory.rawMeanCents)}。</>}
              {memory.lowerCents != null && <>保守下限 {signedCents(memory.lowerCents)}。</>}
              {memory.balancedMeanCents != null
                ? '差额为正表示当前模型在整个验证窗口内平均领先。'
                : '差额为正表示当前模型领先。'}
              {memory.recentReversal
                ? '近期验证显示当前模型落后，暂不替换历史策略。'
                : memory.rawMeanCents != null &&
                  memory.rawMeanCents <= 0 &&
                  comparison > 0 &&
                  '归一化前的结果未支持当前模型领先，暂不替换历史策略。'}
            </>
          )}
        </small>
      )}
      <small>
        {fast ? '较早的' : '超过 60 天的'}历史样本权重保留 {rate(monitor.weight)}
        ，推荐分歧时的建议探索比例 {rate(monitor.exploration)}
        。监测结果在模型重训时更新，实际分配以本次探索比例为准。
      </small>
    </p>
  )
}

function SegmentSelection({ gate }: { gate: SegmentGate }) {
  if (!gate.n) return <p>本分群验证样本不足，暂时无法做两折交叉验证，沿用带保护的分群增量。</p>
  return (
    <p>
      {gate.monitor?.status === 'fallback'
        ? '以下为历史验证结果。'
        : gate.enabled
          ? '本分群通过验证，采用个体修正。'
          : (gate.reason === 'insufficient' ? '本分群验证样本不足' : '本分群未显示足够的净收益提升') +
            '，沿用带保护的分群增量。'}
      两折交叉验证共 {count(gate.n)} 条，个体修正改变了其中 {count(gate.changed)} 条的推荐路径。
      与带保护的分群增量相比，人均净收益差 {signedCents(gate.gainCents)}，
      {gate.lowerCents == null ? '暂无法估计保守下限。' : <>保守下限 {signedCents(gate.lowerCents)}。</>}
      {gate.enabled && gate.recovered && (
        <>
          个体化机会复核通过。两折分别验证了特征 {gate.recovered.feature} 在路径 {gate.recovered.action}{' '}
          上的响应差异方向一致，合并证据充足且验证净收益差为正。已通过样本量和损失保护检查，仍不能据此认定实际收益显著提升。
        </>
      )}
      {gate.enabled && !gate.recovered && gate.replicated && (
        <>
          本次通过补充判断启用。两折均发现 {gate.replicated.feature} 对 {gate.replicated.action}{' '}
          的响应差异方向一致，合并净差为正，单折均未发现明显损失。这项判断不代表收益已达到统计显著。
        </>
      )}
    </p>
  )
}

function IndividualEstimate({
  estimate,
}: {
  estimate: NonNullable<NonNullable<Score['uplift']>['individual']>
}) {
  const { baseCents, adjustmentCents, contributions } = estimate
  return (
    <>
      <small>分群基线 {signedCents(baseCents)}</small>
      <small>个体修正 {signedCents(adjustmentCents)}</small>
      {!contributions.some((c) => c.cents !== 0) && <small>无个体修正，回退到分群基线</small>}
      {contributions.length > 0 && (
        <details>
          <summary>查看特征贡献</summary>
          {contributions.map(({ feature, cents }) => (
            <small key={feature}>
              {feature} {signedCents(cents)}
            </small>
          ))}
        </details>
      )}
    </>
  )
}

function SwiftReview({ health }: { health: ActionHealth }) {
  const checks = {
    pending: '止损信号待二次确认，尚未进入持续止损。',
    split: '同一观察期内，分批样本已通过止损二次确认。',
    later: '后续观察期的反馈已通过止损二次确认。',
  }
  return (
    <>
      {health.confirmation && checks[health.confirmation]}
      {health.lossLimitCents != null && (
        <>本次常规改选的预计机会损失上限为 {count(health.lossLimitCents)} 分。实际损失可能更高。</>
      )}
      {health.recoveryScore != null && <>标准化恢复信号评分 {count(health.recoveryScore)}。</>}
      {health.fastRelease && '复查发现强恢复信号，已提前解除保护。'}
    </>
  )
}

export function UpliftDecision({ p, result }: { p: Policy; result: Evaluation }) {
  const config = p.revenue?.uplift
  if (!config || !result.uplift) return null
  const {
    exploring,
    probability,
    actualExploreRate,
    segmentGate,
    explorationShares,
    audit,
    contest,
    guard,
  } = result.uplift
  const uniform = actualExploreRate === 1
  const reasons = {
    none: '常规推荐未改变。',
    margin: '高成本动作的预计净收益优势不足。',
    decay: '该分群近期的动作效果出现衰减。',
    stop: '近期净收益触发止损。',
  }
  const states = { watch: '观察中', decay: '效果衰减', stop: '触发止损' }
  const phases = {
    held: '保留保护，等待复查证据',
    trial: '小流量试恢复',
    ramp: '逐步增加分配',
    released: '解除保护',
  }
  const originalHealth = guard && segmentGate?.monitor?.actions?.[guard.original]
  const originalPhase = originalHealth?.phase
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  const amount = (cents?: number | null) =>
    config.individual && cents != null ? count(cents) + ' 分' : money(cents)
  const estimates = result.scores.filter((s) => s.id !== 'no_action' && s.uplift?.effectCents != null)
  const guarded = estimates.some((s) => s.uplift?.guarded)
  function allocationExplanation() {
    if (p.revenue?.payGuard) {
      if (exploring) return '本次随机探索，付费率约束不改变探索分配。'
      return result.payPlan
        ? '本次按增量净收益和付费率约束共同确定的常规方案分配。'
        : '本次沿用增量模型的常规推荐。'
    }
    if (guard)
      return exploring
        ? '本次实际随机分配至「' + name(result.action) + '」。'
        : '本次采用保护后的常规推荐。'
    if (audit?.probe) return '随机验证的收益差以完成结算的反馈为准。'
    if (exploring)
      return config?.adaptive
        ? '本次随机探索，常规触达保护不限制探索分配。'
        : '本次随机分配，路径增量仅供参考。'
    if (result.action !== 'no_action') return '选择可常规触达的路径中预计净收益增量最高的一条。'
    if (guarded) return '没有通过触达保护且预计增量为正的路径，选择不触达。'
    return estimates.length
      ? '有足够样本的路径均未显示正增量，选择不触达。'
      : '所有触达路径的有效样本均不足，选择不触达。'
  }
  return (
    <>
      {result.uplift.v250 && <V250Reason log={result.uplift.v250} name={name} />}
      {segmentGate?.monitor && <SegmentMonitor monitor={segmentGate.monitor} />}
      {segmentGate && <SegmentSelection gate={segmentGate} />}
      {uniform && config.actionGuard && <p>全量均匀探索，不执行常规止损和定向探索。</p>}
      {guard && !uniform && (
        <p>
          <strong>动作衰减监测与止损</strong>
          <small>
            原推荐「{name(guard.original)}」，保护后常规推荐「{name(guard.recommended)}」。
            {originalHealth?.confirmation === 'pending'
              ? '原推荐的止损信号仍在复核中。'
              : originalPhase &&
                  originalPhase !== 'released' &&
                  (guard.reason === 'decay' || guard.reason === 'stop')
                ? '原推荐仍受保护。'
                : reasons[guard.reason]}
            {guard.pendingLossCents != null && (
              <>
                复核期间，本次常规改选的预计机会损失为 {count(guard.pendingLossCents)} 分
                {guard.lossLimitCents != null && <>，上限为 {count(guard.lossLimitCents)} 分</>}。
              </>
            )}
            {guard.reviewRate != null && guard.reviewRate > 0 && (
              <>
                恢复复查合计占本次分配的 {rate(guard.reviewRate)}
                ，已计入实际探索比例。
              </>
            )}
            {guard.reviewed && '本次抽中恢复复查。'}
            {guard.targetRate > 0 && (
              <>新旧模型分歧的定向探索占本次分配的 {rate(guard.targetRate)}，已计入实际探索比例。</>
            )}
            {guard.targeted && '本次进入新旧模型分歧的定向探索。'}
            {guard.expensive && '实际选中高成本动作。'}
            {guard.forecastCents != null && (
              <>所选动作的事前净收益预测为 {signedCents(guard.forecastCents)}。</>
            )}
            {guard.calibratedForecastCents != null && (
              <>校准后用于预警的预测为 {signedCents(guard.calibratedForecastCents)}。</>
            )}
            {guard.edgeCents != null && (
              <>
                风险调整前，相对成本更低的最佳合格候选，所选动作的预计增量优势为{' '}
                {signedCents(guard.edgeCents)}。
              </>
            )}
          </small>
        </p>
      )}
      {contest && (
        <p>
          新旧模型推荐不一致。当前模型推荐「{name(contest.current)}」，分配概率 {rate(contest.currentP)}
          。 历史策略推荐「{name(contest.history)}」，分配概率 {rate(contest.historyP)}
          。只执行本次选中的路径。
        </p>
      )}
      {audit && (
        <p>
          两种推荐不一致。个体化推荐「{name(audit.personal)}」，分配概率 {rate(audit.personalP)}。
          带保护的分群策略推荐「{name(audit.baseline)}」，分配概率 {rate(audit.baselineP)}。
          {audit.probe && '本次进入随机对照验证，已计入实际探索比例。'}
        </p>
      )}
      <p>
        {actualExploreRate != null && <>本次实际探索比例 {rate(actualExploreRate)}。</>}
        所选路径的分配概率为 {rate(probability)}，已计入随机探索。
        {allocationExplanation()}
      </p>
      <Table
        heads={[
          '候选路径',
          config.v250 && !result.uplift.v250 ? '窗口内预计净收益增量' : '预计净收益增量',
          '有效样本量',
        ]}
      >
        {result.scores.map(({ id, uplift: u, payRate, reliability, billRate }) => {
          const control = id === 'no_action'
          const anchor = p.actions.find((a) => a.id === id)?.attributionFrom ?? 'decision'
          const effect = u?.effectCents
          const health = segmentGate?.monitor?.actions?.[id]
          const pending = health?.confirmation === 'pending'
          return (
            <tr key={id}>
              <td>
                {name(id)}
                {id === result.action && <small>本次选中</small>}
                {config.v250?.integrated && (
                  <small>
                    {config.v250.adaptive && '结算窗口 · '}
                    {anchorNames[anchor]}起算 {windowHours(p, id)} 小时
                  </small>
                )}
                {reliability != null && <small>预计执行成功率 {percent(reliability)}</small>}
                {billRate != null && billRate < 1 && <small>预计触达计费率 {percent(billRate)}</small>}
                {p.revenue?.payGuard && payRate != null && <small>预计付费率 {percent(payRate)}</small>}
                {explorationShares?.[id] != null && actualExploreRate !== 0 && (
                  <small>探索内份额 {rate(explorationShares[id])}</small>
                )}
              </td>
              <td>
                {control ? (
                  '对照基准'
                ) : u?.v250 ? (
                  <V250Estimate estimate={u.v250} signed={signedCents} />
                ) : effect == null ? (
                  '样本不足'
                ) : config.individual ? (
                  signedCents(effect)
                ) : (
                  (effect > 0 ? '+' : '') + money(effect)
                )}
                {!control && u?.individual && <IndividualEstimate estimate={u.individual} />}
                <small>不触达均值 {amount(u?.controlNetCents)}</small>
                {!control && u?.controlRate != null && (
                  <small>对照付费率 {percent(u.controlRate)}</small>
                )}
                {!control && u?.marginCents === null && <small>无法估计标准误</small>}
                {!control && u?.marginCents != null && u.marginCents > 0 && (
                  <small>常规触达需超过 {amount(u.marginCents)}</small>
                )}
                {u?.guarded && <small>触达保护 · 暂停常规分配</small>}
                {health && (
                  <small>
                    动作监测 · {pending ? '风险预警' : states[health.status]}。
                    {health.n > 0 ? (
                      <>
                        近期 {count(health.n)} 条，实际净收益与预测的人均差额{' '}
                        {signedCents(health.residualCents)}。
                      </>
                    ) : (
                      '近期暂无监测样本。'
                    )}
                    {health.calibrationCents != null && (
                      <>预测校准量 {signedCents(health.calibrationCents)}。</>
                    )}
                    {config.swift && !uniform && <SwiftReview health={health} />}
                    {health.phase && !uniform && (
                      <>
                        持续止损与渐进恢复 · {phases[health.phase]}。
                        {health.reviewN != null && <>复查样本 {count(health.reviewN)} 条。</>}
                      </>
                    )}
                    {health.penaltyCents > 0 && !uniform && (
                      <>
                        {pending && '限额前的'}风险扣减 {count(health.penaltyCents)} 分。
                      </>
                    )}
                    {health.status === 'stop' && !health.phase && !pending && !uniform && (
                      <>
                        暂停常规分配和定向验证。
                        {!!actualExploreRate && '保留少量常规探索以复查。'}
                      </>
                    )}
                  </small>
                )}
              </td>
              <td>
                {u && !control && <>触达 {size(u.treatedN)}</>}
                {u && <small>对照 {size(u.controlN)}</small>}
              </td>
            </tr>
          )
        })}
      </Table>
      <p>
        {config.v250 ? (
          '每条路径使用具备该路径资格的不触达用户作为对照。特征贡献只解释模型预测，不能据此推断特征的因果作用。'
        ) : (
          <>
            每条路径只与同一分群中有该路径资格的不触达用户比较。不触达行汇总该分群的全部对照样本。
            有效样本量按分配概率加权计算，两组均达到 {count(config.minSamples)} 后才显示增量。
          </>
        )}
        {config.recover && '探索比例较低时还会根据各路径的共同覆盖程度降低训练样本权重。'}
        {explorationShares &&
          actualExploreRate !== 0 &&
          '探索内份额仅表示进入随机探索后各路径被选中的概率。'}
        {config.individual &&
          segmentGate?.enabled !== false &&
          '预计增量为分群基线加个体修正。各特征贡献仅解释模型预测，不能据此推断该特征的因果作用。'}
      </p>
    </>
  )
}
