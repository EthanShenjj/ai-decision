import type { Store } from '../store'
import { localRules } from './rules'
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
export function localPlan(text: string, previous?: Plan, store?: Store): Reply {
  text = text.replace(/(\d+)\s+(天|小时|次)/g, '$1$2').replace(/(天|周|小时|最多|触达)\s+/g, '$1')
  const scenario = scenarios.find((s) => s.match.test(text))
  if (!scenario && !previous)
    return { question: '希望提升召回登录、新手激活，还是首次付费？其他目标可选择已配置的模型。' }
  if (/braze|数仓|数据库|微信|电话/i.test(text))
    return { question: '当前支持 Hermes 属性分流或 TA 分群。请新建对话，使用已支持的接入方式。' }
  const base = previous ?? scenario!
  const inactive = text.match(/(?:沉默|连续|流失|未登录)\s*(\d+)\s*天|(\d+)\s*天(?:没有|未|没|不)登录/)
  const days = inactive?.[1] ?? inactive?.[2]
  const duration = [
    ...text
      .replace(inactive?.[0] ?? '', '')
      .matchAll(/(\d+)\s*(小时|h\b|天)(?!内?(?:每人)?(?:最多|不超过|触达))/gi),
  ].at(-1)
  const sync = /TA\s*分群|分群同步/i.test(text)
    ? true
    : /属性|实时/.test(text)
      ? false
      : previous?.output === 'audiences'
  const algorithm = /全局|流量分配|分配流量|整体|thompson/i.test(text)
    ? 'thompson'
    : /个性|特征|分段|segment|付费金额/i.test(text)
      ? 'contextual'
      : (previous?.algorithm ?? 'contextual')
  const mentioned: Plan['channels'] = [],
    removed: Plan['channels'] = []
  for (const id of Object.keys(patterns) as Plan['channels']) {
    const hit = patterns[id].exec(text)
    if (!hit) continue
    const prefix = text.slice(0, hit.index)
    if (/(?:去掉|取消|删除|移除|不要|禁用|排除|不用|不发|不使用|不走)\s*$/.test(prefix)) removed.push(id)
    else mentioned.push(id)
  }
  const defaults: Plan['channels'] = sync ? ['webhook', 'email'] : ['push', 'email']
  const initial = sync && previous?.output !== 'audiences' ? defaults : (previous?.channels ?? defaults)
  const channels = (
    mentioned.length && !/增加|添加|加上|加入/.test(text) && !(previous && /预算|单价|每条/.test(text))
      ? mentioned
      : [...new Set([...initial, ...mentioned])]
  ).filter((c) => !removed.includes(c))
  if (!channels.length) return { question: '请至少保留一种可触达渠道。' }
  if (
    previous &&
    !scenario &&
    !duration &&
    !mentioned.length &&
    !removed.length &&
    !/属性|实时|批量|CSV|分群|全局|整体|个性|特征|流量|分段|segment|付费金额|预算|成本|单价|每条|频控|最多|礼包|时段|每天|每日|不超过/i.test(
      text,
    )
  )
    return {
      question: '本地规则无法识别这次调整。可以说「窗口改为 48 小时」或「加入邮件」，也可改用大模型。',
    }
  const rules = localRules(text, channels, days, previous)
  if (typeof rules === 'string') return { question: rules }
  const constraints = text
    .split(/[，。；,\n]/)
    .filter((t) => /礼包|时段/.test(t))
    .join('，')
  const proposal = planSchema.safeParse({
    name: scenario?.name ?? base.name,
    audience: days
      ? '连续 ' + days + ' 天未登录的玩家'
      : scenario && scenario.event !== base.event
        ? scenario.audience
        : base.audience,
    event: scenario?.event ?? base.event,
    hours: duration ? Number(duration[1]) * (duration[2] === '天' ? 24 : 1) : base.hours,
    channels,
    algorithm,
    features:
      algorithm === 'thompson'
        ? []
        : /付费金额/.test(text)
          ? ['total_pay']
          : /分段|segment/i.test(text)
            ? ['segment']
            : previous?.features.length
              ? previous.features
              : [(scenario?.event ?? base.event) === 'login' ? 'inactive_days' : 'segment'],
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
  return preview(proposal.data, store)
}
