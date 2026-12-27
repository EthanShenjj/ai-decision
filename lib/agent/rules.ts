import {
  DEFAULT_ADAPTIVE_CEILING_BPS,
  defaultDropBps,
  payGuardSchema,
  upliftSchema,
  v250Defaults,
  v295Defaults,
  type PayGuard,
} from '../domain'
import { emptyRules, validateRules, type Rules } from '../constraints'
import type { Plan } from './plan'

type Uplift = NonNullable<NonNullable<Plan['revenue']>['uplift']>
const upliftName = /因果增量|增量净收益|uplift/i
const versionName =
  /[「“"]?V2\.(?:5\.[01]|6\.[25]|[78]\.0|9\.[5-9])(?!\d|\.\d)(?:联合决策|联合归因与分群恢复|(?:渠道)?快速恢复(?:放量)?(?![与和]止损复核))?[」”"]?/i
const integratedLabel = /(?:V2\.6\.2)?联合归因与分群恢复(?:[（(]V2\.6\.2[）)])?/i
const protectionLabel = /(?:V2\.6\.5)?放量保护与动态归因(?:[（(]V2\.6\.5[）)])?/i
const responsiveLabel = /(?:V2\.7\.0)?小时(?:级)?减发与小流量恢复(?:[（(]V2\.7\.0[）)])?/i
const intelligentLabel = /(?:V2\.8\.0)?同价归因与智能迁移(?:[（(]V2\.8\.0[）)])?/i
const releases = [
  [
    'balanced',
    'V2.9.5',
    /(?:V2\.9\.5\s*)?[「“"]?净收益保护与共享预算(?:\s*[（(]V2\.9\.5[）)])?[」”"]?/i,
  ],
  [
    'sparseEvidence',
    'V2.9.6',
    /(?:V2\.9\.6\s*)?[「“"]?小流量恢复增强(?:\s*[（(]V2\.9\.6[）)])?[」”"]?/i,
  ],
  [
    'horizonBalance',
    'V2.9.7',
    /(?:V2\.9\.7\s*)?[「“"]?长期(?:用户)?价值动态平衡(?:\s*[（(]V2\.9\.7[）)])?[」”"]?/i,
  ],
  ['preciseCredit', 'V2.9.8', /(?:V2\.9\.8\s*)?[「“"]?同金额订单归因(?:\s*[（(]V2\.9\.8[）)])?[」”"]?/i],
  ['earlyGuard', 'V2.9.9', /(?:V2\.9\.9\s*)?[「“"]?首日付费率保护(?:\s*[（(]V2\.9\.9[）)])?[」”"]?/i],
] as const
const currentRelease = (prior?: Uplift['v250']) => releases.findLast(([key]) => prior?.[key])?.[1]

// Normalize feature titles before cost, pay guard and long-term switches
// parse them. Reaffirming an included title alone keeps the active version.
export function normalizeBalancedLabel(text: string, prior?: Uplift['v250']) {
  const current = currentRelease(prior)
  for (const [key, version, label] of releases) {
    text = text.replace(label, (match, index: number, source: string) =>
      current &&
      prior?.[key] &&
      !versionName.test(match) &&
      switchOn.test(source.slice(0, index).trimEnd())
        ? current
        : version,
    )
  }
  return text
}
const jointRelease = (text: string) =>
  releases.some(([, , label]) => label.test(text)) ||
  [versionName, integratedLabel, protectionLabel, responsiveLabel, intelligentLabel].some((re) =>
    re.test(text),
  )
const fastRecoveryLabel = /[「“"]?(?:渠道)?快速恢复(?![与和]止损复核)(?:放量)?[」”"]?/
const migrationLabel = /跨画布|迁移来源|来源策略|donorId/i
const versionOptions = [
  ['stability', /持续学习与恢复/],
  ['hierarchy', /分层贝叶斯/],
  ['exploration', /动态探索/],
  ['individual', /个体增量/],
  ['longTerm', /(?:90天)?长期(?:用户)?价值/],
  ['explain', /决策解释/],
] as const
const individualLabel = /(?:同一)?分群内(?:的)?个体(?:增量|差异识别)|个体增量决策/
export const autoSegmentLabel = /[「“"]?自动分群选择\s*[与和及、+＋]\s*低成本探索[」”"]?/
const recoverLabel = /[「“"]?个体化机会复核[」”"]?/
const continualLabel = /[「“"]?个体化持续学习[」”"]?/
const rapidLabel = /[「“"]?快速衰减识别[与和]恢复[」”"]?/
const memoryLabel = /[「“"]?策略记忆[与和]自动择优[」”"]?/
const actionGuardLabel = /[「“"]?(?:分群级)?动作(?:效果)?衰减监测[与和](?:净收益)?止损[」”"]?/
const resilienceLabel = /[「“"]?(?:持续止损|止损状态持续记忆)[与和]渐进恢复[」”"]?/
const swiftLabel = /[「“"]?快速恢复[与和]止损复核[」”"]?/
const segmentOptions = [
  autoSegmentLabel,
  recoverLabel,
  continualLabel,
  rapidLabel,
  memoryLabel,
  actionGuardLabel,
  resilienceLabel,
  swiftLabel,
]
const segmentOptionEdit = (text: string) => segmentOptions.some((option) => option.test(text))
const switchOn = /(?:开启|启用|打开|采用|使用|加入|加上|切换到)$/
const switchOff = /(?:关闭|取消|禁用|去掉|停用|不|不要|不用|别|无需|不需要)(?:开启|启用|使用|打开)?$/

