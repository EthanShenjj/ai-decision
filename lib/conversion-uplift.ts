import { featureCoverage } from './adaptive-cold-start'
import { reward, type Decision, type Encoding, type Evaluation, type Model, type Policy } from './domain'
import { fitModel, transform } from './engine'
import { digest } from './store'

type Counts = { samples: number; converted: number }
type Head = Counts & { w: number[] }
type Stratum = Counts & { encoding: Encoding; heads: Record<string, Head> }
export type ConversionUpliftModel = {
  samples: number
  byAction: Record<string, Counts>
  strata: Record<string, Stratum>
}
export type ConversionUpliftDecision = {
  mode: 'probe' | 'fallback' | 'uplift' | 'suppress'
  reason: 'missing' | 'samples' | 'no_conversion' | 'ready' | 'threshold'
  action: string
  baseline: string
  recommended: string
  candidates: string[]
  probability: number
  probeRate: number
  control: number | null
  scores: { action: string; probability: number | null; lift: number | null; samples: number }[]
}

const none = 'no_action'

// Two draws independent of outer enrollment, policy scores and callback order.
// The assigned probability includes both ways of selecting the same action.
export function assignUplift(
  binding: string,
  player: string,
  candidates: string[],
  rate: number,
  recommended: string,
) {
  const draw = (key: string) => parseInt(digest([key, binding, player]).slice(0, 12), 16) / 2 ** 48
  const probe = draw('conversion-probe') < rate
  const action = probe
    ? candidates[Math.floor(draw('conversion-action') * candidates.length)]
    : recommended
  return {
    probe,
    action,
    probability: rate / candidates.length + (action === recommended ? 1 - rate : 0),
  }
}

export function validConversionProbe(d: Decision) {
  const e = d.eval
  const u = e.conversionUplift
  if (!u || e.arm !== 'ai' || u.mode !== 'probe' || !(u.probeRate > 0 && u.probeRate <= 1)) return false
  const ids = u.candidates
  if (
    ids.length < 2 ||
    !ids.includes(none) ||
    !ids.includes(u.recommended) ||
    new Set(ids).size !== ids.length ||
    ids.length !== e.scores.length ||
    ids.some((id, i) => id !== e.scores[i].id || e.excluded[id])
  )
    return false
  if (e.action === none ? d.hermes || d.delivery : !d.requiresExecution) return false
  const pick = assignUplift(d.binding, d.player, ids, u.probeRate, u.recommended)
  return (
    pick.probe && pick.action === e.action && u.action === e.action && u.probability === pick.probability
  )
}

const logit = (w: number[], x: number[]) => w.reduce((sum, a, i) => sum + a * x[i], 0)
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z))

// Regularizing the intercept toward 50% can create a spurious advantage for
// the smaller arm when login is rare. Preserve the fitted slopes, but center
// each head's mean prediction on its own randomized arm's observed rate.
function calibrate(head: Head, logits: number[]) {
  if (!head.converted || head.converted === head.samples) return
  let lo = -50,
    hi = 50
  for (let i = 0; i < 40; i++) {
    const shift = (lo + hi) / 2
    const expected = logits.reduce((sum, v) => sum + sigmoid(v + shift), 0)
    if (expected < head.converted) lo = shift
    else hi = shift
  }
  head.w[0] += (lo + hi) / 2
}
function predict(head: Head, x: number[]) {
  if (!head.converted || head.converted === head.samples) return head.converted / head.samples
  return sigmoid(logit(head.w, x))
}

