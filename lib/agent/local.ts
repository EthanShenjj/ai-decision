import type { Store } from '../store'
import { defaultCapCents, revenueSchema, type CostRule } from '../domain'
import {
  autoSegmentLabel,
  frequencyPattern,
  individualFeatures,
  localRules,
  normalizeBalancedLabel,
  removeBudget,
  requestedGuard,
  requestedUplift,
  upliftConflict,
} from './rules'
import { planSchema, preview, type Plan, type Reply } from './plan'

// A deliberately limited, offline alternative for the demo. Never invoked on model failure.
const scenarios = [
  {
    match: /首充|首次付费|首购/,
    name: '新玩家首充',
    audience: '尚未付费的玩家',
    event: 'first_pay',
    hours: 48,
  },
  {
    match: /激活|新手|引导/,
    name: '新用户激活',
    audience: '未完成新手引导的新用户',
    event: 'tutorial_complete',
    hours: 24,
  },
  {
    match: /召回|回流|回归|登录|唤回|流失|沉默/,
    name: '沉默玩家召回',
    audience: '沉默玩家',
    event: 'login',
    hours: 72,
  },
]
const patterns = {
  push: /push|推送/i,
  email: /e-?mail|邮件|邮箱/i,
  sms: /短信|sms/i,
  webhook: /webhook/i,
  in_app: /站内信|站内消息|in[-_ ]?app/i,
}
// Parse explicitly priced clauses separately from hard daily limits.
function localCosts(
  text: string,
  channels: Plan['channels'],
  prior: CostRule[] = [],
): CostRule[] | string {
  const rules = new Map(
    prior.filter((c) => channels.some((id) => id === c.action)).map((c) => [c.action, { ...c }]),
  )
  const clarify =
    '请分别写明渠道、成本和单位，例如「短信每条 5 分，邮件渠道费 2 分，邮件优惠券成本 3 元」。'
  let last: string | undefined
  for (const part of text.split(/[，。；,\n]/)) {
    const named = channels.filter((id) => patterns[id].test(part))
    if (named.length) last = named.length === 1 ? named[0] : undefined
    if (/预算/.test(part) && !/每条|每次|单价|每封/.test(part)) continue
    const terms = part.matchAll(
      /(优惠券|券补贴|券成本|礼包|短信费|渠道费|每次触达|触达费|每条|每封|单价|成本)(?:用|补贴|成本|费用|单价|为|改为|设为|每条|每次|按触达|按付费|\s)*(\d+(?:\.\d+)?)\s*(元|分)/g,
    )
    const billing = /生效计费|失败也计费/.test(part)
      ? 'activation'
      : /发送计费|发送时计费/.test(part)
        ? 'sent'
        : /归因开始计费/.test(part)
          ? 'execution'
          : undefined
    if (billing && last) rules.set(last, { ...rules.get(last), action: last, billing })
    let matched = false
    for (const [, kind, value, unit] of terms) {
      const action = last ?? (channels.length === 1 ? channels[0] : undefined)
      const cents = Number(value) * (unit === '元' ? 100 : 1)
      if (!action || Math.abs(cents - Math.round(cents)) > 1e-6 || cents > 1e9) return clarify
      const rule: CostRule = rules.get(action) ?? { action }
      const key = kind.includes('券')
        ? 'couponCents'
        : kind === '礼包'
          ? 'giftCents'
          : action === 'sms' && kind !== '渠道费'
            ? 'smsCents'
            : 'channelCents'
      rule[key] = Math.round(cents)
      if (key === 'giftCents' && /按触达|触达时|发放时/.test(part)) rule.giftOn = 'contact'
      if (key === 'giftCents' && /按付费|付费时/.test(part)) rule.giftOn = 'payment'
      rules.set(action, rule)
      matched = true
    }
    if (!matched && /每条|每封|单价|成本|渠道费|短信费|券补贴/.test(part) && /\d/.test(part))
      return clarify
  }
  return [...rules.values()]
}