function switchValue(input: string, label: RegExp) {
  const match = input.match(label)
  if (!match) return
  const before = input.slice(0, match.index)
  const after = input.slice(match.index! + match[0].length)
  if (
    label.test(after) ||
    /(?:是否|如何|怎么|能否|要不要)(?:开启|启用|关闭|使用|打开|切换到)$/.test(before) ||
    /^(?:吗|[?？]|会怎样|有什么|的效果)/.test(after)
  )
    return 'unclear'
  if (switchOff.test(before) || /^(?:改为|设为)?关闭/.test(after)) return false
  if (switchOn.test(before) || /^(?:改为|设为)?(?:开启|启用)/.test(after)) return true
  return 'unclear'
}

// The agent only has two numeric fields in its input schema. The strategy
// editor accepts custom numeric fields supplied by the caller.
export function individualFeatures(text: string, previous?: Plan): Plan['features'] {
  const features: Plan['features'] = ['segment']
  const v250 = jointRelease(text) || previous?.revenue?.uplift?.v250
  if (individualLabel.test(text) || segmentOptionEdit(text) || v250) {
    if (/未登录天数|inactive_days/i.test(text)) features.push('inactive_days')
    if (/累计付费金额|total_pay/i.test(text)) features.push('total_pay')
  }
  return features.length === 1 &&
    (previous?.revenue?.uplift?.individual || previous?.revenue?.uplift?.v250)
    ? previous.features
    : features
}
const adaptiveLabel = /自适应探索(?:(?:与|和|及|、)触达保护)?|触达保护/
const exploration = /(?:随机)?探索(?:比例|占比|率|流量)?/
const minimum =
  /(?:(?:每组|最小|最低)+(?:有效)?样本(?:量|数)?(?:门槛|下限)?|有效样本(?:量|数)|样本(?:量|数)?(?:门槛|下限)|每组至少)/
export function upliftEdit(text: string, previous?: Uplift) {
  return (
    (!!previous?.v250 &&
      (migrationLabel.test(text) || versionOptions.some(([, label]) => label.test(text)))) ||
    jointRelease(text) ||
    fastRecoveryLabel.test(text) ||
    upliftName.test(text) ||
    individualLabel.test(text) ||
    segmentOptionEdit(text) ||
    adaptiveLabel.test(text) ||
    exploration.test(text) ||
    minimum.test(text)
  )
}

