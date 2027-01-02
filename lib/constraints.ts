import { z } from 'zod'
import type { Policy, Row, Score } from './domain'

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
export type Usage = {
  depleted?: string[]
  window42?: import('./timing42').Window42
  response42?: { actions: import('./timing42').TimingTable; decay: number }
  manual41?: { action: string; version: string; schedule?: import('./baseline41').Schedule43 }
  contacts: number
  spent: Record<string, number>
  shared?: { dailyCents: number; spentCents: number; batchProgress?: number }
}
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

export function sharedLimit(p: Policy) {
  const v = p.revenue?.uplift?.v250
  return v?.balanced ? v.sharedDailyCents : undefined
}

// Reserve the known per-contact price once, independently of the eventual
// payment. The old budget price may be higher than the fixed cost. A paid
// coupon or a redemption gift is an outcome, not a known assignment cost.
export function sharedUnit(p: Policy, action: string) {
  if (action === 'no_action') return 0
  const unit = p.rules?.budgets.find((b) => b.action === action)?.unitCents ?? 0
  const price = p.revenue?.costs?.find((c) => c.action === action)
  const fixed = (price?.smsCents ?? 0) + (price?.channelCents ?? 0)
  const gift = price?.giftOn === 'contact' ? (price.giftCents ?? 0) : 0
  return Math.max(fixed, unit) + gift
}

const sharedSpend = (usage: Usage) =>
  usage.shared?.spentCents ?? Object.values(usage.spent).reduce((sum, n) => sum + n, 0)

// Pacing only changes preferences. Actual expected effects, costs and the
// payment guard stay in currency units. A flat budget trajectory interpolates
// between maximizing lift and maximizing lift per reserved cent when ahead.
export function paceSharedBudget(p: Policy, scores: Score[], usage?: Usage, at?: number) {
  const daily = sharedLimit(p)
  if (!daily || !usage) return
  const dayMs = 86400000
  const elapsed = at == null ? 0 : ((at + dayMs / 3) % dayMs) / dayMs
  const progress = usage.shared?.batchProgress ?? elapsed
  const fraction = sharedSpend(usage) / daily
  if (fraction <= progress || progress >= 1) return
  const pressure = Math.min(1, (fraction - progress) / (1 - progress))
  const choices = scores.filter((s) => s.id !== 'no_action' && s.draw > 1e-12)
  if (choices.length < 2) return
  const units = choices.map((s) => sharedUnit(p, s.id))
  const anchor = Math.max(1, Math.min(...units))
  for (const [i, s] of choices.entries()) {
    const efficiency = Math.min(1, anchor / Math.max(1, units[i]))
    s.draw *= 1 - pressure * (1 - efficiency)
  }
}

export function ruleExclusions(p: Policy, features: Row, usage: Usage) {
  const daily = sharedLimit(p)
  const reasons: Record<string, string> = {}
  if (!p.rules && daily == null) return reasons
  const r = p.rules ?? emptyRules()
  const available = daily == null ? undefined : Math.max(0, daily - sharedSpend(usage))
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
    if (available != null) {
      const unit = sharedUnit(p, a.id)
      if (available < unit)
        reasonsForAction.push('共享预算不足 · 今日剩余 ' + yuan(available) + '，单次 ' + yuan(unit))
    }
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
