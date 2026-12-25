import { rulesSchema, validateRules, type Usage } from './constraints'
import { z } from 'zod'

export const algos = {
  contextual: 'Contextual Bandit',
  thompson: 'Thompson Sampling',
  random: '均匀随机',
  llm: 'LLM 大模型',
}
export const providers = {
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  kimi: { name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3.1-pro' },
  custom: { name: '自定义兼容接口', baseUrl: '', model: '' },
}
export type Provider = keyof typeof providers
export type Connection = {
  id: string
  provider: Provider
  baseUrl: string
  model: string
  timeout: number
  enabled: boolean
}
export const connectionName = (c: Connection) =>
  providers[c.provider].name +
  ' · ' +
  c.model +
  (c.provider === 'custom' ? ' · ' + new URL(c.baseUrl).host : '')
export type Algorithm = keyof typeof algos
export const hour = 3600000
export const day = 24 * hour
export const dateKey = (t: number) => new Date(t + 8 * hour).toISOString().slice(0, 10)
export const format = (t?: number) =>
  t === undefined ? '—' : new Date(t + 8 * hour).toISOString().slice(0, 19).replace('T', ' ')
export const percent = (v: number | null) => (v == null ? '暂无数据' : (v * 100).toFixed(2) + '%')
export const key = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/, '仅限字母开头的英文、数字和下划线')
  .refine((v) => !(v in Object.prototype), '保留字段')
export const player = z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/, '需要字符串形式的测试标识')
export const timestamp = z.iso.datetime({ offset: true }).transform((v) => Date.parse(v))
const feature = z.object({
  name: key,
  type: z.enum(['bool', 'number', 'enum']),
  values: z.array(z.string().min(1)).max(20),
  max: z.number().positive().finite(),
  required: z.boolean(),
  eligibilityOnly: z.boolean().optional(),
})
export const schema = z
  .object({
    id: key,
    name: z.string().trim().min(1).max(60),
    mode: z.enum(['batch', 'realtime']),
    rules: rulesSchema.optional(),
    audienceSync: z.boolean().optional(),
    brief: z
      .object({
        audience: z.string().trim().min(1).max(160),
        constraints: z.string().trim().max(240),
      })
      .optional(),
    point: key,
    run: key,
    event: key,
    hours: z.number().int().min(1).max(8760),
    algorithm: z.enum(['contextual', 'thompson', 'random', 'llm']),
    llm: z
      .object({
        connection: key,
        fields: z.array(key).max(20),
        instructions: z.string().trim().max(800),
        confirmed: z.boolean(),
      })
      .optional(),
    property: key,
    identity: key,
    identityType: z.enum(['account_id', 'distinct_id']),
    source: key,
    population: key,
    features: z.array(feature).max(20),
    actions: z
      .array(z.object({ id: key, name: z.string().trim().min(1).max(40), condition: z.string() }))
      .min(1)
      .max(12),
    validHours: z.number().int().min(1).max(87600),
  })
  .superRefine((p, ctx) => {
    const error = (field: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [field], message })
    if (p.rules) {
      const issue = validateRules(
        p.rules,
        p.actions.map((a) => a.id),
      )
      if (issue) error('rules', issue)
      for (const c of p.rules.audience) {
        const f = p.features.find((f) => f.name === c.field)
        if (
          c.field === p.identity ||
          (f &&
            (c.field === 'segment'
              ? f.type !== 'enum' || !f.values.includes(String(c.value))
              : f.type !== 'number' || Number(c.value) > f.max))
        )
          error('rules', '人群条件与特征类型或取值范围不匹配')
      }
    }
    if (p.audienceSync) {
      if (p.mode !== 'batch' || !['contextual', 'thompson'].includes(p.algorithm))
        error('mode', 'TA 分群同步仅支持两种学习模式的批量策略')
      if (p.identityType !== 'account_id') error('identityType', '分群同步使用账号 ID')
      if (
        p.actions.length !== 3 ||
        !['webhook', 'email'].every((id) => p.actions.some((a) => a.id === id && a.condition))
      )
        error('actions', '请分别为 webhook 和 email 设置资格条件，保留 no_action 作为无资格时的内部结果')
    }
    if (
      new Set(p.actions.map((a) => a.id)).size !== p.actions.length ||
      !p.actions.some((a) => a.id === 'no_action' && !a.condition)
    )
      error('actions', '路径 ID 须唯一，并保留无条件的 no_action')
    const fields = p.features.map((f) => f.name)
    if (
      new Set(fields).size !== fields.length ||
      fields.some((n) =>
        [p.identity, 'account_id', 'distinct_id', 'player_key', 'push_id', 'run_id'].includes(n),
      )
    )
      error('features', '特征名重复或包含身份字段')
    if (p.algorithm === 'contextual' && !p.features.some((f) => !f.eligibilityOnly))
      error('features', '个性化路径选择至少需要一个用于评分的用户特征')
    if (p.features.some((f) => f.eligibilityOnly && f.type !== 'bool'))
      error('features', '仅布尔字段可设为仅校验资格')
    if (p.algorithm === 'llm') {
      if (!p.llm?.confirmed) error('llm', '请先选择模型并确认允许外发的字段')
      else if (p.llm.fields.some((k) => !fields.includes(k))) error('llm', '外发字段必须是当前策略特征')
    }
    for (const f of p.features)
      if (f.type === 'enum' && (!f.values.length || new Set(f.values).size !== f.values.length))
        error(f.name, '请填写不重复的枚举值')
    for (const a of p.actions)
      if (a.condition && !p.features.some((f) => f.name === a.condition && f.type === 'bool'))
        error(a.id, '资格条件需要布尔特征')
  })