export function requestedUplift(text: string, previous?: Uplift): Uplift | string | undefined {
  const prior = previous?.v250
  const current =
    currentRelease(prior) ??
    (prior?.intelligent
      ? 'V2.8.0'
      : prior?.responsive
        ? 'V2.7.0'
        : prior?.adaptive
          ? 'V2.6.5'
          : prior?.integrated
            ? 'V2.6.2'
            : prior?.fastRecovery
              ? 'V2.5.1'
              : prior
                ? 'V2.5.0'
                : undefined)
  // Reaffirming a prerequisite by name should not silently downgrade a
  // newer plan. Explicit version numbers always select that exact version.
  const preserve =
    (release: string, included?: boolean) => (match: string, index: number, input: string) =>
      included && current && !versionName.test(match) && switchOn.test(input.slice(0, index))
        ? current
        : release
  let input = normalizeBalancedLabel(text, prior)
    .replace(/\s/g, '')
    .replace(/％/g, '%')
    .replace(/快速恢复[（(]V2\.5\.1[）)]/gi, 'V2.5.1')
    .replace(intelligentLabel, preserve('V2.8.0', prior?.intelligent))
    .replace(responsiveLabel, preserve('V2.7.0', prior?.responsive))
    .replace(protectionLabel, preserve('V2.6.5', prior?.adaptive))
    .replace(/V2\.6\.5联合归因与分群恢复/gi, 'V2.6.5')
    .replace(integratedLabel, preserve('V2.6.2', prior?.integrated))
    .replace(
      /^(?:从|将)?(V2\.\d\.\d)(?=升级到|切换到|回退到|切回|降级到|回到)/i,
      (prefix, version: string) => (version.toUpperCase() === current ? '' : prefix),
    )
    .replace(/(?:回到|回退到|切回|升级到|降级到)(?=V2\.)/gi, '切换到')
  if (
    /共享日?预算|sharedDailyCents|(?:short|thirty)LossBps/i.test(input) ||
    ((prior?.balanced || /V2\.9\.[5-9]/i.test(input)) &&
      /(?:首日|短期|短窗|(?<!\d)(?:1|30)天)(?:净收益)?损失|自动档/.test(input))
  )
    return '请在「决策策略」中设置 V2.9.5 共享预算和净收益保护阈值。'
  if (!upliftEdit(input, previous)) return previous
  const version = switchValue(input, versionName)
  if (version === 'unclear')
    return '请明确要开启还是关闭哪个版本的联合决策，可选 V2.5.0、V2.5.1、V2.6.2、V2.6.5、V2.7.0、V2.8.0 或 V2.9.5 至 V2.9.9。'
  const target = input.match(versionName)?.[0] ?? ''
  const level = releases.findIndex(([, v]) => target.toUpperCase().includes(v))
  const balanced = level >= 0
  const intelligent = balanced || /V2\.8\.0/i.test(target)
  const responsive = intelligent || /V2\.7\.0/i.test(target)
  const adaptiveVersion = responsive || /V2\.6\.5/i.test(target)
  const integrated = adaptiveVersion || /V2\.6\.2/i.test(target)
  const fastVersion = integrated || /V2\.5\.1/i.test(target)
  const fastRecovery = switchValue(input.replace(versionName, ''), fastRecoveryLabel)
  if (fastRecovery === 'unclear') return '请明确要开启还是关闭 V2.5.1 快速恢复。'
  const enableFast =
    version === undefined || (integrated && !version) ? fastRecovery : version && fastVersion
  if (fastRecovery !== undefined && enableFast !== fastRecovery)
    return '请确认目标版本。V2.5.1 及后续版本均需开启快速恢复。'
  if (version === false && !previous?.v250) return previous
  // Newer releases extend the existing joint settings. Only an explicit
  // version switch may remove integrated attribution from an existing plan.
  const settings: Uplift['v250'] =
    (version === false && !fastVersion) || (!version && !previous?.v250)
      ? undefined
      : { ...(previous?.v250 ?? v250Defaults) }
  if (!settings && fastRecovery !== undefined) return '快速恢复适用于联合决策。请明确要求开启 V2.5.1。'
  if (settings) {
    if (segmentOptionEdit(input) || adaptiveLabel.test(input) || individualLabel.test(input))
      return '联合决策使用独立设置。请先关闭联合决策，再使用旧版增量开关。'
    if (migrationLabel.test(input)) return '请在「决策策略」中明确选择或取消跨画布冷启动来源。'
    // Removing only the current release keeps all prerequisite settings.
    if (version || balanced) {
      if (!version) {
        const [key, release] = releases[level]
        if (!settings[key]) return previous
        if (current !== release) return current + ' 需要保留 ' + release + '。请明确要切回的版本。'
      }
      const keep = version ? level : level - 1
      for (const [i, [key]] of releases.entries()) {
        if (i <= keep) settings[key] = true
        else delete settings[key]
      }
      if (!settings.balanced) {
        delete settings.shortLossBps
        delete settings.thirtyLossBps
        delete settings.sharedDailyCents
      } else if (!settings.horizonBalance) {
        // An omitted limit means automatic only in V2.9.7 and later.
        settings.shortLossBps ??= v295Defaults.shortLossBps
        settings.thirtyLossBps ??= v295Defaults.thirtyLossBps
      }
    }
    if (version) {
      if (intelligent) settings.intelligent = true
      else delete settings.intelligent
      if (responsive) settings.responsive = true
      else delete settings.responsive
      if (adaptiveVersion) settings.adaptive = true
      else delete settings.adaptive
      if (integrated) settings.integrated = true
      else delete settings.integrated
    } else if (intelligent && !balanced) {
      if (settings.balanced) return 'V2.9.5 需要保留 V2.8.0。请明确要切回的版本。'
      delete settings.intelligent
    } else if (responsive && !balanced) {
      if (settings.intelligent) return 'V2.8.0 需要保留 V2.7.0。请明确要切回的版本。'
      delete settings.responsive
    } else if (adaptiveVersion && !balanced) {
      if (settings.responsive) return 'V2.7.0 需要保留 V2.6.5。请明确要切回的版本。'
      delete settings.adaptive
    } else if (integrated && !balanced) {
      if (settings.adaptive) return 'V2.6.5 需要联合归因与分群恢复。请明确要切回的版本。'
      delete settings.integrated
    }
    if (enableFast) {
      settings.fastRecovery = true
      settings.stability = true
    } else if (enableFast === false) delete settings.fastRecovery
    for (const [key, label] of versionOptions) {
      const requested = switchValue(input, label)
      if (requested === 'unclear') return '请明确要开启还是关闭「' + input.match(label)![0] + '」。'
      if (requested !== undefined) {
        settings[key] = requested
        input = input.replace(label, '')
      }
    }
    if (settings.integrated && (!settings.stability || !settings.fastRecovery))
      return 'V2.6.2 及后续版本需要持续学习与快速恢复，请保留这两项或明确切换到其他版本。'
    if (!settings.stability && enableFast) return 'V2.5.1 快速恢复需要开启持续学习与恢复。'
    if (!settings.stability) delete settings.fastRecovery
  }
  const swift = switchValue(input, swiftLabel)
  if (swift === 'unclear') return '请明确要开启还是关闭「快速恢复与止损复核」。'
  const gradual = switchValue(input, resilienceLabel)
  if (gradual === 'unclear') return '请明确要开启还是关闭「持续止损与渐进恢复」。'
  if (swift && gradual === false) return '快速恢复与止损复核需要开启持续止损与渐进恢复。'
  const resilience = swift || gradual
  const protection = switchValue(input, actionGuardLabel)
  if (protection === 'unclear') return '请明确要开启还是关闭「动作衰减监测与止损」。'
  if (resilience && protection === false) return '持续止损与渐进恢复需要开启动作衰减监测与止损。'
  const guard = resilience || protection
  const selectionMemory = switchValue(input, memoryLabel)
  if (selectionMemory === 'unclear') return '请明确要开启还是关闭「策略记忆与自动择优」。'
  if (guard && selectionMemory === false) return '动作衰减监测与止损需要开启策略记忆与自动择优。'
  const memory = guard || selectionMemory
  const quick = switchValue(input, rapidLabel)
  if (quick === 'unclear') return '请明确要开启还是关闭「快速衰减识别与恢复」。'
  if (memory && quick === false) return '策略记忆与自动择优需要开启快速衰减识别与恢复。'
  const rapid = memory || quick
  const learning = switchValue(input, continualLabel)
  if (learning === 'unclear') return '请明确要开启还是关闭「个体化持续学习」。'
  if (rapid && learning === false) return '快速衰减识别与恢复需要开启个体化持续学习。'
  const continual = rapid || learning
  const review = switchValue(input, recoverLabel)
  if (review === 'unclear') return '请明确要开启还是关闭「个体化机会复核」。'
  if (continual && review === false) return '个体化持续学习需要开启个体化机会复核。'
  const recover = continual || review
  const selection = switchValue(input, autoSegmentLabel)
  if (selection === 'unclear') return '请明确要开启还是关闭「自动分群选择与低成本探索」。'
  if (recover && selection === false) return '个体化机会复核需要开启自动分群选择与低成本探索。'
  const auto = recover || selection
  // Remove the switch name before parsing a separate exploration percentage.
  input = input.replace(autoSegmentLabel, (name, index) =>
    /^(?:比例|占比|率|流量|\d)/.test(input.slice(index + name.length)) ? '探索' : '',
  )
  if (
    /(?:关闭|取消|禁用|去掉|停用|不|不要|不用)(?:开启|启用|使用)?(?:因果增量|增量净收益|uplift)|(?:因果增量(?:决策)?|增量净收益|uplift)(?:改为|设为)?关闭/i.test(
      input,
    )
  )
    return version || fastRecovery
      ? '联合决策需要开启因果增量决策。'
      : auto
        ? '自动分群选择与低成本探索需要开启因果增量决策。'
        : undefined
  const mode = switchValue(input, individualLabel)
  if (mode === 'unclear') return '请说明要开启还是关闭分群内个体增量。'
  const individual = mode ?? (auto || previous?.individual)
  // The option name contains 探索, but it is a switch, not an exploration rate.
  const toggle = input.match(adaptiveLabel)
  let adaptive = auto || previous?.adaptive
  if (toggle) {
    const before = input.slice(0, toggle.index)
    const rest = input.slice(toggle.index! + toggle[0].length)
    const off =
      /(?:关闭|取消|停用|禁用|去掉|不|不要|不用)(?:开启|启用|使用|打开)?$/.test(before) ||
      /^(?:设为|改为)?(?:关闭|停用)/.test(rest)
    const on =
      /(?:开启|启用|使用|打开|采用|改为|切换到|加入|加上)$/.test(before) ||
      /^(?:设为|改为)?(?:开启|启用|打开)/.test(rest) ||
      (/(?:^|[，、,])$/.test(before) && /^(?:$|[，。；,])/.test(rest))
    if (adaptiveLabel.test(rest) || (!on && !off && !previous?.adaptive))
      return '自适应探索与触达保护共用一个开关，请确认开启或关闭。'
    adaptive = !off
    input = before + (/^(?:比例|占比|率|流量|\d)/.test(rest) ? '探索' : '') + rest
  }
  if (auto && (!adaptive || !individual))
    return '自动分群选择与低成本探索需要同时开启分群内个体增量、自适应探索与触达保护。'
  const autoSegment = individual && adaptive && (auto ?? previous?.autoSegment)
  const reviewing = autoSegment && (recover ?? previous?.recover)
  const monitoring = reviewing && (continual ?? previous?.continual)
  const fast = monitoring && (rapid ?? previous?.rapid)
  const remembering = fast && (memory ?? previous?.memory)
  const guarding = remembering && (guard ?? previous?.actionGuard)
  const retaining = guarding && (resilience ?? previous?.resilience)
  if (
    !previous &&
    !settings &&
    !individual &&
    !upliftName.test(input) &&
    !(adaptive && toggle?.[0].startsWith('自适应探索'))
  )
    return '要按增量净收益选路吗？请明确要求开启因果增量决策，并给出渠道成本。'
  const after = (label: RegExp) =>
    input
      .split(label)
      .slice(1)
      .at(-1)
      ?.replace(/^(?:调整为|设为|改为|改成|调至|为|是|至少|=|：|:)/, '')
  const ratio = after(exploration)
  const sample = after(minimum)
  const pct = ratio?.match(/^(\d+(?:\.\d{1,2})?)%/)
  const n = sample?.match(/^(\d+)(?![\d.%])/)
  if (ratio != null && !pct) return '请用 0% 到 100% 指定随机探索比例，最多保留两位小数。'
  if (sample != null && !n) return '请用 1 至 100000 的整数指定每组最小有效样本量。'
  const basic = {
    exploreBps: pct ? Math.round(Number(pct[1]) * 100) : (previous?.exploreBps ?? 1000),
    minSamples: n ? Number(n[1]) : (previous?.minSamples ?? 100),
  }
  if (settings && !basic.exploreBps) return '联合决策请保留大于 0% 的探索比例。'
  const parsed = upliftSchema.safeParse(
    settings
      ? { ...basic, v250: settings }
      : {
          ...basic,
          ...(adaptive && { adaptive: true }),
          ...(individual && { individual: true }),
          ...(autoSegment && { autoSegment: true }),
          ...(reviewing && { recover: true }),
          ...(monitoring && { continual: true }),
          ...(fast && { rapid: true }),
          ...(remembering && { memory: true }),
          ...(guarding && { actionGuard: true }),
          ...(retaining && { resilience: true }),
          ...(retaining && (swift ?? previous?.swift) && { swift: true }),
        },
  )
  return parsed.success
    ? parsed.data
    : '随机探索比例需为 0% 至 100%，每组最小有效样本量需为 1 至 100000 的整数。'
}

