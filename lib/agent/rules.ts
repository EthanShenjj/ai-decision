import { emptyRules, validateRules, type Rules } from '../constraints'
import type { Plan } from './plan'

const costPattern =
  /(?:单价|每条|每次费用|每次成本|每条成本|每封|每次触达成本|成本)[^，。；,\d]{0,10}(\d+(?:\.\d+)?)\s*(元|分)?|(\d+(?:\.\d+)?)\s*(元|分)\s*(?:\/|一|每)(?:条|次|封)/g
function prices(text: string) {
  return [...text.matchAll(costPattern)].map(
    (m) => Number(m[1] ?? m[3]) * ((m[2] ?? m[4]) === '分' ? 1 : 100),
  )
}
export function verifyPlan(plan: Plan, text: string, previous?: Plan) {
  const r = plan.rules ?? emptyRules(),
    old = previous?.rules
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
export function localRules(
  text: string,
  channels: Plan['channels'],
  days?: string,
  previous?: Plan,
): Rules | string {
  const rules = structuredClone(previous?.rules ?? emptyRules())
  rules.budgets = rules.budgets.filter((b) => channels.some((id) => id === b.action))
  if (days)
    rules.audience = [
      ...rules.audience.filter((c) => c.field !== 'inactive_days'),
      { field: 'inactive_days', op: 'gte', value: Number(days) },
    ]
  const cap = text.match(
    /(每周|一周|每天|每日|\d+小时|\d+天)(?:内)?(?:每人)?(?:最多|不超过|触达不超过)(?:触达|发送)?\s*(\d+)次/,
  )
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
  if (/取消预算/.test(text)) rules.budgets = []
  else if (/预算|单价|每条/.test(text)) {
    const amount = text.match(/(?:每天|每日|日)预算(?:改为|为|改成)?\s*(\d+(?:\.\d+)?)\s*元/)
    const action = /短信|sms/i.test(text) ? 'sms' : channels.length === 1 ? channels[0] : undefined
    const old = rules.budgets.find((b) => b.action === action)
    const daily = amount ? Number(amount[1]) * 100 : old?.dailyCents,
      price = prices(text)[0] ?? old?.unitCents
    if (
      !action ||
      !channels.some((c) => c === action) ||
      daily === undefined ||
      !price ||
      price < 1 ||
      [price, daily].some((v) => Math.abs(v - Math.round(v)) > 1e-6)
    )
      return '请指定渠道、日预算和单价，例如短信每天预算 200 元，每条 0.05 元。'
    rules.budgets = [
      ...rules.budgets.filter((b) => b.action !== action),
      { action, dailyCents: Math.round(daily), unitCents: Math.round(price) },
    ]
  }
  return rules
}
