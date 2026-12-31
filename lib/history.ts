import { revenueTask } from './profit'
import { validAssignment } from './uplift'
import { validConversionProbe } from './conversion-uplift'
import {
  effectiveActions,
  isEffective,
  reward,
  type Binding,
  type Decision,
  type Evaluation,
  type Policy,
} from './domain'
import { digest } from './store'

// Run-specific population names (e.g. coffeebar_0683_R02) are interchangeable
// only when both explicitly name their own run and have the same prefix.
export function compatible(a: Policy, b: Policy) {
  // Probe assignments and their support belong to a single experiment run.
  if (
    (a.experiment?.uplift || b.experiment?.uplift) &&
    (!a.experiment?.uplift || !b.experiment?.uplift || a.run !== b.run)
  )
    return false
  if (a.population !== b.population) {
    const prefix = (p: Policy) =>
      p.population.endsWith('_' + p.run) ? p.population.slice(0, -p.run.length) : undefined
    if (!prefix(a) || prefix(a) !== prefix(b)) return false
  }
  const task = (p: Policy) =>
    digest([
      p.id,
      p.point,
      p.source,
      p.identityType,
      p.identity,
      p.property,
      p.mode,
      !!p.audienceSync,
      p.algorithm,
      p.event,
      !!p.experiment?.verification,
      p.multiTouch,
      revenueTask(p),
      p.features,
      effectiveActions(p),
      p.rules,
    ])
  return task(a) === task(b)
}

// An outer control is an experiment observation, never a bandit observation.
// AI's own randomized no_action remains eligible, as do pre-experiment rows.
export function learningArm(e: Evaluation) {
  return e.arm === undefined || e.arm === 'ai'
}

// Older records may have no blocked marker. Only count no_action if another
// action actually competed in this decision, using the original eligibility.
export function skipTraining(d: Decision) {
  return (
    !learningArm(d.eval) ||
    d.executionInvalid ||
    d.awaitingSilenceCheck ||
    (d.requiresExecution && (!d.hermes || (d.delivery !== 'sent' && d.delivery !== 'delivered'))) ||
    d.eval.blocked ||
    (d.eval.conversionUplift && !validConversionProbe(d)) ||
    (d.eval.uplift && !validAssignment(d.eval.uplift, d.eval.action)) ||
    (d.eval.action === 'no_action' && !d.eval.scores.some((s) => s.id !== 'no_action')) ||
    d.delivery === 'blocked' ||
    d.delivery === 'failed'
  )
}

export function trainable(d: Decision) {
  return (
    isEffective(d) &&
    !skipTraining(d) &&
    !d.conflict &&
    !d.ambiguous &&
    !d.gaps.length &&
    reward(d) != null
  )
}

export function compatibleHistory(p: Policy, older: Binding[]) {
  let first = older.length
  let next = p
  while (first && compatible(older[first - 1].config, next)) {
    next = older[--first].config
  }
  return older.slice(first)
}
