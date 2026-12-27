import {
  example,
  inputFeatures,
  template,
  type Algorithm,
  type Policy,
  type Row,
  type Decision,
} from './domain'

// Keep algorithm as the only persisted discriminator so existing bindings stay immutable.
export const modeNames: Record<Algorithm, string> = {
  thompson: '智能流量分配',
  contextual: '个性化路径选择',
  random: '均匀随机基准',
  llm: 'LLM 大模型',
}
export const learningModes = ['thompson', 'contextual'] as const
export type LearningMode = (typeof learningModes)[number]
export function isLearningMode(a: Algorithm): a is LearningMode {
  return a === 'thompson' || a === 'contextual'
}
export const explanations = {
  thompson: '按各路径的整体转化表现分配后续流量。只检查路径资格，不使用个人画像打分。',
  contextual: '结合用户特征和各路径的转化记录，为每位用户选择一条合格路径。',
}
export function journeyPolicy(algorithm: LearningMode): Policy {
  const id = algorithm === 'thompson' ? 'journey_global' : 'journey_personal'
  const actions = [
    { id: 'webhook', name: 'Webhook', condition: 'webhook_allowed' },
    { id: 'email', name: 'Email', condition: 'email_allowed' },
    { id: 'in_app', name: 'In-App', condition: 'in_app_allowed' },
    { id: 'no_action', name: '不触达', condition: '' },
  ]
  return {
    ...template,
    id,
    algorithm,
    point: 'channel_choice',
    hours: 24,
    name: algorithm === 'thompson' ? '多渠道召回 · 全局' : '多渠道召回 · 个性化',
    property: 'ai_' + id + '_route',
    population: id + '_R01',
    source: id,
    actions,
    features: [
      { name: 'segment', type: 'enum', values: ['A', 'B'], max: 1, required: true },
      ...actions
        .filter((a) => a.condition)
        .map((a) => ({
          name: a.condition,
          type: 'bool' as const,
          values: [],
          max: 1,
          required: false,
          eligibilityOnly: true,
        })),
    ],
  }
}
export function examplePayload(p: Policy) {
  const sample = example(p)
  const make = (id: string, extra: Row = {}, run = p.run) => ({
    params: { run_id: run },
    custom_params: { ...sample, ...extra, [p.identity]: id },
  })
  if (p.mode === 'batch' || !isLearningMode(p.algorithm)) return [make('P007'), make('P008')]
  const group = inputFeatures(p).find((f) => f.type === 'enum' && f.values.length > 1)
  const disabled = Object.fromEntries(
    p.actions.filter((a) => a.condition).map((a) => [a.condition, false]),
  )
  return [
    make('P007'),
    make('P008', group ? { [group.name]: group.values[1] } : {}),
    make('P009', disabled),
    make('P010', {}, p.run === 'R00' ? 'OLD' : 'R00'),
  ]
}

export function routeValue(p: Policy, path: string) {
  return p.run + '|' + path
}
export type SplitResult = { outcome: 'failure' | 'unmatched' | 'skip' | 'route'; label: string }
// Mirror Hermes result-check, then priority matching against the entire property.
export function split(p: Policy, failed: boolean, visible?: string): SplitResult {
  if (failed) return { outcome: 'failure', label: '失败出口 · 结束' }
  const path = p.actions.find((a) => routeValue(p, a.id) === visible)
  if (!path) return { outcome: 'unmatched', label: '默认出口 · 结束' }
  if (path.id === 'no_action') return { outcome: 'skip', label: '主动不触达' }
  return { outcome: 'route', label: path.name }
}
export function simulatedBranch(
  p: Policy,
  d: Decision | undefined,
  error: string | undefined,
  visibility: 'current' | 'old' | 'missing',
) {
  const accepted = !error && d?.write === 'accepted'
  const old = (p.run === 'R00' ? 'OLD' : 'R00') + '|' + p.actions[0].id
  const visible = visibility === 'old' ? old : visibility === 'current' && accepted ? d.route : undefined
  const branch = split(p, !accepted, visible)
  if (branch.outcome === 'skip' && d?.eval.blocked) branch.label = '规则拦截 · 不触达'
  return { visible, ...branch }
}

// An unqualified account stays out of both TA groups.
export function audiencePolicy(algorithm: LearningMode): Policy {
  const base = journeyPolicy(algorithm)
  const id = algorithm === 'thompson' ? 'ta_global' : 'ta_personal'
  return {
    ...base,
    id,
    name: 'TA 分群 · ' + modeNames[algorithm],
    mode: 'batch',
    audienceSync: true,
    property: 'ai_' + id + '_route',
    population: id + '_R01',
    source: id,
    actions: base.actions.filter((a) => a.id !== 'in_app'),
    features: base.features.filter((f) => f.name !== 'in_app_allowed'),
  }
}