export type Policy = z.infer<typeof schema>
export const template: Policy = {
  id: 'recall',
  name: '沉默玩家召回',
  point: 'return_point',
  mode: 'realtime',
  run: 'R01',
  algorithm: 'contextual',
  event: 'login',
  hours: 72,
  source: 'demo_game',
  population: 'recall_R01',
  property: 'ai_recall_route',
  identity: 'player_key',
  identityType: 'account_id',
  validHours: 2160,
  features: [
    { name: 'inactive_days', type: 'number', max: 365, values: [], required: true },
    { name: 'total_pay', type: 'number', max: 100000, values: [], required: false },
    { name: 'push_allowed', type: 'bool', max: 1, values: [], required: false },
    { name: 'sms_allowed', type: 'bool', max: 1, values: [], required: false },
  ],
  actions: [
    { id: 'push', name: '普通 Push', condition: 'push_allowed' },
    { id: 'push_reward', name: '礼包 Push', condition: 'push_allowed' },
    { id: 'sms', name: '短信', condition: 'sms_allowed' },
    { id: 'no_action', name: '不触达', condition: '' },
  ],
}
export type Row = Record<string, unknown>
export function inputFeatures(p: Policy) {
  const fields =
    p.algorithm === 'thompson'
      ? p.features.filter((f) => p.actions.some((a) => a.condition === f.name))
      : [...p.features]
  for (const c of p.rules?.audience ?? []) {
    if (fields.some((f) => f.name === c.field)) continue
    fields.push({
      name: c.field,
      type: c.field === 'segment' ? 'enum' : 'number',
      max: Number.MAX_SAFE_INTEGER,
      values: c.field === 'segment' ? [...new Set([String(c.value), 'A', 'B'])] : [],
      required: false,
      eligibilityOnly: true,
    })
  }
  return fields
}
export function example(p: Policy): Row {
  const sample: Row = { inactive_days: 7, total_pay: 1288, sms_allowed: false }
  return {
    [p.identity]: 'P007',
    ...Object.fromEntries(
      inputFeatures(p).map((f) => [
        f.name,
        f.type === 'enum'
          ? f.values[0]
          : f.type === 'bool'
            ? f.name !== 'sms_allowed'
            : Math.min(Number(sample[f.name]) || 1, f.max),
      ]),
    ),
  }
}
export type Draft = { config: Policy; revision: number }
export type AudienceGroup = {
  action: 'webhook' | 'email'
  name: string
  display: string
  count: number
  verified: boolean
  remoteId?: number
}
export type AudienceSync = {
  batch: string
  target: string
  status: 'syncing' | 'failed' | 'ready'
  groups: AudienceGroup[]
  skipped: number
  at: number
  expires: number
  attempt: number
  error?: string
}
export type Binding = {
  id: string
  config: Policy
  version: number
  revision: number
  start: number
  end: number
  paused: boolean
  batch?: string
  sync?: AudienceSync
}
export type Params = { s: number; f: number; w: number[]; sd: number[] }
export type Model = {
  id: string
  params: Record<string, Params>
  n: number
  at: number
  manifest: string[]
  parent?: string
}
export type Score = { id: string; mean: number | null; draw: number }
export type Evaluation = {
  usage?: Usage
  blocked?: boolean
  action: string
  scores: Score[]
  excluded: Record<string, string>
  x: number[]
  features: Row
  model: string
  seed?: number
  llm?: {
    provider: Provider
    connection: string
    reason: string
    ms: number
    fields: string[]
    candidates: string[]
  }
}
export type Prediction = {
  id: string
  player: string
  line: number
  at: number
  expires: number
  eval?: Evaluation
  error?: string
}
export type Batch = { id: string; binding: string; at: number; rows: Prediction[]; digest: string }
export type Interval = [number, number]
export type Decision = {
  id: string
  binding: string
  player: string
  at: number
  end: number
  eval: Evaluation
  prediction?: string
  write: 'pending' | 'accepted' | 'unknown' | 'rejected'
  route: string
  attempts: number
  accepted?: number
  visible?: number
  delivery?: string
  event?: string
  eventAt?: number
  eventReceived?: number
  ambiguous?: boolean
  gaps: Interval[]
  rewards: { at: number; value: number; event?: string; model: string }[]
  conflict?: boolean
}
export type Item = {
  id: string
  request: string
  index: number
  player: string
  at: number
  run: string
  decision?: string
  error?: string
  write?: string
  signals: Row
}
export type EventRow = { event_id: string; player_key: string; event_name: string; occurred_at: number }
export type Feedback = {
  source_id: string
  population_id: string
  batch_id: string
  event_name: string
  coverage_start: number
  coverage_end: number
  is_complete: boolean
  events: EventRow[]
}
export type Receipt = Omit<Feedback, 'events'> & {
  // A targeted warehouse query cannot certify other accounts in the population.
  decisionId?: string
  at: number
  accepted: number
  duplicate: number
  errors: string[]
  digest: string
}
export type Audit = { at: number; message: string }
export type State = {
  login1772?: LoginMonitor
  taProject?: string
  env: 'simulation' | 'test'
  now: number
  connections: Connection[]
  drafts: Draft[]
  bindings: Binding[]
  id: string
  decisions: Decision[]
  requests: Item[]
  batches: Batch[]
  receipts: Receipt[]
  models: Omit<Model, 'manifest'>[]
  audit: Audit[]
  coverage: Interval[]
  lastCalls: Record<string, number>
}
export type LoginMonitor = {
  checked: number
  latest: number | null
  error?: string
  failedAt?: number
  model: string
  samples: number
  progressCheck?: { low: string; high: string; actions: string[] }
  skipped: { demo: number; delivery: number; overlap: number }
  rows: {
    id: string
    run: string
    action: string
    at: number
    end: number
    first?: number
    reward?: number
    conflict?: boolean
  }[]
}
export const reward = (d: Decision) => d.rewards.at(-1)?.value
export const isEffective = (d: Decision) => d.write === 'accepted'
export function predictionStatus(r: Prediction, d: Decision | undefined, bound: boolean, now: number) {
  if (r.error) return r.error
  if (d) return isEffective(d) ? '已生效' : '回写未确认'
  if (r.expires <= now) return '已过期'
  return bound ? '待生效' : '未绑定'
}
export function status(d: Decision, now: number) {
  if (d.conflict) return '待更正'
  if (d.ambiguous || !isEffective(d)) return '待核对'
  if (d.rewards.length) return '已结算'
  if (now >= d.end) return '待补数据'
  return d.event ? '已命中' : '观察中'
}
export class DomainError extends Error {
  constructor(
    public code: string,
    public field = '',
    public http = 400,
  ) {
    super(code)
  }
}
export function check(condition: unknown, code: string, field = '', http = 400): asserts condition {
  if (!condition) throw new DomainError(code, field, http)
}