export function upliftConflict(plan: Plan) {
  if (!plan.revenue?.uplift) return
  const settings = plan.revenue.uplift.v250
  const windows = [...plan.channels, 'no_action' as const].map(
    (id) => plan.attributionHours?.[id] ?? plan.hours,
  )
  if (settings) {
    for (const [i, [key, release]] of releases.entries()) {
      if (i && settings[key] && !settings[releases[i - 1][0]])
        return release + ' 需要保留 ' + releases[i - 1][1] + '。'
    }
    if (settings.balanced && !settings.intelligent) return 'V2.9.5 需要保留 V2.8.0。'
    if (settings.intelligent && !settings.responsive) return 'V2.8.0 需要保留 V2.7.0。'
    if (settings.responsive && !settings.adaptive) return 'V2.7.0 需要保留 V2.6.5。'
    if (settings.adaptive && !settings.integrated) return 'V2.6.5 需要联合归因与分群恢复。'
    if (settings.integrated && (!settings.fastRecovery || !settings.stability))
      return 'V2.6.2 及后续版本需要同时开启持续学习与快速恢复。'
    if (settings.fastRecovery && !settings.stability) return 'V2.5.1 快速恢复需要开启持续学习与恢复。'
    if (!plan.revenue.payGuard) return '联合决策需要付费率约束，请给出付费率下限或允许降幅。'
    if (plan.algorithm !== 'contextual' || !plan.features.includes('segment'))
      return '联合决策请按用户分段选路，可同时指定未登录天数或累计付费金额。'
    if (settings.longTerm && Math.max(...windows) >= 90 * 24)
      return '长期价值需要短于 90 天的归因窗口，请缩短窗口或关闭长期价值。'
  } else if (plan.revenue.uplift.individual) {
    if (
      plan.algorithm !== 'contextual' ||
      !plan.features.includes('segment') ||
      plan.features.length < 2
    )
      return '请按用户分段开启分群内个体增量，并指定未登录天数或累计付费金额作为特征。自定义数值特征可在「决策策略」中设置。'
  } else if (
    plan.algorithm !== 'contextual' ||
    plan.features.length !== 1 ||
    plan.features[0] !== 'segment'
  )
    return '因果增量决策需要个性化路径选择。请按用户分段（segment）选路，连续数值需先分段。'
  if (plan.output === 'audiences') return '因果增量决策需要保留不触达对照。请改为 TA 属性分流。'
  if (settings?.integrated) {
    if (plan.multiTouch && plan.channels.some((id) => plan.attributionFrom?.[id] === 'decision'))
      return '多触点需要执行回执，请将触达渠道改为实际发送或送达起算。'
    return
  }
  if (plan.multiTouch || Object.values(plan.attributionFrom ?? {}).some((v) => v !== 'decision'))
    return '请使用 V2.6.2 及后续版本，或先关闭多触点、统一观察窗口并将各路径改为从决策生效时起算。'
  if (new Set(windows).size > 1) return '请使用 V2.6.2 及后续版本，或先统一触达与不触达的观察窗口。'
}