// Extract channel durations before parsing the default. A lone generic
// “Push 24小时内登录” keeps the existing single-window interpretation.
function parseWindows(text: string) {
  const anchors: NonNullable<Plan['attributionFrom']> = {}
  for (const id of Object.keys(patterns) as Plan['channels']) {
    const re = new RegExp(
      '(' +
        patterns[id].source +
        ')\\s*(?:改为|改成|按|从|以)?\\s*(?:实际)?(送达|发送|决策生效)(?:时间)?(?:起算|起|后|开始)?(?:归因)?',
      'i',
    )
    const m = text.match(re)
    if (!m || !/后|起算|归因|时间|按|改为|从|改成|以/.test(m[0])) continue
    anchors[id] = m[2] === '送达' ? 'delivered' : m[2] === '发送' ? 'sent' : 'decision'
    text = text.replace(re, m[1] + '归因')
  }
  const names = { ...patterns, no_action: /不触达/ }
  const ids = Object.keys(names) as (keyof typeof names)[]
  const pattern = new RegExp(
    '(' +
      ids.map((id) => names[id].source).join('|') +
      ')' +
      '\\s*(?:的)?(?:归因窗口|观察窗口|窗口|归因)?\\s*(?:改为|改成|设为|调整为|为|[:：])?\\s*(\\d+)(小时|天|h\\b)',
    'gi',
  )
  const matches = [...text.matchAll(pattern)]
  const overrides: NonNullable<Plan['attributionHours']> = {}
  if (matches.length > 1 || matches.some((m) => /窗口|归因|改为|改成|调整为|设为|[:：]/.test(m[0]))) {
    for (const m of matches) {
      const id = ids.find((k) => names[k].test(m[1]))!
      overrides[id] = Number(m[2]) * (m[3] === '天' ? 24 : 1)
    }
    text = text.replace(pattern, '')
  }
  return { anchors, overrides, duration: [...text.matchAll(/(\d+)\s*(小时|h\b|天)/gi)].at(-1) }
}
export function localPlan(text: string, previous?: Plan, store?: Store): Reply {
  text = normalizeBalancedLabel(text, previous?.revenue?.uplift?.v250)
  text = text.replace(/(\d+)\s+(天|小时|次)/g, '$1$2').replace(/(天|周|小时|最多|触达)\s+/g, '$1')
  const payGuard = requestedGuard(text, previous?.revenue?.payGuard)
  if (typeof payGuard === 'string') return { question: payGuard }
  const uplift = requestedUplift(text, previous?.revenue?.uplift)
  if (typeof uplift === 'string') return { question: uplift }
  if (
    uplift &&
    previous &&
    !previous.revenue &&
    !/支付|付费|首充|首购|purchase|first_pay/i.test(previous.event + text)
  )
    return { question: '这会把原目标改为支付事件。请确认使用支付事件，并指定渠道成本。' }
  const gross = /(?:改回|切换到|只看|改为|按)(?:付费金额|收入|营收)|不扣成本/.test(text)
  const net =
    !!uplift ||
    /净利润|净收益|净收入/.test(text) ||
    ((!!payGuard || !!previous?.revenue?.costs) && !gross)
  const binary = /(?:改为|切换到|改回|优化|只看|按)(?:付费)?转化率|关闭连续奖励|二元奖励/.test(text)
  if (uplift && (binary || gross))
    return { question: '因果增量决策只支持净收益。切换为转化率或收入前，请明确关闭因果增量决策。' }
  const amount =
    net ||
    /连续奖励|(?:提升|优化|提高|按|最大化|改为|改成|以)(?:整体|总|人均|支付|付费|充值|订单)*(?:金额|收入|营收|流水)|(?:付费金额|收入|营收)(?:优化|最大化)/.test(
      text,
    )
  const limit = text.match(
    /(?:训练上限|金额上限|奖励上限|封顶|上限)(?:改为|设为|为)?\s*(\d+(?:\.\d{1,2})?)\s*(元|分)/,
  )
  const revenue =
    !binary && (amount || previous?.revenue)
      ? {
          capCents: limit
            ? Math.round(Number(limit[1]) * (limit[2] === '分' ? 1 : 100))
            : (previous?.revenue?.capCents ?? defaultCapCents),
        }
      : undefined
  if (revenue && !revenueSchema.safeParse(revenue).success)
    return { question: '请设置有效的金额上限，最低 1 分，最高 1000 万元。' }
  const scenarioText = uplift?.autoSegment || uplift?.v250 ? text.replace(/未登录天数/g, '') : text
  const scenario =
    scenarios.find((s) => s.match.test(scenarioText)) ??
    (revenue && !previous
      ? { name: net ? '提升净收益' : '提升支付收入', audience: '目标玩家', event: 'purchase', hours: 24 }
      : undefined)
  if (!scenario && !previous)
    return { question: '希望提升召回登录、新手激活，还是首次付费？其他目标可选择已配置的模型。' }
  if (/braze|数仓|数据库|微信|电话/i.test(text))
    return { question: '当前支持 Hermes 属性分流或 TA 分群。请新建对话，使用已支持的接入方式。' }
  const base = previous ?? scenario!
  const inactive = text.match(/(?:沉默|连续|流失|未登录)\s*(\d+)\s*天|(\d+)\s*天(?:没有|未|没|不)登录/)
  const days = inactive?.[1] ?? inactive?.[2]
  const touchEdit =
    /多触点|交叉触达|触达回看/.test(text) || (!!previous?.multiTouch && /回看|回溯/.test(text))
  const horizon = touchEdit ? text.match(/(?:回看|回溯|最近|近)\s*(\d+)\s*(小时|天)/) : null
  const multiTouch = !touchEdit
    ? previous?.multiTouch
    : /(?:关闭|取消|禁用|不用|不要)\s*(?:多触点|交叉触达|触达回看)/.test(text)
      ? undefined
      : {
          lookbackHours: horizon
            ? Number(horizon[1]) * (horizon[2] === '天' ? 24 : 1)
            : (previous?.multiTouch?.lookbackHours ?? 168),
        }
  const { duration, overrides, anchors } = parseWindows(
    (uplift?.v250 ? text.replace(/90天\s*长期(?:用户)?价值/g, '') : text)
      .replace(inactive?.[0] ?? '', '')
      .replace(horizon?.[0] ?? '', '')
      .replace(frequencyPattern, ''),
  )
  const editingWindows = Object.keys(overrides).length > 0 || Object.keys(anchors).length > 0
  const sync = /TA\s*分群|分群同步/i.test(text)
    ? true
    : /属性|实时/.test(text)
      ? false
      : previous?.output === 'audiences'
  // “整体付费率” describes the KPI, not a request to drop contextual routing.
  const routingText = uplift ? text.replace(/整体(?=付费率|(?:增量)?净收益)/g, '') : text
  const algorithm = /全局|流量分配|分配流量|整体|thompson/i.test(routingText)
    ? 'thompson'
    : /个性|特征|分段|segment/i.test(text) || (!amount && /付费金额/.test(text))
      ? 'contextual'
      : (previous?.algorithm ?? 'contextual')
  const mentioned: Plan['channels'] = [],
    removed: Plan['channels'] = []
  const ruleText = net
    ? text
        .split(/[，。；,\n]/)
        .filter((part) => !/优惠券|券成本|礼包|渠道费|短信费/.test(part) || /预算/.test(part))
        .join('，')
    : text
  const budgetText = net && !/预算/.test(ruleText) ? ruleText.replace(/每条|每封|单价/g, '') : ruleText
  const budgetClauses = budgetText
    .split(/[，。；,\n]/)
    .filter((part) => /预算|单价|每条|每封/.test(part))
  const targets = (Object.keys(patterns) as Plan['channels']).filter((id) =>
    budgetClauses.some((part) => patterns[id].test(part)),
  )
  if (targets.length > 1) return { question: '请分开指定每个渠道的日预算和单价。' }
  for (const id of Object.keys(patterns) as Plan['channels']) {
    const hit = patterns[id].exec(text)
    if (!hit) continue
    const prefix = text.slice(0, hit.index)
    if (previous && targets.includes(id) && removeBudget.test(text)) continue
    if (/(?:去掉|取消|删除|移除|不要|禁用|排除|不用|不发|不使用|不走)\s*$/.test(prefix)) removed.push(id)
    else mentioned.push(id)
  }
  const defaults: Plan['channels'] = sync ? ['webhook', 'email'] : ['push', 'email']
  const initial = sync && previous?.output !== 'audiences' ? defaults : (previous?.channels ?? defaults)
  const channels = (
    mentioned.length &&
    !/增加|添加|加上|加入/.test(text) &&
    !(previous && (budgetClauses.length || editingWindows || net))
      ? mentioned
      : [...new Set([...initial, ...mentioned])]
  ).filter((c) => !removed.includes(c))
  if (!channels.length) return { question: '请至少保留一种可触达渠道。' }
  if (sync && overrides.no_action !== undefined)
    return { question: 'TA 分群的未触达记录不参与学习，请只设置渠道窗口。' }
  const retained = duration && /统一|全部路径|所有渠道/.test(text) ? {} : previous?.attributionHours
  const attributionFrom = Object.fromEntries(
    Object.entries({ ...previous?.attributionFrom, ...anchors }).filter(([id]) =>
      channels.some((c) => c === id),
    ),
  )
  if (
    /(?:统一|所有渠道|全部路径|各路径)\s*(?:从|按|改为)?\s*决策生效(?:时|时间)?\s*(?:起算|起|归因)/.test(
      text,
    )
  )
    for (const channel of channels) attributionFrom[channel] = 'decision'
  const attributionHours = Object.fromEntries(
    Object.entries({ ...retained, ...overrides }).filter(([id]) =>
      id === 'no_action' ? !sync : channels.some((c) => c === id),
    ),
  )
  if (multiTouch) {
    if (multiTouch.lookbackHours < 1 || multiTouch.lookbackHours > 720)
      return { question: '多触点回看时长须为 1 至 720 小时。' }
    for (const channel of channels) {
      if (attributionFrom[channel] === 'decision')
        return { question: '多触点需要执行回执，请将触达渠道改为实际发送或送达起算。' }
      attributionFrom[channel] ??= 'delivered'
    }
  }
  if (
    previous &&
    !scenario &&
    !duration &&
    !editingWindows &&
    !touchEdit &&
    !amount &&
    !binary &&
    !(revenue && limit) &&
    !mentioned.length &&
    !removed.length &&
    !/属性|实时|批量|CSV|分群|全局|整体|个性|特征|流量|分段|segment|付费金额|预算|成本|单价|每条|频控|最多|礼包|时段|每天|每日|不超过/i.test(
      text,
    )
  )
    return {
      question: '本地规则无法识别这次调整。可以说「窗口改为 48 小时」或「加入邮件」，也可改用大模型。',
    }
  const costs =
    net && revenue
      ? localCosts(
          text.replace(autoSegmentLabel, '').replace(/纠偏的?成本/g, '纠偏损失'),
          channels,
          previous?.revenue?.costs,
        )
      : undefined
  if (typeof costs === 'string') return { question: costs }
  if (
    costs?.some(
      (c) => c.billing === 'sent' && !['sent', 'delivered'].includes(attributionFrom[c.action] ?? ''),
    )
  )
    return { question: '实际发送计费需执行回执，请同时指定归因起点，例如「短信从送达起算」。' }
  const rules = localRules(budgetText, channels, days, previous, targets[0])
  if (typeof rules === 'string') return { question: rules }
  if (costs && !costs.length && !rules.budgets.length)
    return {
      question:
        '净收益优化需要各渠道的单价或补贴成本，例如「按净收益选路，短信每条 5 分，邮件渠道费 2 分」。',
    }
  const constraints = ruleText
    .split(/[，。；,\n]/)
    .filter((t) => /礼包|时段/.test(t))
    .join('，')
  const scoringFeatures = (): Plan['features'] => {
    if (algorithm === 'thompson') return []
    if (uplift?.individual || uplift?.v250) return individualFeatures(text, previous)
    if (previous?.revenue?.uplift?.individual || previous?.revenue?.uplift?.v250) return ['segment']
    if ((!amount && /付费金额/.test(text)) || /累计付费金额/.test(text)) return ['total_pay']
    if (/分段|segment/i.test(text)) return ['segment']
    if (previous?.features.length) return previous.features
    return [!uplift && (scenario?.event ?? base.event) === 'login' ? 'inactive_days' : 'segment']
  }
  const proposal = planSchema.safeParse({
    name: scenario?.name ?? base.name,
    audience: days
      ? '连续 ' + days + ' 天未登录的玩家'
      : scenario && scenario.event !== base.event
        ? scenario.audience
        : base.audience,
    event: revenue
      ? scenario?.event === 'first_pay' || base.event === 'first_pay'
        ? 'first_pay'
        : previous?.revenue
          ? previous.event
          : 'purchase'
      : (scenario?.event ?? base.event),
    ...(revenue && {
      revenue: {
        ...revenue,
        ...(costs && { costs, ...(payGuard && { payGuard }), ...(uplift && { uplift }) }),
      },
    }),
    hours: duration ? Number(duration[1]) * (duration[2] === '天' ? 24 : 1) : base.hours,
    ...(Object.keys(attributionHours).length ? { attributionHours } : {}),
    ...(Object.keys(attributionFrom).length ? { attributionFrom } : {}),
    ...(multiTouch ? { multiTouch } : {}),
    channels,
    algorithm,
    features: scoringFeatures(),
    input:
      sync || /批量|CSV/i.test(text)
        ? 'csv'
        : /实时/.test(text)
          ? 'hermes'
          : (previous?.input ?? 'hermes'),
    output: sync ? 'audiences' : 'attribute',
    rules,
    constraints: [previous?.constraints, constraints].filter(Boolean).join('，'),
  })
  if (!proposal.success)
    return { question: '请检查观察窗口（1 至 8760 小时）和外部约束（最多 240 字）。' }
  const conflict = upliftConflict(proposal.data)
  if (conflict) return { question: conflict }
  return preview(proposal.data, store)
}
