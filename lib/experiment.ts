import { check } from './domain'
import { learningCapacity } from './intelligent-plan'
import type { Evaluation, Experiment, ExperimentArm, Model, Policy, Row } from './domain'
import { adaptivePlan, featureCoverage } from './adaptive-cold-start'
import { candidates, choose, eligible } from './engine'
import { selectLearning } from './value-routing'
import { selectConversionUplift } from './conversion-uplift'
import { digest } from './store'

// Use the immutable binding UUID as a fresh salt. Model exploration, request order,
// retries and batch tokens must never participate in the experimental draw.
function draw(salt: string, binding: string, player: string) {
  return parseInt(digest([salt, binding, player]).slice(0, 12), 16) / 2 ** 48
}

export function enrollmentKey(p: Policy, binding: string) {
  return p.experiment?.confirmation ? digest(['V350', p.source, p.run]) : binding
}
// Pearson goodness of fit for three fixed arms (df = 2). Diagnostic only.
export function allocationCheck(config: Experiment, arms: { arm: ExperimentArm; assigned: number }[]) {
  const total = arms.reduce((n, g) => n + g.assigned, 0)
  const expected = arms.map((g) => (total * config[g.arm]) / 100)
  const allocationP = expected.some((n) => n < 5)
    ? null
    : Math.exp(-0.5 * arms.reduce((x, g, i) => x + (g.assigned - expected[i]) ** 2 / expected[i], 0))
  return { allocationP, allocationWarning: allocationP != null && allocationP < 0.001 }
}
export function experimentArm(
  config: Experiment,
  binding: string,
  player: string,
  stratum = '',
): ExperimentArm {
  const bucket =
    draw('experiment', config.confirmation ? digest([binding, stratum]) : binding, player) * 100
  return bucket < config.ai ? 'ai' : bucket < config.ai + config.manual ? 'manual' : 'holdout'
}

function protect(
  binding: string,
  player: string,
  p: Policy,
  model: Pick<Model, 'id' | 'coldStart' | 'params'>,
  baseline: string,
  actions: Policy['actions'],
  proposal: Evaluation,
): Evaluation {
  const guard = p.experiment?.coldStart
  if (!guard || p.revenue) return proposal
  // An old snapshot or a pre-warmed model is not evidence of local conversions.
  const { samples, converted } = model.coldStart ?? { samples: 0, converted: 0 }
  const coverage = featureCoverage(p, proposal.features)
  const reason = !coverage
    ? 'missing'
    : samples < guard.minSamples
      ? 'samples'
      : !converted
        ? 'no_conversion'
        : 'ready'
  const alternatives = actions.filter((a) => a.id !== baseline)
  const adaptive = guard.adaptive
    ? adaptivePlan(
        p,
        guard,
        model,
        proposal,
        baseline,
        coverage,
        reason === 'ready',
        !!alternatives.length,
      )
    : undefined
  const audit = {
    samples,
    converted,
    baseline,
    proposed: proposal.action,
    ...(adaptive && { adaptive }),
  }
  if (
    reason === 'ready' &&
    (!adaptive ||
      (adaptive.candidate && draw('cold-release', binding, player) * 100 < adaptive.releasePercent))
  )
    return {
      ...proposal,
      action: adaptive?.candidate ?? proposal.action,
      coldStart: { ...audit, reason, mode: 'released' },
    }

  // Separate from the outer arm and the model's draw. Randomize over remaining
  // eligible actions in policy order, never over the sampled score ranking.
  const explore =
    alternatives.length > 0 &&
    draw('cold-explore', binding, player) * 100 < (adaptive?.explorePercent ?? guard.explorePercent)
  const action = explore
    ? alternatives[Math.floor(draw('cold-action', binding, player) * alternatives.length)].id
    : baseline
  return {
    ...proposal,
    action,
    coldStart: { ...audit, reason, mode: explore ? 'explore' : 'baseline' },
  }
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
  const cfg = p.experiment.optimization?.intelligence?.program
  const original = cfg?.adaptive ? usage?.manual41 : undefined
  const baseline =
    original?.action ??
    p.experiment.priority.find((id) => actions.some((a) => id === a.id)) ??
    'no_action'
  check(
    actions.some((a) => a.id === baseline),
    'MANUAL_INELIGIBLE',
  )
  // Reduce support before randomization, identically in every arm. Retain
  // the actual BAU and silence, plus one declared alternative on thin traffic.
  if (cfg?.adaptive && learningCapacity(p).limited && actions.length > 3) {
    const alternatives = cfg.bank
      .filter((v) => v.action !== baseline && actions.some((a) => a.id === v.action))
      .sort((a, b) => b.manualCount - a.manualCount)
    const allowed = new Set([baseline, 'no_action', alternatives[0]?.action])
    for (let i = actions.length - 1; i >= 0; i--)
      if (!allowed.has(actions[i].id)) {
        excluded[actions[i].id] = '低流量精简候选'
        actions.splice(i, 1)
      }
  }
  const stratum = JSON.stringify(actions.map((a) => a.id))
  const arm = experimentArm(p.experiment, enrollmentKey(p, binding), player, stratum)
  if (arm === 'ai' && p.experiment.adaptiveLearning)
    return selectLearning(
      binding,
      player,
      p,
      model,
      baseline,
      actions.map((a) => a.id),
      { features, excluded, usage, x },
    )
  if (arm === 'ai' && p.experiment.uplift)
    return selectConversionUplift(
      binding,
      player,
      p,
      model,
      baseline,
      actions.map((a) => a.id),
      {
        features,
        excluded,
        usage,
      },
    )
  if (arm === 'ai')
    return { ...protect(binding, player, p, model, baseline, actions, choose(...args)), arm }
  const manual = arm === 'manual'
  return {
    arm,
    x,
    features,
    excluded,
    usage,
    scores: [],
    action: manual ? baseline : 'no_action',
    model: manual ? '人工策略' : '独立不触达',
  }
}

// Once pre-assigned, a lost permission must suppress the contact, not remove
// that member only from a treatment denominator or send a substitute action.
export function suppressRevoked(p: Policy, e: Evaluation, signals: Row): Evaluation {
  if (!e.arm) return e
  // For the AI's nested uplift experiment, check the original candidate set,
  // including for voluntary no_action, before keeping any training evidence.
  const ids = e.uplift?.candidates ?? e.conversionUplift?.candidates ?? [e.action]
  const revoked = p.actions.filter((a) => ids.includes(a.id) && !eligible(a.condition, signals))
  if (!revoked.length) return e
  return {
    arm: e.arm,
    ...(e.coldStart && { coldStart: e.coldStart }),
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