const costPattern =
  /(?:单价|每条|每次费用|每次成本|每条成本|每封|每次触达成本|成本)[^，。；,\d]{0,10}(\d+(?:\.\d+)?)\s*(元|分)?|(\d+(?:\.\d+)?)\s*(元|分)\s*(?:\/|一|每)(?:条|次|封)/g
function prices(text: string) {
  return [...text.replace(autoSegmentLabel, '').matchAll(costPattern)].map(
    (m) => Number(m[1] ?? m[3]) * ((m[2] ?? m[4]) === '分' ? 1 : 100),
  )
}

const lossLabel =
  /(?:自动)?(?:纠偏的?(?:预计)?(?:净收益)?(?:损失率?|成本)|净收益损失率?|纠偏(?=上限|封顶))(?:的?(?:上限|封顶))?/
const modeLabel = /(?:动态|自适应|固定)(?:损失)?(?:上限|封顶)/
const capEdit = /(?:改回|改为|恢复|切换为)(?:固定|动态)(?=\d|[，。,]|$)|(?:取消|移除|关闭|去掉)上限/
export function correctionLimitEdit(text: string) {
  const input = text.replace(/\s/g, '')
  return (
    /自动纠偏|自动纠正付费率/.test(input) ||
    lossLabel.test(input) ||
    modeLabel.test(input) ||
    capEdit.test(input)
  )
}

const guardIntent =
  /组合指标|付费率(?:保护|约束|下限|降幅|基准|参考值)|控制付费率|付费率.{0,12}(?:下降|降低|下滑|不低于|至少)|(?:基准|历史|参考)付费率/

// A floor edit can accompany a simulation without an explicit "修改" verb.
export function payGuardEdit(text: string) {
  return guardIntent.test(text.replace(/\s/g, '')) || correctionLimitEdit(text)
}

