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
export const halfLifeDays = 28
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
export const windowSchema = z.number().int().min(1).max(8760)
export const multiTouchSchema = z.strictObject({ lookbackHours: z.number().int().min(1).max(720) })
const cents = z.number().int().nonnegative().max(1_000_000_000)
export const costSchema = z.strictObject({
  action: key,
  smsCents: cents.optional(),
  channelCents: cents.optional(),
  couponCents: cents.optional(),
  giftCents: cents.optional(),
  giftOn: z.enum(['payment', 'contact']).optional(),
  billing: z.enum(['activation', 'execution', 'sent']).optional(),
})
export type CostRule = z.infer<typeof costSchema>
export type PaidCosts = { couponCents?: number; giftCents?: number }
export type Costs = {
  smsCents: number
  channelCents: number
  couponCents: number
  giftCents: number
  totalCents: number
}
const basisPoints = z.number().int().min(0).max(10000)
export const defaultDropBps = 100
export const DEFAULT_ADAPTIVE_CEILING_BPS = 2000
export const payGuardSchema = z
  .strictObject({
    maxDropBps: basisPoints,
    autoCorrect: z.boolean().optional(),
    maxCorrectionLossBps: basisPoints.optional(),
    adaptiveCorrectionLimit: z.boolean().optional(),
    referenceBps: basisPoints.min(1).optional(),
  })
  .refine((g) => g.referenceBps == null || g.maxDropBps <= g.referenceBps, '允许降幅不能大于基准付费率')
  .refine(
    (g) => g.maxCorrectionLossBps == null || g.autoCorrect === true,
    '纠偏净收益损失上限需要开启付费率自动纠偏',
  )
  .refine(
    (g) => !g.adaptiveCorrectionLimit || (g.autoCorrect === true && g.maxCorrectionLossBps != null),
    '动态调整纠偏上限需要开启付费率自动纠偏并指定净收益损失硬上限',
  )
export type PayGuard = z.infer<typeof payGuardSchema>
export const v250Defaults = {
  hierarchy: true,
  stability: true,
  exploration: true,
  individual: true,
  longTerm: true,
  explain: true,
}
export const v251Defaults = { ...v250Defaults, fastRecovery: true }
export const v262Defaults = { ...v251Defaults, integrated: true }
export const v265Defaults = { ...v262Defaults, adaptive: true }
export const v270Defaults = { ...v265Defaults, responsive: true }
export const v280Defaults = { ...v270Defaults, intelligent: true }
export const v295Defaults = { ...v280Defaults, balanced: true, shortLossBps: 1000, thirtyLossBps: 1000 }
export const v296Defaults = { ...v295Defaults, sparseEvidence: true }
// Absence of both manual ceilings opts into automatic horizon balancing.
export const v297Defaults = {
  ...v280Defaults,
  balanced: true,
  sparseEvidence: true,
  horizonBalance: true,
}
export const v298Defaults = { ...v297Defaults, preciseCredit: true }
export const v299Defaults = { ...v298Defaults, earlyGuard: true }
export const v250Schema = z.strictObject({
  sparseEvidence: z.boolean().optional(),
  horizonBalance: z.boolean().optional(),
  preciseCredit: z.boolean().optional(),
  earlyGuard: z.boolean().optional(),
  balanced: z.boolean().optional(),
  shortLossBps: basisPoints.optional(),
  thirtyLossBps: basisPoints.optional(),
  sharedDailyCents: z.number().int().min(0).max(1_000_000_000).optional(),
  intelligent: z.boolean().optional(),
  responsive: z.boolean().optional(),
  adaptive: z.boolean().optional(),
  integrated: z.boolean().optional(),
  fastRecovery: z.boolean().optional(),
  hierarchy: z.boolean(),
  stability: z.boolean(),
  exploration: z.boolean(),
  individual: z.boolean(),
  longTerm: z.boolean(),
  explain: z.boolean(),
  donorId: key.optional(),
})
export const upliftSchema = z.strictObject({
  exploreBps: basisPoints,
  minSamples: z.number().int().min(1).max(100000),
  v250: v250Schema.optional(),
  adaptive: z.boolean().optional(),
  individual: z.boolean().optional(),
  autoSegment: z.boolean().optional(),
  recover: z.boolean().optional(),
  continual: z.boolean().optional(),
  rapid: z.boolean().optional(),
  memory: z.boolean().optional(),
  actionGuard: z.boolean().optional(),
  resilience: z.boolean().optional(),
  swift: z.boolean().optional(),
})
export const revenueSchema = z
  .strictObject({
    capCents: cents.min(1),
    // Absence preserves V2.0.0. An empty array opts into net scoring with budget prices.
    costs: z.array(costSchema).max(11).optional(),
    payGuard: payGuardSchema.optional(),
    uplift: upliftSchema.optional(),
  })
  .refine((r) => !r.payGuard || !!r.costs, '付费率约束仅适用于净收益目标')
  .refine((r) => !r.uplift || !!r.costs, '因果增量需要净收益目标')
