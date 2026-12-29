import type { Evaluation, Experiment, ExperimentArm, Policy, Row } from './domain'
import { candidates, choose, eligible } from './engine'
import { digest } from './store'

// Use the immutable binding UUID as a fresh salt. Model exploration, request order,
// retries and batch tokens must never participate in the experimental draw.
export function experimentArm(config: Experiment, binding: string, player: string): ExperimentArm {
  const bucket = (parseInt(digest(['experiment', binding, player]).slice(0, 12), 16) / 2 ** 48) * 100
  return bucket < config.ai ? 'ai' : bucket < config.ai + config.manual ? 'manual' : 'holdout'
}

export function routeExperiment(
  binding: string,
  player: string,
  ...args: Parameters<typeof choose>
): Evaluation {
  const [p, row, model, , usage] = args
  if (!p.experiment) return choose(...args)
  const { x, features, excluded, actions } = candidates(p, row, usage, model.encoding)
  const contact = actions.some((a) => a.id !== 'no_action')
  if (!contact)
    return {
      x,
      features,
      excluded,
      usage,
      scores: [],
      action: 'no_action',
      blocked: true,
      model: '未入组',
    }
  const arm = experimentArm(p.experiment, binding, player)
  if (arm === 'ai') return { ...choose(...args), arm }
  const manual = arm === 'manual'
  const action = manual
    ? p.experiment.priority.find((id) => actions.some((a) => id === a.id))
    : undefined
  return {
    arm,
    x,
    features,
    excluded,
    usage,
    scores: [],
    action: action ?? 'no_action',
    model: manual ? '人工策略' : '独立不触达',
  }
}

// Once pre-assigned, a lost permission must suppress the contact, not remove
// that member only from a treatment denominator or send a substitute action.
export function suppressRevoked(p: Policy, e: Evaluation, signals: Row): Evaluation {
  if (!e.arm) return e
  // For the AI's nested uplift experiment, check the original candidate set,
  // including for voluntary no_action, before keeping any training evidence.
  const ids = e.uplift?.candidates ?? [e.action]
  const revoked = p.actions.filter((a) => ids.includes(a.id) && !eligible(a.condition, signals))
  if (!revoked.length) return e
  return {
    arm: e.arm,
    model: e.model,
    x: e.x,
    features: e.features,
    usage: e.usage,
    blocked: true,
    action: 'no_action',
    scores: [],
    excluded: {
      ...e.excluded,
      ...Object.fromEntries(revoked.map((a) => [a.id, a.condition + ' 激活时未授权'])),
    },
  }
}