// Only absolute percentage-point drops are accepted. A relative percent
// would mean a different constraint for every eligible audience.
export function requestedGuard(text: string, previous?: PayGuard): PayGuard | string | undefined {
  let normalized = text.replace(/\s/g, '').replace(/％/g, '%')
  if (
    /(?:关闭|取消|去掉)(?:组合指标|付费率约束|付费率保护)|(?:只看|只优化|改回单独优化)净收益/.test(
      normalized,
    )
  )
    return
  // This percentage limits economic loss. Parse it before the absolute
  // percentage-point conversion guard, including edits to a prior plan.
  let loss = previous?.maxCorrectionLossBps
  let adaptive = previous?.adaptiveCorrectionLimit
  // Keep the mode attached to the loss limit so a dynamic payment-rate
  // reference, or a fixed rate elsewhere in the request, cannot toggle it.
  const label =
    normalized.match(lossLabel) ??
    normalized.match(modeLabel) ??
    (loss != null && normalized.match(capEdit))
  let enable = false
  if (label) {
    const term = label[0]
    const before = normalized.slice(0, label.index)
    let rest = normalized.slice((label.index ?? 0) + term.length)
    const mode = rest.match(
      /^(?:设为|改为|改回|调整为|切换为|为)?(动态(?:调整|调节)?|自动调整|自适应|固定)/,
    )
    const setting =
      mode?.[1] ??
      before.match(/(动态(?:调整|调节)?|自动调整|自适应|固定)的?$/)?.[1] ??
      term.match(/动态|自适应|固定/)?.[0]
    if (mode) rest = rest.slice(mode[0].length)
    const clear =
      /(?:取消|移除|关闭|去掉|清空|删除|不用限制)(?:动态|自适应|固定)?$/.test(before) ||
      /^(?:取消|移除|关闭|去掉)上限$/.test(term) ||
      /^(?:不限|不限制|取消|关闭)/.test(rest)
    // Turning off adaptation is equivalent to unchecking the editor's
    // dynamic switch. Removing the financial ceiling is a separate edit.
    const stopAdapting =
      setting &&
      setting !== '固定' &&
      /(?:取消|关闭|停用|禁用|不要|不开启)(?:动态(?:调整|调节)?|自动调整|自适应)?的?$/.test(before)
    if (stopAdapting) {
      adaptive = false
    } else if (clear) {
      loss = undefined
      adaptive = false
    } else {
      if (setting) {
        adaptive = setting !== '固定'
        if (adaptive) loss ??= DEFAULT_ADAPTIVE_CEILING_BPS
        rest = rest.replace(/^[，,](?=最高|最多|最大|封顶|上限|不超过|不能超过|硬上限|绝对上限)/, '')
      }
      const amount = rest.match(
        /^(?:为|是|设为|设成|调整为|调至|改为|最多|最高|最大|不超过|不能超过|控制在|限制在|不高于|上限|硬上限|绝对上限|封顶|≤|=|：|:)*(\d+(?:\.\d{1,2})?)%/,
      )
      if (amount && Number(amount[1]) <= 100) {
        loss = Math.round(Number(amount[1]) * 100)
        rest = rest.slice(amount[0].length)
      } else if (
        !setting ||
        loss == null ||
        !/^(?:[，。；,]|(?:并|后)(?:试算|模拟|对比|比较)|$)/.test(rest)
      )
        return '请用 0% 到 100% 指定纠偏净收益损失上限，最多保留两位小数。'
      enable = true
    }
    normalized = before + rest
  }
  const correction = /自动纠偏|自动纠正付费率/.test(normalized)
  const disabled =
    /(?:关闭|取消|去掉|停用|不要|禁用|不开启)(?:付费率)?自动纠(?:偏|正)|自动纠偏(?:设为|改为)?(?:关闭|停用)/.test(
      normalized,
    )
  if (enable && disabled) return '设置纠偏净收益损失上限需要启用自动纠偏，请确认是否开启。'
  const autoCorrect = enable || (correction ? !disabled : previous?.autoCorrect)
  const combined = guardIntent.test(normalized)
  if (!combined && !previous && !autoCorrect) return
  const drop = normalized.match(/(\d+(?:\.\d+)?)个?百分点/)
  const fixed = normalized.match(
    /(?:(?:基准|历史|参考)付费率|付费率(?:基准|参考值))(?:为|是|设为|改为|调整为)?(\d+(?:\.\d+)?)%/,
  )
  const minimum = normalized.match(/付费率(?:不低于|至少|下限(?:为|是|设为|改为)?)(\d+(?:\.\d+)?)%/)
  if (
    /[-−]\d+(?:\.\d+)?个?百分点/.test(normalized) ||
    (!minimum && /付费率(?:不低于|至少|下限).{0,4}\d/.test(normalized)) ||
    (!fixed && /(?:(?:基准|历史|参考)付费率|付费率(?:基准|参考值)).{0,4}\d/.test(normalized))
  )
    return '请给出有效的百分比基准和非负降幅，例如「基准付费率 15%，最多下降 1 个百分点」。'
  const zero = /付费率(?:不得|不能|不允许|不)(?:下降|降低|下滑)/.test(normalized)
  if (
    /(?:下降|降幅|降低|下滑)[^，。；,百分点\d]{0,8}\d+(?:\.\d+)?%/.test(normalized) ||
    (!drop && !zero && /(?:降幅|下滑|下降|降低).{0,6}\d+/.test(normalized))
  )
    return '请用绝对百分点说明允许降幅，例如「付费率最多下降 1 个百分点」。'
  if (minimum && (drop || fixed)) return '请指定付费率下限，或给出基准和允许降幅。'
  const bps = (value: string) => {
    const n = Number(value) * 100
    return Math.abs(n - Math.round(n)) < 1e-8 ? Math.round(n) : NaN
  }
  const maxDropBps = minimum || zero ? 0 : drop ? bps(drop[1]) : (previous?.maxDropBps ?? defaultDropBps)
  const referenceBps = minimum
    ? bps(minimum[1])
    : fixed
      ? bps(fixed[1])
      : /动态基准|取消固定基准/.test(normalized)
        ? undefined
        : previous?.referenceBps
  const checked = payGuardSchema.safeParse({
    maxDropBps,
    ...(autoCorrect != null && { autoCorrect }),
    ...(autoCorrect && loss != null && { maxCorrectionLossBps: loss }),
    ...(autoCorrect && adaptive && { adaptiveCorrectionLimit: true }),
    ...(referenceBps != null && { referenceBps }),
  })
  return checked.success
    ? checked.data
    : '请确认基准和降幅，精确到 0.01 个百分点。基准须大于 0 且不超过 100%，降幅不能超过基准。'
}