export const defaultCapCents = 50_000
export const money = (cents?: number | null) => (cents == null ? '—' : '¥' + (cents / 100).toFixed(2))
export function revenueReward(amountCents: number, capCents: number) {
  check(
    Number.isSafeInteger(amountCents) &&
      amountCents >= 0 &&
      Number.isSafeInteger(capCents) &&
      capCents > 0,
    'AMOUNT_INVALID',
  )
  return Math.min(amountCents, capCents) / capCents
}
export const anchorNames = { decision: '决策生效', sent: '实际发送', delivered: '实际送达' }
export type Anchor = keyof typeof anchorNames
export const anchorSchema = z.enum(['decision', 'sent', 'delivered'])
export const deliveryNames = {
  sent: '已发送',
  delivered: '已送达',
  failed: '发送失败',
  blocked: '被拦截',
}
export type Execution = {
  id?: string
  delivery: keyof typeof deliveryNames
  at: number
  received: number
}
export const experimentArms = { ai: 'AI 组', manual: '人工策略组', holdout: '不触达组' }
export type ExperimentArm = keyof typeof experimentArms
const share = z.number().int().min(1).max(98)
const confirmationSchema = z.strictObject({
  mode: z.enum(['pilot', 'conversion', 'commercial']),
  holdoutBaselinePercent: z.number().gt(0).lt(100),
  refundHours: z.number().int().min(0).max(8760),
  dailyUsers: z.number().int().positive().max(100000000).optional(),
  baselineReference: z.string().trim().min(1).max(128).optional(),
  candidateBinding: player.optional(),
  candidateDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  commercial: z
    .strictObject({
      sdCents: z.number().positive().max(1e9),
      manualGapCents: z.number().positive().max(1e9),
      holdoutGapCents: z.number().positive().max(1e9),
      manualMarginCents: z.number().nonnegative().max(1e9),
      holdoutMarginCents: z.number().nonnegative().max(1e9),
      minimum: z
        .strictObject({
          ai: z.number().int().min(30),
          manual: z.number().int().min(30),
          holdout: z.number().int().min(30),
        })
        .optional(),
    })
    .optional(),
})
export type Confirmation = z.infer<typeof confirmationSchema>
export const autonomyDefaults = {
  transfer: true,
  priorWeight: 20,
  batchCap: 10,
  openUsers: 100,
  unitCents: 100,
  openCents: 10000,
  complaints: 1,
  optouts: 5,
  failPercent: 20,
  dropPercent: 50,
  riskAccepted: false,
}
export const intelligenceDefaults = {
  family: '',
  floorPercent: 5,
  seedAccepted: false,
  refundReservePercent: 100,
  loginCents: 0,
  payerCents: 0,
}
export const sequenceDefaults = { maxSteps: 2, gapHours: 24, clickWaitHours: 12, benchmarkPct: 0 }
export const journeyDefaults = { schedule: 'full' as const, priorSamples: 12, minBatch: 20 }
export const autopilotDefaults = {
  hours: [9, 14, 20],
  gapHours: 24,
  weeklyMax: 3,
  minGainCents: 1,
  caution: 0.25,
  fatigueCents: 0,
}
const programSchema = z.strictObject({
  autopilot: z
    .strictObject({
      journey: z
        .strictObject({
          sequence: z
            .strictObject({
              maxSteps: z.number().int().min(1).max(3),
              gapHours: z.number().int().min(1).max(168),
              clickWaitHours: z.number().int().min(0).max(168),
              benchmarkPct: z.number().int().min(0).max(30),
            })
            .optional(),
          schedule: z.enum(['full', 'fixed', 'split']),
          priorSamples: z.number().int().min(1).max(100),
          minBatch: z.number().int().min(1).max(5000),
        })
        .optional(),
      hours: z
        .array(z.number().int().min(0).max(23))
        .min(1)
        .max(12)
        .refine((v) => new Set(v).size === v.length),
      gapHours: z.number().int().min(1).max(168),
      weeklyMax: z.number().int().min(1).max(14),
      minGainCents: z.number().int().min(0).max(1000000),
      caution: z.number().finite().min(0).max(3),
      fatigueCents: z.number().int().min(0).max(1000000),
    })
    .optional(),
  adaptive: z.boolean().optional(),
  bank: z
    .array(
      z.strictObject({
        action: key,
        channel: key,
        content: key,
        incentive: key,
        stock: z.number().int().min(0).max(100000000).optional(),
        manualCount: z.number().int().min(0).max(100000000).default(0),
      }),
    )
    .min(1)
    .max(11),
  segment: key.optional(),
  cadenceMinutes: z.number().int().min(5).max(1440).default(30),
  manualReference: z.string().trim().max(96).default(''),
})
export type Program = z.infer<typeof programSchema>
const intelligenceSchema = z.strictObject({
  program: programSchema.optional(),
  family: z
    .string()
    .trim()
    .max(48)
    .regex(/^[a-zA-Z0-9_-]*$/),
  floorPercent: z.number().int().min(1).max(10),
  seedAccepted: z.boolean(),
  refundReservePercent: z.number().int().min(10).max(100),
  loginCents: z.number().int().min(0).max(1000000),
  payerCents: z.number().int().min(0).max(1000000),
})
const riskAmount = z.number().int().positive().max(1e12)
const autonomySchema = z.strictObject({
  transfer: z.boolean(),
  priorWeight: z.number().int().min(1).max(100),
  batchCap: z.number().int().min(1).max(5000),
  openUsers: z.number().int().min(1).max(1e7),
  unitCents: riskAmount,
  openCents: riskAmount,
  complaints: riskAmount,
  optouts: riskAmount,
  failPercent: z.number().gt(0).max(100),
  dropPercent: z.number().gt(0).max(100),
  riskAccepted: z.boolean(),
})
const experimentSchema = z.strictObject({
  confirmation: confirmationSchema.optional(),
  optimization: z
    .strictObject({
      autonomy: autonomySchema.optional(),
      intelligence: intelligenceSchema.optional(),
      users: z.number().int().positive().max(1e9).optional(),
      ratePercent: z.number().min(0).max(100).optional(),
      layers: z.number().int().min(1).max(1000),
      coveragePercent: z.number().gt(0).max(100),
    })
    .optional(),
  adaptiveLearning: z
    .strictObject({
      objective: z.enum(['conversion', 'incremental_net_value']),
    })
    .optional(),
  ai: share,
  manual: share,
  holdout: share,
  priority: z.array(key).min(1).max(11),
  uplift: z
    .strictObject({
      minPerAction: z.number().int().min(1).max(100000),
      minLiftPercent: z.number().min(0).max(100),
    })
    .optional(),
  economics: z
    .strictObject({
      sendCostCents: z.number().int().min(0).max(1_000_000_000).optional(),
      aiCostCents: z.number().int().min(0).max(1_000_000_000).optional(),
    })
    .optional(),
  verification: z
    .strictObject({
      baselinePercent: z.number().gt(0).lt(100),
      targetPercent: z.number().gt(0).lt(100),
      graceMinutes: z.number().int().min(1).max(10080),
    })
    .optional(),
  coldStart: z
    .strictObject({
      minSamples: z.number().int().min(1).max(100000),
      explorePercent: z.number().int().min(0).max(50),
      adaptive: z.boolean().optional(),
    })
    .optional(),
})
export type Experiment = z.infer<typeof experimentSchema>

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
    experiment: experimentSchema.optional(),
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
    hours: windowSchema,
    algorithm: z.enum(['contextual', 'thompson', 'random', 'llm']),
    learning: z.enum(['cumulative', 'recent']).optional(),
    warmStart: z.strictObject({ from: key.optional() }).optional(),
    multiTouch: multiTouchSchema.optional(),
    revenue: revenueSchema.optional(),
    monitor: z
      .strictObject({
        pair: z.tuple([key, key]),
        candidates: z.array(key).min(2).max(12),
        dailyLimit: z.number().int().min(1).max(1000000),
        autoAdapt: z.boolean().optional(),
        dailyCents: z.number().int().min(0).max(1000000000).optional(),
      })
      .optional(),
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
      .array(
        z.object({
          id: key,
          name: z.string().trim().min(1).max(40),
          condition: z.string(),
          attributionHours: windowSchema.optional(),
          attributionFrom: anchorSchema.optional(),
          channel: key.optional(),
        }),
      )
      .min(1)
      .max(12),
    validHours: z.number().int().min(1).max(87600),
  })
  .superRefine((p, ctx) => {
    const error = (field: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [field], message })
    if (p.experiment) {
      const { ai, manual, holdout, priority } = p.experiment
      if (ai + manual + holdout !== 100) error('experiment', '三组流量比例之和必须为 100%')
      if (p.experiment.coldStart && p.revenue) error('experiment', '三组实验的冷启动保护仅支持转化目标')
      const verification = p.experiment.verification
      const confirm = p.experiment.confirmation
      const learning = p.experiment.adaptiveLearning
      const opt = p.experiment.optimization
      const safety = opt?.autonomy
      const program = opt?.intelligence?.program
      if (program) {
        const contacts = p.actions.filter((a) => a.id !== 'no_action')
        if (program.autopilot && !program.adaptive) error('experiment', 'V4.2 需要逐人策略和分级学习')
        const bank = program.bank
        if (
          p.mode !== 'realtime' ||
          (p.source === 'coffeebar_1772' &&
            bank.some(
              (v) => v.channel !== 'email' || v.incentive !== 'none' || v.content !== v.action,
            )) ||
          bank.length !== contacts.length ||
          !contacts.every((a) =>
            bank.some((v) => v.action === a.id && (!a.channel || v.channel === a.channel)),
          ) ||
          new Set(bank.map((x) => JSON.stringify([x.channel, x.content, x.incentive]))).size !==
            bank.length
        )
          error('experiment', 'V4.0 每条触达路径需对应唯一的渠道、内容和激励组合，并使用实时选路')
        if (
          bank.some(
            (v) =>
              (v.incentive === 'none' && v.stock != null) ||
              bank.some((w) => w.incentive === v.incentive && w.stock !== v.stock),
          ) ||
          (bank.some((v) => v.manualCount > 0) && !program.manualReference)
        )
          error('experiment', '无激励时不设库存，同一激励须共享库存，使用人工历史分配时需注明来源')
        if (
          program.segment &&
          !p.features.some(
            (f) => f.name === program.segment && !f.eligibilityOnly && f.type === 'number',
          )
        )
          error('experiment', '人群分层需指定可用的数值特征')
      }
      if (opt?.intelligence && (!safety || !learning || p.algorithm !== 'contextual'))
        error('experiment', 'V3.9 需要 V3.8 自主学习与上下文决策')
      if (
        opt?.intelligence &&
        learning?.objective === 'conversion' &&
        (opt.intelligence.loginCents || opt.intelligence.payerCents)
      )
        error('experiment', '转化实验不能设置额外商业目标权重')
      if (
        safety &&
        (safety.openCents < safety.unitCents ||
          safety.unitCents <
            (p.experiment.economics?.sendCostCents ?? 0) *
              (opt?.intelligence?.program?.autopilot?.journey?.sequence?.maxSteps ?? 1) +
              (p.experiment.economics?.aiCostCents ?? 0))
      )
        error('experiment', '在途限额需覆盖单人风险，单人风险需覆盖发送与 AI 费用')
      if (opt && (!learning || (opt.users == null) !== (opt.ratePercent == null)))
        error('experiment', 'V3.7 需要持续学习，预计人数与历史目标率须同时填写或同时留空')
      if (learning) {
        if (!confirm || !p.experiment.coldStart?.adaptive || !p.experiment.uplift)
          error('experiment', 'V3.6 需同时开启三组确认、增量建模与自适应冷启动')
        if (
          confirm &&
          confirm.mode !== 'pilot' &&
          (learning.objective === 'incremental_net_value') !== (confirm.mode === 'commercial')
        )
          error('experiment', '确认轮的优化目标须与验证指标一致')
      }
      if (confirm) {
        if (
          confirm.candidateDigest &&
          (!confirm.candidateBinding || confirm.mode === 'pilot' || !opt?.autonomy)
        )
          error('experiment', '候选版本需绑定 V3.8 正式实验')
        if (
          !verification ||
          !p.experiment.uplift ||
          confirm.holdoutBaselinePercent >= verification.targetPercent
        )
          error('experiment', 'V3.5 需启用转化增量建模和执行对账，目标转化率须高于两组基线')
        if (confirm.mode !== 'pilot' && (!confirm.baselineReference || p.validHours < 168))
          error('experiment', '正式确认需要人工策略核验记录和至少 7 天入组期')
        if (
          confirm.mode === 'commercial' &&
          (!confirm.commercial ||
            p.experiment.economics?.sendCostCents == null ||
            p.experiment.economics.aiCostCents == null)
        )
          error('experiment', '商业确认需要独立收益计划、实际发送单价和每位 AI 用户成本，免费请填 0')
      }
      if (p.experiment.economics && p.revenue)
        error('experiment', '金额目标请使用原有渠道与补贴成本设置')
      if (p.experiment.uplift) {
        if (!verification || !p.experiment.coldStart?.explorePercent)
          error('experiment', '用户增量建模需启用执行验证、冷启动和非零随机探测比例')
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
          error(
            'experiment',
            '用户增量建模仅支持统一决策窗口的实时个性化转化实验，请关闭历史预热、多触点和近期优先',
          )
      }
      if (verification && (p.revenue || verification.targetPercent <= verification.baselinePercent))
        error('experiment', '执行与增量验证仅支持转化目标，目标转化率须高于基线')
      if (p.audienceSync || p.monitor || !['contextual', 'thompson'].includes(p.algorithm))
        error('experiment', '自动实验仅支持本地学习算法和属性分流，请关闭独立路径预警')
      if (
        new Set(priority).size !== priority.length ||
        priority.some((id) => id === 'no_action' || !p.actions.some((a) => a.id === id))
      )
        error('experiment', '人工策略的优先级必须对应不重复的触达路径')
    }
    if (p.learning && !['contextual', 'thompson'].includes(p.algorithm))
      error('learning', '仅支持本地学习算法')
    if (p.revenue && !['contextual', 'thompson'].includes(p.algorithm))
      error('revenue', '金额奖励仅支持本地学习算法')
    if (p.revenue?.uplift) {
      const reason = upliftRequirement(p)
      if (reason) error('revenue', reason)
    }
    if (p.revenue?.costs) {
      const ids = p.revenue.costs.map((c) => c.action)
      if (
        new Set(ids).size !== ids.length ||
        ids.some((id) => id === 'no_action' || !p.actions.some((a) => a.id === id))
      )
        error('revenue', '每条成本规则必须对应一条不同的触达路径')
      for (const c of p.revenue.costs) {
        if (
          c.billing === 'sent' &&
          (p.actions.find((a) => a.id === c.action)?.attributionFrom ?? 'decision') === 'decision'
        )
          error('revenue', c.action + ' 按实际发送计费需要将归因起点设为发送或送达')
      }
    }
    if (p.multiTouch) {
      if (!['contextual', 'thompson'].includes(p.algorithm))
        error('multiTouch', '多触点仅支持本地学习算法')
      if (
        p.actions.some((a) => a.id !== 'no_action' && (a.attributionFrom ?? 'decision') === 'decision')
      )
        error('actions', '多触点需要为每条触达路径选择实际发送或送达回执')
    }
    if (p.actions.some((a) => a.channel === 'no_action' || (a.channel && a.id === 'no_action')))
      error('actions', '不触达不能作为触达渠道')
    if (p.warmStart && (!['contextual', 'thompson'].includes(p.algorithm) || p.warmStart.from === p.id))
      error('warmStart', '仅本地学习算法可从其他策略预热')
    if (p.monitor) {
      const { pair, candidates, dailyCents } = p.monitor
      if (
        p.monitor.autoAdapt &&
        (p.algorithm !== 'thompson' ||
          p.learning !== 'recent' ||
          p.actions.some((a) => !(p.audienceSync && a.id === 'no_action') && !candidates.includes(a.id)))
      )
        error('monitor', '自动适应仅支持近期优先的全局模型，候选集须覆盖全部可选路径')
      if (!['contextual', 'thompson'].includes(p.algorithm))
        error('monitor', '变化预警仅支持本地学习算法')
      if (pair[0] === pair[1] || !pair.every((id) => candidates.includes(id)))
        error('monitor', '请选择两条不同的监测路径并纳入候选集')
      if (
        new Set(candidates).size !== candidates.length ||
        candidates.some((id) => !p.actions.some((a) => a.id === id)) ||
        candidates.includes('no_action') === !!p.audienceSync
      )
        error('monitor', '固定候选集须符合当前路径和不触达规则')
      if (p.rules?.budgets.some((b) => candidates.includes(b.action)) && dailyCents === undefined)
        error('monitor', '请填写随机分配的每日费用上限')
    }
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
    if (p.actions.some((a) => a.id === 'no_action' && (a.attributionFrom ?? 'decision') !== 'decision'))
      error('actions', '不触达只能从决策生效时间起算')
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

export function upliftRequirement(p: Policy): string | undefined {
  if (!p.revenue?.costs || p.algorithm !== 'contextual') return '因果增量需要个性化路径选择和净收益目标'
  if (
    p.audienceSync ||
    p.actions.length < 2 ||
    !p.actions.some((a) => a.id === 'no_action' && !a.condition)
  )
    return '请保留至少一条触达路径和可随机分配的不触达路径，关闭 TA 分群同步'
  const integrated = p.revenue.uplift?.v250?.integrated
  if (p.monitor || p.warmStart || p.learning === 'recent' || (p.multiTouch && !integrated))
    return integrated
      ? '请关闭独立变化监测、历史预热，使用累计学习'
      : '请关闭变化监测、历史预热和多触点，使用累计学习'
  if (!integrated && (hasDifferentWindows(p) || usesReceipts(p)))
    return '请统一所有路径的归因窗口，并从决策生效时起算'
  const inputs = p.features.filter((f) => !f.eligibilityOnly)
  const settings = p.revenue.uplift
  if (settings?.v250) {
    const { balanced, intelligent, shortLossBps, thirtyLossBps, sharedDailyCents } = settings.v250
    const { sparseEvidence, horizonBalance, preciseCredit, earlyGuard } = settings.v250
    if (earlyGuard && !preciseCredit) return 'V2.9.9 需要开启 V2.9.8'
    if (preciseCredit && !horizonBalance) return 'V2.9.8 需要开启 V2.9.7'
    if (horizonBalance && !sparseEvidence) return 'V2.9.7 需要开启 V2.9.6'
    if (sparseEvidence && !balanced) return 'V2.9.6 需要开启 V2.9.5'
    if (balanced && !intelligent) return 'V2.9.5 需要开启 V2.8.0'
    if (!balanced && (shortLossBps != null || thirtyLossBps != null || sharedDailyCents != null))
      return '短期净收益保护与共享预算需要开启 V2.9.5'
    if (settings.v250.intelligent && !settings.v250.responsive) return 'V2.8.0 需要开启 V2.7.0'
    if (settings.v250.responsive && !settings.v250.adaptive) return 'V2.7.0 需要开启 V2.6.5'
    if (settings.v250.adaptive && !integrated) return 'V2.6.5 需要开启联合归因与分群恢复'
    if (integrated && (!settings.v250.stability || !settings.v250.fastRecovery))
      return 'V2.6.2 需要开启持续学习与快速恢复'
    if (settings.v250.fastRecovery && !settings.v250.stability)
      return 'V2.5.1 快速恢复需要开启持续学习与恢复'
    if (!p.revenue.payGuard || !settings.exploreBps) return 'V2.5.0 需要开启付费率约束并保留随机探索'
    if (settings.v250.donorId === p.id) return '迁移来源必须是其他策略'
    if (settings.v250.longTerm && modelWindow(p) >= 90 * 24) return '长期价值需要短于 90 天的归因窗口'
    if (
      Object.entries(settings).some(([k, v]) => !['v250', 'minSamples', 'exploreBps'].includes(k) && v)
    )
      return 'V2.5.0 请仅使用新版学习选项'
    if (!inputs.length || inputs.filter((f) => f.type === 'number').length > 6)
      return 'V2.5.0 需要决策前特征，数值特征最多 6 个'
    return
  }
  if (p.revenue.uplift?.swift && !p.revenue.uplift.resilience)
    return '快速恢复与止损复核需要开启持续止损与渐进恢复'
  if (p.revenue.uplift?.resilience && !p.revenue.uplift.actionGuard)
    return '持续止损与渐进恢复需要开启动作衰减监测与止损'
  if (p.revenue.uplift?.actionGuard && !p.revenue.uplift.memory)
    return '动作衰减监测与止损需要开启策略记忆与自动择优'
  if (p.revenue.uplift?.memory && !p.revenue.uplift.rapid)
    return '策略记忆与自动择优需要开启快速衰减识别与恢复'
  if (p.revenue.uplift?.rapid && !p.revenue.uplift.continual)
    return '快速衰减识别与恢复需要开启个体化持续学习'
  if (p.revenue.uplift?.continual && !p.revenue.uplift.recover)
    return '个体化持续学习需要开启个体化机会复核'
  if (p.revenue.uplift?.recover && !p.revenue.uplift.autoSegment)
    return '个体化机会复核需要开启自动分群选择与低成本探索'
  if (p.revenue.uplift?.autoSegment && !(p.revenue.uplift.individual && p.revenue.uplift.adaptive))
    return '自动分群选择与低成本探索需要同时启用分群内个体增量、自适应探索与触达保护'
  if (p.revenue.uplift?.individual) {
    const numeric = inputs.filter((f) => f.type === 'number').length
    if (numeric === inputs.length || numeric < 1 || numeric > 6)
      return '分群内个体增量需要至少一个枚举或布尔分群特征，以及 1 至 6 个决策前数值特征'
    return
  }
  if (!inputs.length || inputs.some((f) => f.type === 'number'))
    return '请用枚举或布尔特征分群，连续数值需先分段或启用分群内个体增量'
}

export function windowHours(p: Policy, id: string) {
  const action = p.actions.find((a) => a.id === id)
  check(action, 'UNKNOWN_ACTION')
  return action.attributionHours ?? p.hours
}
export function attributionEnd(p: Policy, id: string, at: number) {
  return at + windowHours(p, id) * hour
}
export function usesReceipts(p: Policy) {
  return p.actions.some((a) => (a.attributionFrom ?? 'decision') !== 'decision')
}
export function initialWindow(p: Policy, id: string, at: number) {
  const attributionFrom = p.actions.find((a) => a.id === id)?.attributionFrom ?? 'decision'
  const end = attributionEnd(p, id, at)
  // Keep the original write retry deadline until the requested evidence arrives.
  return attributionFrom === 'decision'
    ? { end, gaps: [[at, end]] as Interval[] }
    : { end, gaps: [], attributionFrom }
}
// Compare effective attribution semantics, including policies saved before overrides existed.
export function effectiveActions(p: Policy) {
  return p.actions.map(({ id, name, condition, attributionHours, attributionFrom, channel }) => ({
    id,
    ...(p.multiTouch ? { channel: channel ?? id } : {}),
    name,
    condition,
    attributionHours: attributionHours ?? p.hours,
    attributionFrom: attributionFrom ?? 'decision',
  }))
}
// A forced TA skip does not compete with the two channels.
function competingPaths(p: Policy) {
  return effectiveActions(p).filter((a) => !p.audienceSync || a.id !== 'no_action')
}
export function hasDifferentWindows(p: Policy) {
  return new Set(competingPaths(p).map((a) => a.attributionHours)).size > 1
}
export function modelWindow(p: Policy) {
  return Math.max(...competingPaths(p).map((a) => a.attributionHours))
}
export function monitorWindow(p: Policy) {
  return p.monitor ? Math.max(...p.monitor.pair.map((id) => windowHours(p, id))) : modelWindow(p)
}
export function windowSummary(p: Policy) {
  return hasDifferentWindows(p) || usesReceipts(p)
    ? competingPaths(p)
        .map(
          (a) =>
            a.name +
            ' ' +
            (usesReceipts(p) ? anchorNames[a.attributionFrom] + '后 ' : '') +
            a.attributionHours +
            ' 小时',
        )
        .join('、')
    : modelWindow(p) + ' 小时'
}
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
  forecastSource?: string
  knowledge?: import('./knowledge').Evidence[]
  contest?: import('./competition').Champion
  rollout?: import('./rollout').Rollout
  confirmationPlan?: {
    version: string
    deadline: number
    model: string
    candidateVersion?: string
    minimum: Record<ExperimentArm, number>
  }
  demoExperiment?: true
  id: string
  config: Policy
  version: number
  revision: number
  start: number
  end: number
  paused: boolean
  // First compatible version included in this policy's learning history.
  learningEpoch?: number
  learningChange?: { action: 'reset' | 'restore'; reason: string }
  warmStart?: WarmSource
  batch?: string
  sync?: AudienceSync
}
export type WarmSource = {
  root: string
  at: number
  policy: string
  name: string
  bindings: string[]
  kind: 'contextual' | 'global'
  samePopulation: boolean
  count: number
}
export type WarmPreview = { source?: WarmSource; message: string; weight?: number }
export type LearningPreview = {
  at: number
  token: string
  epoch: number
  samples: number
  observing: number
  restore?: { epoch: number; samples: number; observing: number }
}
export type Params = { s: number; f: number; w: number[]; sd: number[] }
export type TouchContext = {
  asOf: number
  count: number
  recent24: number
  last?: string
  channels: Record<string, { count: number; lastAt: number; responses: number }>
}
export type Encoding = {
  version: 1
  scales: Record<string, { low: number; high: number; log: boolean }>
}
export type PayShock = {
  action: string
  gap: number
  overstatement: number
}
export type PayCostControl = {
  lossRate: number
  targetRate: number
  credit: number
}
export type PayAdjustment = {
  costControl?: PayCostControl
  recentCost?: PayCostControl
  shock?: PayShock
  recovery?: { action: string; surplusRate: number; allowance: number; dailyReserve: number }
  mode: 'tighten' | 'release'
  extra: number
  discounts: Record<string, number>
}
export type PayCorrection = {
  through: number
  expires: number
  n: number
  paid: number
  floor: number
  coverage: number
  latestRate: number | null
  latestFloor: number | null
  status: 'insufficient' | 'incomplete' | 'stable' | 'tighten' | 'release'
  adjustment?: PayAdjustment
}
export type Model = {
  valueModel?: import('./value-model').ValueModel
  conversionUplift?: import('./conversion-uplift').ConversionUpliftModel
  // Only trainable AI rows from this binding, excluding all borrowed data.
  coldStart?: {
    samples: number
    converted: number
    byAction?: Record<string, { samples: number; converted: number }>
  }
  hourly?: import('./hourly-v270').HourlyProtection
  history250?: {
    autoSources?: string[]
    rejectedSources?: string[]
    automaticN?: number
    thirtyN?: number
    reconciledN?: number
    deductedCents?: number
    signature: string
    donorId?: string
    donorN: number
    maturedN: number
    donorMaturedN: number
  }
  uplift?: import('./uplift').UpliftModel
  payCorrection?: PayCorrection
  paidCosts?: Record<string, PaidCosts>
  spend?: Pick<Model, 'params' | 'touchStats'> & {
    mean: number
    second: number
    squares: Record<string, number>
  }
  touchStats?: Record<string, { s: number; f: number }>
  reliability?: Record<string, number>
  sendRates?: Record<string, number>
  id: string
  params: Record<string, Params>
  n: number
  at: number
  manifest: string[]
  parent?: string
  encoding?: Encoding
  inherited?: number
  warm?: {
    stage: 'prior' | 'blend' | 'local' | 'withdrawn'
    weight: number
    count: number
    signature: string
    cutoff: number
  }
  learningEpoch?: number
  decay?: {
    cutoff: number
    halfLifeDays: number
    weight: number
    inheritedWeight: number
    periods?: import('./adaptation').Period[]
  }
}
export type Score = {
  hasFuture?: boolean
  thirtyCents?: number
  ninetyCents?: number
  ninetySE?: number
  deductionCents?: number
  uplift?: {
    v250?: {
      shortCents: number | null
      futureCents: number | null
      combinedCents: number | null
      donorWeight: number
      priorWeight: number
      contributions: { feature: string; cents: number }[]
    }
    effectCents: number | null
    controlNetCents: number | null
    treatedN: number
    controlN: number
    controlRate?: number
    marginCents?: number | null
    guarded?: boolean
    individual?: {
      baseCents: number
      adjustmentCents: number
      contributions: { feature: string; cents: number }[]
    }
  }
  id: string
  mean: number | null
  draw: number
  reliability?: number
  payRate?: number
  paySE?: number
  payerCents?: number
  expectedCents?: number
  billRate?: number
  expectedCosts?: Costs
  netCents?: number
  correctionNetCents?: number
}
export type CorrectionLimit = {
  // The effective limit at assignment time, including for historical reports.
  maxLossBps: number
  adaptive?: {
    ceilingBps: number
    signalRate: number
    channelDrop: number
    headroom: number
    shock?: PayShock
    control?: PayCostControl & { beforeRate: number; beforeNetCents: number }
    recentSaving?: PayCostControl & { beforeRate: number; beforeNetCents: number }
    saving?: { action: string; surplusRate: number; beforeRate: number; beforeNetCents: number }
  }
  baselineNetCents: number
  minimumNetCents: number
  unlimitedNetCents: number
  planNetCents: number
  requestedRate: number
  status: 'within' | 'substitute' | 'reduced'
}
export type PayPlan = {
  valueGuard?: {
    ninetyReference?: number
    ninetyPlanned?: number
    ninetyLimited?: boolean
    horizonBalance?: boolean
    longShare: number
    shortReference: number
    shortPlanned: number
    thirtyReference?: number
    thirtyPlanned?: number
    missingThirty?: boolean
  }
  lossLimit?: CorrectionLimit
  correction?: PayAdjustment
  partial?: boolean
  netAction: string
  referenceRate: number
  floorRate: number
  reserve: number
  planRate: number
  probeRate: number
  infeasible: boolean
  mix: { id: string; share: number }[]
}
export type SegmentGate = {
  monitor?: {
    actions?: Record<string, ActionHealth>
    memory?: {
      saved?: string
      version: string
      selected: 'current' | 'history' | 'paused'
      review: 'none' | 'quiet' | 'verify'
      compared: number
      currentESS?: number
      rawMeanCents?: number | null
      balancedMeanCents?: number | null
      recentReversal?: boolean
      historyESS?: number
      meanCents: number | null
      lowerCents: number | null
    }
    status: 'watch' | 'stable' | 'fallback' | 'restored'
    trigger?: 'net' | 'response' | 'hold' | 'positive' | 'shared' | 'rebound'
    fast?: {
      gainScale: number
      pooledRatio: number | null
      recentN: number
      recentWeight: number
      recovery: 'none' | 'net' | 'calibration' | 'memory'
    }
    n: number
    meanCents: number | null
    upperCents: number | null
    weight: number
    exploration: number
    responseN: number
    responseRatio: number | null
  }
  recovered?: { action: string; feature: string }
  enabled: boolean
  replicated?: { action: string; feature: string }
  reason: 'insufficient' | 'no_gain' | 'gain'
  n: number
  changed: number
  gainCents: number
  lowerCents: number | null
}
export type ActionHealth = {
  confirmation?: 'pending' | 'split' | 'later'
  pendingSince?: number
  lossLimitCents?: number
  lowVariance?: number
  lowN?: number
  fastRelease?: boolean
  recoveryScore?: number
  phase?: 'held' | 'trial' | 'ramp' | 'released'
  since?: number
  reviewN?: number
  calibrationCents?: number
  floorCents?: number
  referenceCents?: number
  n: number
  residualCents: number
  penaltyCents: number
  status: 'watch' | 'decay' | 'stop'
}
export type ActionGuardLog = {
  pendingLossCents?: number
  lossLimitCents?: number
  calibratedForecastCents?: number
  reviewRate?: number
  reviewAction?: string
  reviewed?: boolean
  original: string
  recommended: string
  reason: 'none' | 'margin' | 'decay' | 'stop'
  expensive: boolean
  forecastCents: number | null
  edgeCents: number | null
  targeted: boolean
  targetRate: number
}
export type Evaluation = {
  releaseStage?: number
  adaptiveLearning?: import('./value-routing').LearningAudit
  conversionUplift?: import('./conversion-uplift').ConversionUpliftDecision
  assignment?: { stratum: string; baseline: string; planVersion: string; manualVersion?: string }
  arm?: ExperimentArm
  coldStart?: {
    mode: 'baseline' | 'explore' | 'released'
    reason: 'samples' | 'missing' | 'no_conversion' | 'ready'
    samples: number
    converted: number
    baseline: string
    proposed: string
    adaptive?: {
      coverage: number
      confidence: number
      releasePercent: number
      explorePercent: number
      candidate?: string
    }
  }
  uplift?: {
    v250?: {
      integrated?: true
      adaptive?: true
      responsive?: true
      intelligent?: true
      balanced?: true
      sparseEvidence?: true
      horizonBalance?: true
      preciseCredit?: true
      earlyGuard?: true
      hourly?: string[]
      sparse?: string[]
      touchMatched?: string[]
      fastRecovery?: { reviewing: string[]; pooled: string[] }
      best: string
      reason: 'explore' | 'pay_guard' | 'no_action' | 'value'
      drift: string[]
      recovered: string[]
      longTerm: boolean
      transferred: boolean
      exploreLossCents: number
    }
    action: string
    probability: number
    candidates: string[]
    exploring: boolean
    actualExploreRate?: number
    segmentGate?: SegmentGate
    guard?: ActionGuardLog
    explorationShares?: Record<string, number>
    tracking?: { state: 'active' | 'fallback' | 'off'; signal?: number }
    contest?: {
      saved: string
      version: string
      current: string
      history: string
      currentP: number
      historyP: number
      currentNet: number
      historyNet: number
    }
    audit?: {
      personal: string
      baseline: string
      personalP: number
      baselineP: number
      personalNet: number
      baselineNet: number
      probe: boolean
    }
  }
  payPlan?: PayPlan
  touch?: TouchContext
  windowBalance?: boolean
  probe?: {
    action: string
    probability: number
    conditional: number
    candidates: string[]
    baseline?: boolean
  }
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
  steps44?: Decision[]
  parent44?: string
  sequence44?: import('./sequence44').Trace44
  dispatch43?: import('./journey43').Dispatch43
  write: 'pending' | 'accepted' | 'unknown' | 'rejected' | 'withheld'
  route: string
  attempts: number
  accepted?: number
  visible?: number
  delivery?: string
  attributionFrom?: Anchor
  executions?: Execution[]
  requiresExecution?: boolean
  awaitingSilenceCheck?: boolean
  executionInvalid?: boolean
  // Separate from the conversion reward. Present only for complete, verified
  // payment windows in the experiment, including confirmed zero amounts.
  experimentRevenue?: { cents: number; checked: number; orders?: number }
  hermesAttempt?: { node: string; flow: string; day: string }
  hermes?: {
    flow: string
    node: string
    message?: string
    reportDay?: string
    sent?: true
    observed: number
  }
  event?: string
  eventAt?: number
  eventReceived?: number
  ambiguous?: boolean
  attribution?: {
    method: 'direct' | 'last' | 'unique' | 'assisted' | 'unresolved'
    event: string
    owner?: string
  }
  gaps: Interval[]
  revenue?: { amountCents: number; eventIds: string[]; missing?: boolean; paidCosts?: PaidCosts }
  // Per-candidate comparison windows. Never included in settlement revenue.
  controlCents?: Record<string, number>
  creditAudit?: {
    ambiguousTiming?: number
    windowHours: number
    linked: number
    controls: number
    withheld: { event: string; reason: 'organic' | 'late' }[]
  }
  rewards: {
    at: number
    value: number
    event?: string
    model: string
    amountCents?: number
    eventIds?: string[]
    costs?: Costs
    netCents?: number
    paidCosts?: PaidCosts
  }[]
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
export type EventRow = {
  amount_cents?: number
  coupon_cost_cents?: number
  gift_cost_cents?: number
  event_id: string
  player_key: string
  event_name: string
  occurred_at: number
  decision_id?: string
}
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
  monitoring?: import('./drift').Monitoring
  adaptation?: import('./adaptation').Adaptation
  monitorStatus?: Record<string, import('./drift').Check['status']>
  probeUsage?: { count: number; cents: number; extra?: number; extraCents?: number }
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
export const failedExecution = (d: Pick<Decision, 'delivery'>) =>
  d.delivery === 'failed' || d.delivery === 'blocked'
export type WindowDecision = Pick<Decision, 'at' | 'end' | 'attributionFrom' | 'delivery' | 'executions'>
export function attributionStart(d: WindowDecision) {
  if (failedExecution(d)) return
  if (!d.attributionFrom || d.attributionFrom === 'decision') return d.at
  return d.executions?.find((e) => e.delivery === d.attributionFrom)?.at
}
export const reward = (d: Decision) =>
  d.ambiguous ||
  d.attribution?.method === 'assisted' ||
  d.revenue?.missing ||
  ((d.eval.touch || d.revenue) && d.conflict) ||
  attributionStart(d) === undefined
    ? undefined
    : d.rewards.at(-1)?.value
export const converted = (d: Decision) => (reward(d) ?? 0) > 0
export const settledCents = (d: Decision) =>
  reward(d) == null ? undefined : d.rewards.at(-1)?.amountCents
export const isEffective = (d: Pick<Decision, 'write'>) => d.write === 'accepted'
export function predictionStatus(r: Prediction, d: Decision | undefined, bound: boolean, now: number) {
  if (r.error) return r.error
  if (d) return isEffective(d) ? '已生效' : '回写未确认'
  if (r.expires <= now) return '已过期'
  return bound ? '待生效' : '未绑定'
}
export function status(d: Decision, now: number) {
  if (d.executionInvalid) return '待核对'
  if (d.requiresExecution && isEffective(d) && !d.hermes) return '待执行回执'
  if (failedExecution(d)) return d.delivery === 'blocked' ? '被拦截' : '发送失败'
  if (isEffective(d) && attributionStart(d) === undefined) return '待执行回执'
  if (d.conflict) return '待更正'
  if (d.revenue?.missing) return '待补金额'
  if (d.attribution?.method === 'assisted') return '辅助触达'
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