// Multi-treatment T-learner. Within one exact eligible action set every
// probe has probability 1/K for each arm, including silence. Never pool the
// natural conversion of a differently eligible population into this control.
export function fitConversionUplift(p: Policy, rows: Decision[]) {
  const groups = new Map<string, Decision[]>()
  const byAction: Record<string, Counts> = {}
  for (const d of rows) {
    const key = JSON.stringify(d.eval.conversionUplift!.candidates)
    const group = groups.get(key) ?? []
    group.push(d)
    groups.set(key, group)
    const c = (byAction[d.eval.action] ??= { samples: 0, converted: 0 })
    c.samples++
    c.converted += Number(reward(d)! > 0)
  }
  const strata: Record<string, Stratum> = {}
  for (const [key, group] of groups) {
    const observations = group.map((d) => ({
      action: d.eval.action,
      features: d.eval.features,
      value: Number(reward(d)! > 0),
      fold: digest(d.player)[0] < '8',
    }))
    const { encoding, params } = fitModel(p, observations)
    const heads: Record<string, Head> = {}
    let converted = 0
    for (const [id, { s, f, w }] of Object.entries(params)) {
      const head = { converted: s, samples: s + f, w }
      const logits = observations
        .filter((o) => o.action === id)
        .map((o) => logit(w, transform(p, o.features, encoding).x))
      calibrate(head, logits)
      heads[id] = head
      converted += s
    }
    strata[key] = { encoding, heads, converted, samples: group.length }
  }
  // No global response model should be available as an implicit fallback.
  return {
    params: {},
    encoding: { version: 1 as const, scales: {} },
    conversionUplift: { samples: rows.length, byAction, strata },
  }
}

// The confirmation gate and the live scorer must use exactly the same
// support rule. A fitted but unusable layer is still a cold start.
export function layerSupport(p: Policy, candidates: string[], layer?: Stratum) {
  if (
    !layer ||
    layer.samples < p.experiment!.coldStart!.minSamples ||
    candidates.some((id) => (layer.heads[id]?.samples ?? 0) < p.experiment!.uplift!.minPerAction)
  )
    return 'samples'
  return layer.converted < 5 || layer.samples - layer.converted < 5 ? 'no_conversion' : 'ready'
}

export function selectConversionUplift(
  binding: string,
  player: string,
  p: Policy,
  model: Pick<Model, 'id' | 'conversionUplift'>,
  baseline: string,
  candidates: string[],
  context: Pick<Evaluation, 'features' | 'excluded' | 'usage'>,
): Evaluation {
  const guard = p.experiment!.coldStart!
  const { minLiftPercent } = p.experiment!.uplift!
  const stratum = model.conversionUplift?.strata[JSON.stringify(candidates)]
  const { samples, converted } = stratum ?? { samples: 0, converted: 0 }
  const coverage = featureCoverage(p, context.features)
  const x = transform(p, context.features, stratum?.encoding).x
  // Require support in every arm. An unseen route is not evidence that
  // every route is harmful. A single rare event cannot release the model.
  const reason = !coverage ? 'missing' : layerSupport(p, candidates, stratum)
  const ready = reason === 'ready'
  const control = ready ? predict(stratum!.heads[none], x) : null
  const scores = candidates.map((action) => {
    const head = stratum?.heads[action]
    const probability = ready ? predict(head!, x) : null
    const lift = probability === null || control === null ? null : probability - control
    return { action, probability, lift, samples: head?.samples ?? 0 }
  })
  const best = scores
    .filter(
      (s) =>
        s.action !== none && s.lift !== null && s.lift > 1e-9 && s.lift + 1e-9 >= minLiftPercent / 100,
    )
    .sort((a, b) => b.lift! - a.lift!)[0]
  const recommended = ready ? (best?.action ?? none) : baseline
  const probeRate = coverage ? guard.explorePercent / 100 : 0
  const { probe, action, probability } = assignUplift(
    binding,
    player,
    candidates,
    probeRate,
    recommended,
  )
  return {
    ...context,
    arm: 'ai',
    action,
    x,
    model: model.id,
    scores: scores.map((s) => ({ id: s.action, mean: s.probability, draw: s.lift ?? 0 })),
    coldStart: {
      samples,
      converted,
      baseline,
      proposed: recommended,
      reason,
      mode: probe ? 'explore' : ready ? 'released' : 'baseline',
    },
    conversionUplift: {
      mode: probe ? 'probe' : !ready ? 'fallback' : best ? 'uplift' : 'suppress',
      reason: ready && !best ? 'threshold' : reason,
      action,
      baseline,
      recommended,
      candidates,
      probability,
      probeRate,
      control,
      scores,
    },
  }
}
