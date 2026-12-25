import { z } from 'zod'
import type { Policy, Row } from './domain'

const amount = z.number().int().min(0).max(1_000_000_000)
export const rulesSchema = z.strictObject({
  audience: z
    .array(
      z.strictObject({
        field: z.enum(['inactive_days', 'total_pay', 'segment']),
        op: z.enum(['gte', 'lte', 'eq']),
        value: z.union([z.number().min(0).finite(), z.string().min(1).max(40)]),
      }),
    )
    .max(8),
  frequency: z
    .strictObject({
      hours: z.number().int().min(1).max(8760),
      max: z.number().int().min(0).max(100000),
    })
    .nullable(),
  budgets: z
    .array(
      z.strictObject({
        action: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/),
        dailyCents: amount.describe('北京时间自然日预算，整数分'),
        unitCents: amount.min(1).describe('单次触达成本，整数分，必须由用户提供'),
      }),
    )
    .max(11),
})
export type Rules = z.infer<typeof rulesSchema>
export type Condition = Rules['audience'][number]
export type Usage = { contacts: number; spent: Record<string, number> }
export const emptyUsage = (): Usage => ({ contacts: 0, spent: {} })
export const emptyRules = (): Rules => ({ audience: [], frequency: null, budgets: [] })
export const fields = { inactive_days: '未登录天数', total_pay: '累计付费（元）', segment: '用户分段' }
export const operators = { gte: '≥', lte: '≤', eq: '=' }
export const conditionLabel = (c: Condition) => fields[c.field] + ' ' + operators[c.op] + ' ' + c.value
export const yuan = (n: number) => (n / 100).toFixed(2) + ' 元'
export const rulesActive = (r?: Rules) => !!(r && (r.audience.length || r.frequency || r.budgets.length))

export function validateRules(r: Rules, actions: string[]) {
  const keys = new Set<string>()
  for (const b of r.budgets) {
    if (b.action === 'no_action' || !actions.includes(b.action) || keys.has(b.action))
      return '预算必须对应唯一的触达路径'
    keys.add(b.action)
  }
  for (const field of Object.keys(fields)) {
    const clauses = r.audience.filter((c) => c.field === field)
    if (field === 'segment') {
      if (
        clauses.some((c) => c.op !== 'eq' || typeof c.value !== 'string') ||
        new Set(clauses.map((c) => c.value)).size > 1
      )
        return '分段仅支持等于一个分段名称'
    } else {
      if (
        clauses.some(
          (c) =>
            typeof c.value !== 'number' || (field === 'inactive_days' && !Number.isInteger(c.value)),
        )
      )
        return '天数须为整数，付费金额须为数字'
      const low = Math.max(0, ...clauses.filter((c) => c.op !== 'lte').map((c) => Number(c.value)))
      const high = Math.min(
        Infinity,
        ...clauses.filter((c) => c.op !== 'gte').map((c) => Number(c.value)),
      )
      if (low > high) return '人群条件范围冲突'
    }
  }
}

export function audienceFailures(conditions: Condition[], features: Row) {
  const common: string[] = []
  for (const c of conditions) {
    const v = features[c.field]
    const ok =
      c.op === 'eq'
        ? v === c.value
        : typeof v === 'number' && (c.op === 'gte' ? v >= Number(c.value) : v <= Number(c.value))
    if (!ok) common.push('人群不符 · ' + conditionLabel(c) + '（当前 ' + (v ?? '缺失') + '）')
  }
  return common
}

export function ruleExclusions(p: Policy, features: Row, usage: Usage) {
  const r = p.rules
  const reasons: Record<string, string> = {}
  if (!r) return reasons
  const common = audienceFailures(r.audience, features)
  if (r.frequency && usage.contacts >= r.frequency.max)
    common.push(
      '频控已达上限 · 近 ' +
        r.frequency.hours +
        ' 小时 ' +
        usage.contacts +
        '/' +
        r.frequency.max +
        ' 次',
    )
  for (const a of p.actions) {
    if (a.id === 'no_action') continue
    const reasonsForAction = [...common]
    const b = r.budgets.find((b) => b.action === a.id)
    if (b) {
      const remaining = b.dailyCents - (usage.spent[a.id] ?? 0)
      if (remaining < b.unitCents)
        reasonsForAction.push(
          '预算不足 · 今日剩余 ' + yuan(Math.max(0, remaining)) + '，单次 ' + yuan(b.unitCents),
        )
    }
    if (reasonsForAction.length) reasons[a.id] = reasonsForAction.join(' / ')
  }
  return reasons
}
