import { cold44 } from './learning44'
import { shrink43, blend43 } from './learning43'
import { responsePrior42 } from './timing42'
import { adaptiveDraw } from './adaptive41'
import { transform } from './engine'
import { thompsonDistribution, jointDistribution } from './contextual-sampling'
import { learningCapacity } from './intelligent-plan'
import { probeDistribution, supplyPlan } from './exploration'
import { featureCoverage } from './adaptive-cold-start'
import { assignUplift } from './conversion-uplift'
import type { Decision, Evaluation, Model, Policy } from './domain'
import { scoreValue, type ValueLayer } from './value-model'
import { digest, type Store } from './store'

export type LearningAudit = {
  stage: 'protected' | 'sampling' | 'shadow' | 'confirmed'
  objective: 'incremental_net_value' | 'conversion'
  distribution?: Record<string, number>
  borrowed?: boolean
  early?: boolean
  tier?: number
  clickHint?: boolean
  historyHint?: boolean
  priorRejected43?: number
  benchmark44?: boolean
  factors?: { channel: string; content: string; incentive: string }
  sampler?: 'joint' | 'manual_prior' | 'uniform' | 'bayesian' | 'contextual'
  reason:
    | 'seed'
    | 'transfer'
    | 'low_supply'
    | 'no_profile'
    | 'no_price'
    | 'collect'
    | 'evaluate'
    | 'validated'
    | 'frozen'
    | 'unsupported'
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
export function learningSchedule(
  p: Policy,
  layer?: ValueLayer,
  profile = true,
  actions = layer?.candidates.length ?? p.actions.length,
  borrowed = false,
) {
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
  let shadowMax = max
  if (e.optimization?.intelligence) {
    const capacity = learningCapacity(p, undefined, undefined, borrowed)
    if (!capacity.percent) return state('protected', 'low_supply')
    shadowMax = capacity.percent / 100
    if (!layer?.ready)
      return state(
        'sampling',
        capacity.limited ? (borrowed ? 'transfer' : 'seed') : 'collect',
        capacity.percent / 100,
      )
  }
  if (!layer?.ready && supplyPlan(e, actions)?.scarce)
    return borrowed
      ? state('sampling', 'transfer', Math.min(max, 0.1))
      : state('protected', 'low_supply')
  if (!layer?.ready) return state('sampling', 'collect', max)
  return layer.passed
    ? state('shadow', 'validated', Math.min(shadowMax, 0.05))
    : state('shadow', 'evaluate', Math.min(shadowMax, 0.15))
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
  const pool = model.valueModel?.pool?.[JSON.stringify(candidates)]
  const borrowed = !!pool && candidates.every((id) => pool[id]?.prior > 0)
  const schedule = learningSchedule(
    p,
    layer,
    featureCoverage(p, context.features) > 0,
    candidates.length,
    borrowed,
  )
  const smart = p.experiment!.optimization?.intelligence?.program?.adaptive
  const small = model.valueModel?.probes41?.[JSON.stringify(candidates)]
  const clicks = model.valueModel?.clicks41?.[JSON.stringify(candidates)]
  const prior = smart && !small?.level && !clicks ? context.usage?.response42 : undefined
  const journey = p.experiment!.optimization?.intelligence?.program?.autopilot?.journey
  const prior43 =
    journey && prior
      ? shrink43(candidates, prior.actions, prior.decay, journey.priorSamples, model.valueModel?.local43)
      : undefined
  const history =
    prior &&
    (journey
      ? prior43?.used
        ? prior43.values
        : undefined
      : responsePrior42(candidates, prior.actions, prior.decay))
  if (smart && candidates.length > 1 && schedule.stage === 'sampling' && small?.level) {
    // Cap uncertainty-driven exploration by the authorized probability.
    const means = candidates.map((id) => small.cells[id].global).sort((a, b) => b.mean - a.mean)
    const gap = means[0].mean - means[1].mean
    const se = Math.hypot(means[0].se, means[1].se)
    schedule.probeRate *= 0.65 + 0.35 * (gap > 0 ? Math.min(1, se / gap) : 1)
  }
  const { probeRate, releaseRate, stage } = schedule
  const candidate =
    layer && (stage === 'shadow' || stage === 'confirmed')
      ? scoreValue(p, layer, context.features, baseline)
      : undefined
  // Shadow scoring never participates in a user's recommended action. A
  // confirmed version uses its own frozen probe rate and no in-place updates.
  const recommended = releaseRate && candidate ? candidate.recommended : baseline
  const intelligent = p.experiment!.optimization?.intelligence
  const jointModel = model.valueModel?.joint?.[JSON.stringify(candidates)]
  const posterior = model.valueModel?.bandits?.[JSON.stringify(candidates)]
  const early = model.valueModel?.early?.heads[JSON.stringify(candidates)]
  const baseDistribution =
    p.experiment!.optimization && probeRate > 0 && stage !== 'confirmed'
      ? intelligent?.program
        ? jointDistribution(p, candidates, context.x, jointModel, early)
        : intelligent
          ? thompsonDistribution(candidates, context.x, posterior, early)
          : probeDistribution(
              candidates,
              layer,
              candidate,
              !candidate && pool && (borrowed || candidates.every((id) => pool[id]?.local >= 5))
                ? pool
                : undefined,
            )
      : undefined
  const strategy =
    smart && baseDistribution
      ? adaptiveDraw(candidates, context.features, baseDistribution, baseline, small, clicks ?? history)
      : baseDistribution
  const blended =
    journey && strategy
      ? blend43(
          candidates,
          strategy,
          thompsonDistribution(candidates, context.x, posterior, early),
          layer?.ess ?? 0,
        )
      : strategy
  const seq = journey?.sequence
  const smartDraw =
    seq && blended ? cold44(candidates, blended, pool, layer?.ess ?? 0, clicks, history) : blended
  const uniform = seq && smartDraw ? seq.benchmarkPct / 100 : 0
  const benchmark =
    uniform > 0 && parseInt(digest(['uniform44', binding, player]).slice(0, 12), 16) / 2 ** 48 < uniform
  const distribution = uniform
    ? Object.fromEntries(
        candidates.map((id) => [id, (1 - uniform) * smartDraw![id] + uniform / candidates.length]),
      )
    : smartDraw
  const draw = assignUplift(binding, player, candidates, probeRate, recommended)
  const probe = draw.probe
  let action = draw.action
  if (probe && distribution) {
    let remaining = parseInt(digest(['adaptive-action', binding, player]).slice(0, 12), 16) / 2 ** 48
    action =
      candidates.find((id) => (remaining -= benchmark ? 1 / candidates.length : smartDraw![id]) < 0) ??
      candidates.at(-1)!
  }
  const joint = (a: string) =>
    distribution ? probeRate * distribution[a] : probeRate / candidates.length
  const inclusion = joint(action)
  const probabilities = Object.fromEntries(
    candidates.map((a) => [a, joint(a) + (1 - probeRate) * Number(a === recommended)]),
  )
  const probability = probabilities[action]
  const variant = intelligent?.program?.bank.find((v) => v.action === action)
  const reason = schedule.reason === 'no_profile' ? 'missing' : candidate ? 'ready' : 'samples'
  return {
    ...context,
    arm: 'ai',
    model: model.id,
    action,
    adaptiveLearning: {
      ...schedule,
      ...(probe && uniform > 0 && { benchmark44: benchmark }),
      ...(smart && {
        tier: candidate?.tier ?? small?.level ?? 0,
        clickHint: !!(distribution && clicks),
        ...(distribution && history && { historyHint: true }),
        ...(distribution && prior43 && { priorRejected43: prior43.rejected }),
      }),
      ...(variant && {
        factors: { channel: variant.channel, content: variant.content, incentive: variant.incentive },
      }),
      ...(distribution && { distribution }),
      ...(distribution && early && { early: true }),
      ...(distribution &&
        intelligent && {
          sampler: jointModel
            ? ('joint' as const)
            : intelligent.program?.bank.some((v) => v.manualCount > 0 && candidates.includes(v.action))
              ? ('manual_prior' as const)
              : posterior
                ? posterior.columns.length
                  ? ('contextual' as const)
                  : ('bayesian' as const)
                : ('uniform' as const),
        }),
      ...(borrowed && distribution && !candidate && { borrowed: true }),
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
    if (p.experiment?.optimization?.intelligence) {
      try {
        if (digest(transform(p, e.features, model.encoding).x) !== digest(e.x)) return false
      } catch {
        return false
      }
    }
    const expected = selectLearning(binding, d.player, p, model, a.baseline, ids, e)
    return (
      expected.action === e.action &&
      digest(expected.adaptiveLearning) === digest(e.adaptiveLearning) &&
      digest(expected.conversionUplift) === digest(u)
    )
  }
}