export function verifyPlan(plan: Plan, text: string, previous?: Plan) {
  text = normalizeBalancedLabel(text, previous?.revenue?.uplift?.v250)
  const r = plan.rules ?? emptyRules(),
    old = previous?.rules
  const costs = plan.revenue?.costs
  const uplift = requestedUplift(text, previous?.revenue?.uplift)
  if (typeof uplift === 'string') return uplift
  const expected = uplift?.v250
  const proposed = plan.revenue?.uplift?.v250
  if (
    expected?.shortLossBps !== proposed?.shortLossBps ||
    expected?.thirtyLossBps !== proposed?.thirtyLossBps ||
    expected?.sharedDailyCents !== proposed?.sharedDailyCents
  )
    return '请核对 V2.9.5 的净收益保护阈值和共享预算。'
  if (
    !!expected !== !!proposed ||
    releases.some(([key]) => !!expected?.[key] !== !!proposed?.[key]) ||
    !!expected?.intelligent !== !!proposed?.intelligent ||
    !!expected?.responsive !== !!proposed?.responsive ||
    !!expected?.adaptive !== !!proposed?.adaptive ||
    !!expected?.integrated !== !!proposed?.integrated ||
    !!expected?.fastRecovery !== !!proposed?.fastRecovery ||
    expected?.donorId !== proposed?.donorId ||
    versionOptions.some(([key]) => expected?.[key] !== proposed?.[key])
  )
    return '请核对联合决策设置、快速恢复开关及跨画布来源。'
  if (previous && (previous.revenue?.uplift?.v250?.integrated || proposed?.integrated)) {
    // Version changes do not authorize the planner to discard multi-touch
    // settings or change the attribution clock to make a rollback valid.
    if (previous.revenue?.uplift?.v250?.adaptive || proposed?.adaptive) {
      if (
        (previous.input !== plan.input || previous.output !== plan.output) &&
        !/实时|批量|CSV|属性分流|TA\s*分群/i.test(text)
      )
        return '切换策略时请保留已有接入和回写方式。'
      if (
        previous.channels.join('|') !== plan.channels.join('|') &&
        !/短信|邮件|邮箱|推送|站内信|站内消息|sms|e-?mail|push|webhook|in[-_ ]?app/i.test(text)
      )
        return '请保留已有渠道与分支顺序，或明确需要修改的渠道。'
    }
    const touchEdit = /多触点|交叉触达|触达回看|回看|回溯/.test(text)
    if (!touchEdit && previous.multiTouch?.lookbackHours !== plan.multiTouch?.lookbackHours)
      return '请保留原有多触点设置。切换版本前需要明确是否关闭多触点。'
    const common = previous.channels.filter((id) => plan.channels.includes(id))
    if (
      !touchEdit &&
      !/决策生效|送达|发送/.test(text) &&
      common.some(
        (id) =>
          (previous.attributionFrom?.[id] ?? 'decision') !== (plan.attributionFrom?.[id] ?? 'decision'),
      )
    )
      return '请保留已有归因起点，或明确指定要修改的渠道和起点。'
    if (
      !/\d+\s*(?:小时|天|h\b)/i.test(text) &&
      [...common, 'no_action' as const].some(
        (id) =>
          (previous.attributionHours?.[id] ?? previous.hours) !==
          (plan.attributionHours?.[id] ?? plan.hours),
      )
    )
      return '请保留分路径归因时长，或明确给出新的观察窗口。'
  }
  if (!!uplift?.swift !== !!plan.revenue?.uplift?.swift) return '请核对快速恢复与止损复核开关。'
  if (!!uplift?.resilience !== !!plan.revenue?.uplift?.resilience)
    return '请核对持续止损与渐进恢复开关。'
  if (!!uplift?.actionGuard !== !!plan.revenue?.uplift?.actionGuard)
    return '请核对动作衰减监测与止损开关。'
  if (!!uplift?.memory !== !!plan.revenue?.uplift?.memory) return '请核对策略记忆与自动择优开关。'
  if (!!uplift?.rapid !== !!plan.revenue?.uplift?.rapid) return '请核对快速衰减识别与恢复开关。'
  if (!!uplift?.continual !== !!plan.revenue?.uplift?.continual) return '请核对个体化持续学习开关。'
  if (!!uplift?.recover !== !!plan.revenue?.uplift?.recover) return '请核对个体化机会复核开关。'
  if (!!uplift?.autoSegment !== !!plan.revenue?.uplift?.autoSegment)
    return '请核对自动分群选择与低成本探索开关。'
  if (!!uplift?.individual !== !!plan.revenue?.uplift?.individual) return '请核对分群内个体增量开关。'
  if (uplift?.individual || uplift?.v250) {
    const required = individualFeatures(text, previous)
    if (plan.features.length !== required.length || required.some((f) => !plan.features.includes(f)))
      return '请明确分群内个体增量使用的数值特征，可选未登录天数、累计付费金额。'
  }
  if (previous?.revenue?.uplift && !costs && !/转化率|付费金额|收入|营收|不扣成本/.test(text))
    return '关闭因果增量时需要保留原净收益目标和渠道成本。'
  if (
    uplift?.exploreBps !== plan.revenue?.uplift?.exploreBps ||
    uplift?.minSamples !== plan.revenue?.uplift?.minSamples ||
    !!uplift?.adaptive !== !!plan.revenue?.uplift?.adaptive
  )
    return '请核对因果增量决策开关、随机探索比例、每组最小有效样本量及自适应探索与触达保护。'
  const conflict = upliftConflict(plan)
  if (conflict) return conflict
  const guard = requestedGuard(text, previous?.revenue?.payGuard)
  if (typeof guard === 'string') return guard
  if (
    (costs || payGuardEdit(text) || /纠偏/.test(text)) &&
    (guard?.maxDropBps !== plan.revenue?.payGuard?.maxDropBps ||
      guard?.referenceBps !== plan.revenue?.payGuard?.referenceBps ||
      guard?.maxCorrectionLossBps !== plan.revenue?.payGuard?.maxCorrectionLossBps ||
      !!guard?.adaptiveCorrectionLimit !== !!plan.revenue?.payGuard?.adaptiveCorrectionLimit ||
      !!guard?.autoCorrect !== !!plan.revenue?.payGuard?.autoCorrect)
  )
    return '请核对付费率基准、允许下降的百分点、自动纠偏开关、净收益损失上限和动态调整开关。'
  if (/净收益|净利润|净收入/.test(text) && !costs)
    return '请确认净收益目标及每条路径的触达单价和补贴成本。'
  if (costs) {
    const amounts = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(元|分)/g)].map(
      (m) => Number(m[1]) * (m[2] === '元' ? 100 : 1),
    )
    const keys = ['smsCents', 'channelCents', 'couponCents', 'giftCents'] as const
    if ((payGuardEdit(text) || upliftEdit(text, previous?.revenue?.uplift)) && !amounts.length) {
      for (const prior of previous?.revenue?.costs ?? []) {
        if (!plan.channels.some((id) => id === prior.action)) continue
        const current = costs.find((c) => c.action === prior.action)
        if (keys.some((key) => prior[key] !== current?.[key]))
          return '调整因果增量或付费率约束时请保留原渠道单价和补贴成本。'
      }
    }
    for (const c of costs) {
      const prior = previous?.revenue?.costs?.find((v) => v.action === c.action)
      if (!plan.channels.some((id) => id === c.action)) return '请核对成本所属的渠道。'
      for (const key of keys) {
        const price = c[key]
        if (price != null && price !== prior?.[key] && !amounts.some((n) => Math.abs(n - price) < 1e-6))
          return '请明确 ' + c.action + ' 的实际费用和单位，精确到分。'
      }
    }
    if (!r.budgets.length && !costs.some((c) => keys.some((k) => c[k] != null)))
      return '请明确各渠道的单价或补贴金额。'
  }
  const error = validateRules(r, plan.channels)
  if (error) return error + '，请调整条件。'
  const removed = (what: RegExp) =>
    text
      .split(/[，。；,]/)
      .some((s) => /取消|去掉|移除|删除|不限|不限制|清空|不要/.test(s) && what.test(s))
  if (
    (old?.frequency || /频控|最多.{0,6}次|不超过.{0,6}次/.test(text)) &&
    !r.frequency &&
    !removed(/频控|次数|所有约束/)
  )
    return '请说明每人多少小时或天内最多触达几次。'
  if (
    !removed(/人群|天数|未登录|累计付费|分段|所有约束/) &&
    (old?.audience.some((c) => !r.audience.some((n) => n.field === c.field)) ||
      (/\d+\s*天(?:未|没有|没)登录|沉默\s*\d+\s*天/.test(text) &&
        !r.audience.some((c) => c.field === 'inactive_days')))
  )
    return '请确认需要保留的人群条件，例如未登录天数至少 7 天。'
  if (
    !removed(/预算|所有约束/) &&
    ((/预算/.test(text) && !r.budgets.length) ||
      old?.budgets.some(
        (b) =>
          plan.channels.includes(b.action as Plan['channels'][number]) &&
          !r.budgets.some((n) => n.action === b.action),
      ))
  )
    return '请明确预算所属渠道、每日预算和每次触达的单价。'
  for (const b of r.budgets) {
    const before = old?.budgets.find((x) => x.action === b.action)
    if (before?.unitCents !== b.unitCents && !prices(text).some((v) => Math.abs(v - b.unitCents) < 1e-6))
      return '请提供 ' + b.action + ' 每次触达的单价，例如每条 0.05 元。单价精确到分。'
  }
}
export const frequencyPattern =
  /(每周|一周|每天|每日|\d+小时|\d+天)(?:内)?(?:每人)?(?:最多|不超过|触达不超过)(?:触达|发送)?\s*(\d+)次/

