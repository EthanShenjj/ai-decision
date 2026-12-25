import type { SimulationIntent } from './simulation-intent'
import { rulesSchema } from '../constraints'
import { usageReader } from '../quota'
import type { Store } from '../store'
import { z } from 'zod'
import { check, example, key, schema, template, type Evaluation, type Policy } from '../domain'
import { choose } from '../engine'
import { uid } from '../store'
import { inputs, outputs, routing } from './connectors'

export const channels = {
  push: 'Push',
  email: '邮件',
  sms: '短信',
  in_app: '站内信',
  webhook: 'Webhook',
}
const scoring = {
  inactive_days: { type: 'number', max: 365, values: [] },
  total_pay: { type: 'number', max: 100000, values: [] },
  segment: { type: 'enum', max: 1, values: ['A', 'B'] },
} as const
function keys<T extends object>(map: T) {
  return Object.keys(map) as [keyof T & string, ...(keyof T & string)[]]
}
export const planSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  audience: z.string().trim().min(1).max(160).describe('目标人群描述，实际条件同时写入 rules.audience'),
  event: key.describe('目标事件英文 ID，例如 login、first_pay、tutorial_complete'),
  hours: z.number().int().min(1).max(8760),
  channels: z
    .array(z.enum(keys(channels)))
    .min(1)
    .max(5),
  algorithm: z.enum(['contextual', 'thompson']),
  features: z
    .array(z.enum(keys(scoring)))
    .max(3)
    .describe('个性化评分特征，全局模式传空数组'),
  input: z.enum(keys(inputs)),
  output: z.enum(keys(outputs)),
  rules: rulesSchema.optional(),
  constraints: z.string().trim().max(240).describe('仅需外部执行的其他事项，例如礼包，默认空字符串'),
})
export type Plan = z.infer<typeof planSchema>
export type Proposal = { plan: Plan; config: Policy; preview: Evaluation; simulation?: SimulationIntent }
export type Reply = { question: string } | Proposal

export function preview(plan: Plan, store?: Store): Proposal {
  const { input, output, algorithm, channels: paths, features } = plan
  check(
    new Set(paths).size === paths.length && new Set(features).size === features.length,
    'AGENT_DUPLICATE',
  )
  check((algorithm === 'contextual') === !!features.length, 'AGENT_FEATURES')
  const id = uid('agent_')
  const actions = paths.map((id) => ({ id, name: channels[id], condition: id + '_allowed' }))
  const config = schema.parse({
    ...template,
    ...routing(input, output, paths),
    id,
    name: plan.name,
    brief: { audience: plan.audience, constraints: plan.constraints },
    rules: plan.rules,
    point: 'channel_choice',
    property: 'ai_' + id + '_route',
    population: id + '_R01',
    algorithm,
    event: plan.event,
    hours: plan.hours,
    actions: [...actions, { id: 'no_action', name: '不触达', condition: '' }],
    features: [
      ...features.map((name) => ({
        name,
        ...scoring[name],
        required: true,
        ...(name === 'segment'
          ? {
              values: [
                ...new Set([
                  ...scoring.segment.values,
                  ...(plan.rules?.audience ?? [])
                    .filter((c) => c.field === 'segment')
                    .map((c) => String(c.value)),
                ]),
              ],
            }
          : {}),
      })),
      ...actions.map((a) => ({
        name: a.condition,
        type: 'bool',
        values: [],
        max: 1,
        required: false,
        eligibilityOnly: true,
      })),
    ],
  })
  return {
    plan,
    config,
    preview: choose(
      config,
      example(config),
      { id: 'M000', params: {} },
      42,
      store ? usageReader(store, config).read('P007') : undefined,
    ),
  }
}
