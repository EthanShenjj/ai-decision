import { featureCoverage } from './adaptive-cold-start'
import { assignUplift } from './conversion-uplift'
import type { Decision, Evaluation, Model, Policy } from './domain'
import { scoreValue, type ValueLayer } from './value-model'
import { digest, type Store } from './store'

export type LearningAudit = {
  stage: 'protected' | 'sampling' | 'shadow' | 'confirmed'
  objective: 'incremental_net_value' | 'conversion'
  reason: 'no_profile' | 'no_price' | 'collect' | 'evaluate' | 'validated' | 'frozen' | 'unsupported'
  probeRate: number
  releaseRate: number
  probe: boolean
  probabilities: Record<string, number>
  probability: number
  // Joint inclusion probability of entering the probe AND drawing this action.
  inclusion: number
  baseline: string
  candidate?: ReturnType<typeof scoreValue>
}

export function hasPrices(p: Policy) {
  const prices = p.experiment!.economics
  return prices?.sendCostCents != null && prices.aiCostCents != null
}
export function learningSchedule(p: Policy, layer?: ValueLayer, profile = true) {
  const e = p.experiment!
  const max = e.coldStart!.explorePercent / 100
  const pilot = e.confirmation!.mode === 'pilot'
  const state = (
    stage: LearningAudit['stage'],
    reason: LearningAudit['reason'],
    probeRate = 0,
    releaseRate = 0,
  ) => ({ stage, reason, probeRate, releaseRate })
  if (!profile) return state('protected', 'no_profile')
  if (e.adaptiveLearning!.objective === 'incremental_net_value' && !hasPrices(p))
    return state('protected', 'no_price')
  if (!pilot)
    return layer?.passed && layer.ready
      ? state('confirmed', 'frozen', max, 1)
      : state('protected', 'unsupported')
  if (!layer?.ready) return state('sampling', 'collect', max)
  return layer.passed
    ? state('shadow', 'validated', Math.min(max, 0.05))
    : state('shadow', 'evaluate', Math.min(max, 0.15))
}

export function selectLearning(
  binding: string,
  player: string,
  p: Policy,
  model: Pick<Model, 'id' | 'valueModel'>,
  baseline: string,
  candidates: string[],
  context: Pick<Evaluation, 'x' | 'features' | 'excluded' | 'usage'>,
): Evaluation {
  const layer = model.valueModel?.strata[JSON.stringify(candidates)]
  const objective = p.experiment!.adaptiveLearning!.objective
  const schedule = learningSchedule(p, layer, featureCoverage(p, context.features) > 0)
  const { probeRate, releaseRate, stage } = schedule
  const candidate =
    layer && (stage === 'shadow' || stage === 'confirmed')
      ? scoreValue(p, layer, context.features, baseline)
      : undefined
  // Shadow scoring never participates in a user's recommended action. A
  // confirmed version uses its own frozen probe rate and no in-place updates.
  const recommended = releaseRate && candidate ? candidate.recommended : baseline
  const { action, probe, probability } = assignUplift(
    binding,
    player,
    candidates,
    probeRate,
    recommended,
  )
  const inclusion = probeRate / candidates.length
  const probabilities = Object.fromEntries(
    candidates.map((a) => [a, inclusion + (1 - probeRate) * Number(a === recommended)]),
  )
  const reason = schedule.reason === 'no_profile' ? 'missing' : candidate ? 'ready' : 'samples'
  return {
    ...context,
    arm: 'ai',
    model: model.id,
    action,
    adaptiveLearning: {
      ...schedule,
      objective,
      baseline,
      probe,
      probability,
      inclusion,
      probabilities,
      candidate,
    },
    coldStart: {
      mode: probe ? 'explore' : releaseRate ? 'released' : 'baseline',
      reason,
      samples: layer?.samples ?? 0,
      converted: layer?.converted ?? 0,
      baseline,
      proposed: recommended,
    },
    // Preserve routing/audit consumers, never put monetary scores in rate fields.
    conversionUplift: {
      action,
      candidates,
      baseline,
      recommended,
      probeRate,
      probability,
      reason,
      mode: probe ? 'probe' : !releaseRate ? 'fallback' : action === 'no_action' ? 'suppress' : 'uplift',
      control: null,
      scores: candidates.map((action) => ({ action, lift: null, probability: null, samples: 0 })),
    },
    scores: candidates.map((id) => ({ id, mean: null, draw: 0 })),
  }
}

// Check historical draws against the EXACT model seen at assignment. The
// latest model can have a different support set, stage or exploration rate.
export function learningAuditCheck(s: Store, p: Policy, binding: string) {
  const models = new Map<string, Model>()
  return (d: Decision) => {
    const e = d.eval,
      a = e.assignment,
      u = e.conversionUplift
    if (!a || !e.adaptiveLearning || !u) return false
    let model = models.get(e.model)
    if (!model) {
      model =
        e.model === 'M000'
          ? { id: 'M000', n: 0, manifest: [], at: 0, params: {} }
          : s.get('model', e.model, binding)
      if (!model) return false
      models.set(e.model, model)
    }
    const ids = p.actions.filter((x) => !e.excluded[x.id]).map((x) => x.id)
    if (!ids.includes('no_action') || ids.length < 2 || JSON.stringify(ids) !== a.stratum) return false
    const expected = selectLearning(binding, d.player, p, model, a.baseline, ids, e)
    return (
      expected.action === e.action &&
      digest(expected.adaptiveLearning) === digest(e.adaptiveLearning) &&
      digest(expected.conversionUplift) === digest(u)
    )
  }
}