export const removeBudget =
  /(?:取消|移除|删除|去掉)\s*(?:短信|sms|邮件|邮箱|e-?mail|push|推送|站内信|in[-_ ]?app|webhook)?\s*(?:的)?(?:每天|每日|日)?预算|预算\s*(?:取消|移除|删除|去掉)/i

export function localRules(
  text: string,
  channels: Plan['channels'],
  days?: string,
  previous?: Plan,
  budgetChannel?: string,
): Rules | string {
  const rules = structuredClone(previous?.rules ?? emptyRules())
  rules.budgets = rules.budgets.filter((b) => channels.some((id) => id === b.action))
  if (days)
    rules.audience = [
      ...rules.audience.filter((c) => c.field !== 'inactive_days'),
      { field: 'inactive_days', op: 'gte', value: Number(days) },
    ]
  const cap = text.match(frequencyPattern)
  if (cap)
    rules.frequency = {
      hours: /周/.test(cap[1])
        ? 168
        : /每/.test(cap[1])
          ? 24
          : parseInt(cap[1]) * (cap[1].includes('天') ? 24 : 1),
      max: Number(cap[2]),
    }
  else if (/取消频控/.test(text)) rules.frequency = null
  else if (/频控|最多.*次|不超过.*次/.test(text)) return '请说明频控，例如每人7天最多触达2次。'
  if (removeBudget.test(text))
    rules.budgets = budgetChannel ? rules.budgets.filter((b) => b.action !== budgetChannel) : []
  else if (/预算|单价|每条|每封/.test(text)) {
    const terms = text.split(/[，。；,\n]/).findLast((part) => part.includes('预算')) ?? ''
    if (/(?:周|月|年|季度|总|累计|共用|共享)\s*预算|预算\s*(?:每周|每月|每年)/.test(terms))
      return '目前仅支持按渠道设置日预算，请说明每天的预算金额。'
    const action =
      budgetChannel ??
      (channels.length === 1
        ? channels[0]
        : rules.budgets.length === 1
          ? rules.budgets[0].action
          : undefined)
    const old = rules.budgets.find((b) => b.action === action)
    const amount = terms.match(
      /(每天|每日|日)?预算\s*(?:改为|为|改成|改到|调整为|设为|缩到)?\s*(\d+(?:\.\d+)?)\s*元/,
    )
    const scale = terms.match(/预算\s*(减半|翻倍)/)?.[1]
    if (scale && !old) return '请说明要调整哪个渠道的日预算和新金额。'
    if (amount && !amount[1] && !old) return '请确认预算的周期，例如短信每日预算 5 元，每条 0.05 元。'
    if (/预算/.test(text) && !amount && !scale && !/保留|不变/.test(text))
      return '请指定渠道和日预算，例如短信每天预算 200 元。'
    const daily =
      scale && old
        ? old.dailyCents * (scale === '减半' ? 0.5 : 2)
        : amount
          ? Number(amount[2]) * 100
          : old?.dailyCents
    const price = prices(text)[0] ?? old?.unitCents
    if (
      !action ||
      !channels.some((c) => c === action) ||
      daily === undefined ||
      !price ||
      price < 1 ||
      [price, daily].some((v) => v > 1e9 || Math.abs(v - Math.round(v)) > 1e-6)
    )
      return '请指定渠道、日预算和单价，例如短信每天预算 200 元，每条 0.05 元。'
    rules.budgets = [
      ...rules.budgets.filter((b) => b.action !== action),
      { action, dailyCents: Math.round(daily), unitCents: Math.round(price) },
    ]
  }
  return rules
}
