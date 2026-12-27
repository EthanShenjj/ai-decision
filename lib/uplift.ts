import { paceSharedBudget } from './constraints'
import { protectValue } from './value-guard-v295'
import { applyHourly } from './hourly-v270'
import {
  check,
  day,
  windowHours,
  type Costs,
  type Evaluation,
  type PayAdjustment,
  type Policy,
  type Row,
  type Score,
  type SegmentGate,
} from './domain'
import { optimizeMix } from './pay-guard'
import { coverage, gateEvidence, explorationMix } from './segment-gate'
import { auditMix, learningFactor, monitorWindow } from './continual'
import { rapidWindows, recentFactor } from './rapid'
import { actionHealth, advantage, expensive, guardScores, reviewShares } from './action-guard'
import {
  archiveForFit,
  compareVersions,
  evaluateArchive,
  type Archive,
  type Lineage,
} from './strategy-memory'
import { resilientHealth, contestBudget, reviewBudget } from './resilience'
import { swiftHealth } from './swift'
import type { Observation } from './engine'
import { costFor, emptyCosts, pricing } from './profit'
import { fitIndividual, personalize, type IndividualFit, type Point } from './individual-uplift'
import { valueExploration, valueScore, valueTrainer, type ValueFit } from './value-policy'
import { touchKey, type JointContext } from './joint-context'

// A cell represents one pre-treatment stratum and one action. Its control
// contains only no-contact assignments where this very action was available.
type Totals = {
  mass: number
  squares: number
  gross: number
  paid: number
  costs: Costs
  // Net moments weighted by *squared* inverse propensities. Pre-adaptive
  // snapshots lack these fields until refitted on the original assignments.
  moments?: { mean: number; m2: number }
}
type Pair = {
  value?: ValueFit
  archive?: Archive
  treated: Totals
  control: Totals
  individual?: IndividualFit
  response?: IndividualFit
  originalGate?: SegmentGate
  gate?: SegmentGate
}
export type UpliftModel = Record<string, Record<string, Pair>>
type Assignment = NonNullable<Evaluation['uplift']>
const none = 'no_action'
const costKeys = Object.keys(emptyCosts()) as (keyof Costs)[]
const empty = (): Totals => ({
  mass: 0,
  squares: 0,
  gross: 0,
  paid: 0,
  costs: emptyCosts(),
  moments: { mean: 0, m2: 0 },
})

export const organicThreshold = 0.3
const marginFactor = 1.645

// Missing is a distinct level. Inputs have already been normalized by transform.
function stratum(p: Policy, features: Row) {
  return JSON.stringify(
    p.features.filter((f) => !f.eligibilityOnly && f.type !== 'number').map((f) => features[f.name]),
  )
}

// A split for the payment floor alone need not include no contact or
// every eligible action. Its marginal probability is real but not enough
// to support causal fitting.
function settlementOnly(a: Assignment) {
  return a.actualExploreRate === 0 || a.probability === 1
}

export function validAssignment(a: Assignment, action: string) {
  return (
    !settlementOnly(a) &&
    a.action === action &&
    a.probability > 0 &&
    a.probability < 1 &&
    a.candidates.length > 1 &&
    new Set(a.candidates).size === a.candidates.length &&
    a.candidates.includes(none) &&
    a.candidates.includes(action)
  )
}

// With a small exploration quota, raw IPW can let a handful of control
// draws erase the effective support of an entire randomized warm-up.
// Use the same pre-draw overlap target for treatment and control, including
// validation folds. Never clip only the arm selected by the payment mix.
function overlap(p: Policy, a: Assignment) {
  return p.revenue!.payGuard || p.revenue!.uplift!.recover ? coverage(a) : 1
}

// Self-normalized inverse propensity weights (Hájek). Include every arm of
// the randomized policy, not just observations marked as the exploration draw.
// The recorded marginal probability includes the greedy component, and may
// differ by user, candidate set, model snapshot or publication.
function fitArms(
  p: Policy,
  rows: Observation[],
  normalize: (row: Row) => Row,
  screen = 2.58,
  factors?: Map<Observation, number>,
  forecast = false,
) {
  const model: UpliftModel = {}
  const trainer = p.revenue!.uplift!.v250 ? valueTrainer(p) : undefined
  const matched = new Set(
    p.revenue!.uplift!.v250?.integrated
      ? p.actions.filter((a) => windowHours(p, a.id) !== windowHours(p, none)).map((a) => a.id)
      : [],
  )
  const numeric = p.revenue!.uplift!.individual
    ? p.features.filter((f) => !f.eligibilityOnly && f.type === 'number').map((f) => f.name)
    : []
  const training = new Map<Pair, { treated: Point[]; control: Point[] }>()
  const prices = new Map(p.actions.map((a) => [a.id, pricing(p, a.id)]))
  for (const row of rows) {
    const joint = p.revenue!.uplift!.v250
    if (row.donor && !(joint?.donorId || joint?.intelligent)) continue
    const { action, features, value, weight = 1, uplift, paidCosts } = row
    if (!uplift || settlementOnly(uplift) || !weight) continue
    check(
      validAssignment(uplift, action) && uplift.candidates.every((id) => prices.has(id)),
      'TRAINING_INVALID',
    )
    check(
      Number.isSafeInteger(weight) && weight > 0 && Number.isFinite(value) && value >= 0 && value <= 1,
      'TRAINING_INVALID',
    )
    const normalized = normalize(features)
    // Reject logs containing an unauthorized arm. Budgets may shrink the
    // candidate set further, so use the actual snapshot for overlap.
    check(
      p.actions.every(
        (a) => !a.condition || !uplift.candidates.includes(a.id) || normalized[a.condition] === true,
      ),
      'TRAINING_INVALID',
    )
    const stratumKey = stratum(p, normalized)
    const group = (model[stratumKey] ??= {})
    const sourceWeight = joint?.balanced && row.donor ? (row.sourceWeight ?? 1) : 1
    check(Number.isFinite(sourceWeight) && sourceWeight > 0, 'TRAINING_INVALID')
    const w = ((factors?.get(row) ?? overlap(p, uplift)) / uplift.probability) * sourceWeight
    const mass = weight * w
    const gross = value * p.revenue!.capCents
    const paid = Number(value > 0)
    const costs = costFor(prices.get(action)!, 1, paid, paidCosts)
    const x = numeric.length ? numeric.map((name) => normalized[name]) : undefined
    const point = x?.every((v): v is number => typeof v === 'number')
      ? { x, net: gross - costs.totalCents, mass, squaredMass: mass * w }
      : undefined
    // weight counts independent repeated rows, not one giant observation.
    for (const id of action === none ? uplift.candidates : [action]) {
      const pair = (group[id] ??= { treated: empty(), control: empty() })
      if (trainer) {
        const separate = action === none && matched.has(id)
        const outcome = separate ? row.controls?.[id] : value
        // An incomplete comparison window cannot supply a zero label.
        if (outcome == null) continue
        check(Number.isFinite(outcome) && outcome >= 0 && outcome <= 1, 'TRAINING_INVALID')
        const deductions = joint?.balanced
          ? ((separate ? row.controlDeductions?.[id] : row.deductedCents) ?? 0)
          : 0
        check(Number.isSafeInteger(deductions) && deductions >= 0, 'TRAINING_INVALID')
        trainer.record(stratumKey, id, action === none, normalized, {
          ...(deductions && { deductions }),
          ...(joint?.balanced && {
            thirtyNetCents: separate ? row.controlThirty?.[id] : row.thirtyNetCents,
          }),
          at: row.at,
          serving: uplift.probability >= 0.5 && (uplift.actualExploreRate ?? 1) < 1,
          donor: row.donor,
          futureNetCents: separate ? row.controlFuture?.[id] : row.futureNetCents,
          paid: Number(outcome > 0),
          net: outcome * p.revenue!.capCents - costs.totalCents - deductions,
          costs,
          mass,
          squaredMass: mass * w,
        })
        continue
      }
      if (point && id !== none) {
        let samples = training.get(pair)
        if (!samples) {
          samples = { treated: [], control: [] }
          training.set(pair, samples)
        }
        if (action === none) samples.control.push(point)
        else samples.treated.push(point)
      }
      const arm = action === none ? pair.control : pair.treated
      const net = gross - costs.totalCents
      const moments = arm.moments!
      const diff = net - moments.mean
      const squaredMass = mass * w
      // Weighted Welford update. weight represents independent copies, so
      // the mass here is weight * w², not (weight * w)².
      moments.m2 += diff ** 2 * arm.squares * (squaredMass / (arm.squares + squaredMass))
      arm.mass += mass
      arm.squares += squaredMass
      moments.mean += diff * (squaredMass / arm.squares)
      arm.gross += mass * gross
      arm.paid += mass * paid
      for (const key of costKeys) arm.costs[key] += mass * costs[key]
      check(
        Number.isFinite(arm.squares + arm.gross + arm.costs.totalCents + moments.m2),
        'TRAINING_INVALID',
      )
    }
  }
  trainer?.finish((key, id, value) => {
    model[key][id].value = value
  })
  for (const [pair, rows] of training)
    pair.individual = fitIndividual(
      numeric,
      rows.treated,
      rows.control,
      p.revenue!.uplift!.minSamples,
      screen,
      forecast ? (pair.response = []) : undefined,
    )
  return model
}

function effective(t?: Totals) {
  return t?.mass ? t.mass ** 2 / t.squares : 0
}

// Approximate variance of the Hájek net mean, using squared-weight
// residuals around the ordinary IPW mean and an effective-n correction.
// This is a decision margin, not a significance test across actions.
function meanVariance(arm: Totals, n: number) {
  if (!arm.moments || n <= 1) return null
  const mean = (arm.gross - arm.costs.totalCents) / arm.mass
  const residual = arm.moments.m2 / arm.squares + (arm.moments.mean - mean) ** 2
  return residual / (n - 1)
}

function score(
  p: Policy,
  features: Row,
  id: string,
  pair: Pair | undefined,
  individual: boolean,
  gainScale = 1,
): Score {
  const { capCents, uplift } = p.revenue!
  const t = pair?.treated,
    c = pair?.control
  const treatedN = effective(t),
    controlN = effective(c)
  const controlNetCents = c?.mass ? c.gross / c.mass : null
  const arm = id === none ? c : t
  const details: NonNullable<Score['uplift']> = {
    controlNetCents,
    treatedN,
    controlN,
    effectCents: null,
  }
  if (uplift!.adaptive && c?.mass) details.controlRate = c.paid / c.mass
  if (!arm?.mass)
    return { id, mean: null, draw: 0, uplift: { ...details, effectCents: id === none ? 0 : null } }
  const expectedCosts = emptyCosts()
  for (const k of costKeys) expectedCosts[k] = arm.costs[k] / arm.mass
  const expectedCents = arm.gross / arm.mass
  const netCents = expectedCents - expectedCosts.totalCents
  const supported = Math.min(treatedN, controlN) + 1e-9 >= uplift!.minSamples
  let effectCents =
    id === none ? 0 : supported && controlNetCents != null ? netCents - controlNetCents : null
  let uncertainty = 0
  if (individual && id !== none && effectCents != null) {
    const complete = p.features.every(
      (f) => f.eligibilityOnly || f.type !== 'number' || features[f.name] != null,
    )
    const adjustment = personalize(complete ? (pair?.individual ?? []) : [], features, effectCents)
    if (gainScale !== 1) {
      adjustment.details.adjustmentCents *= gainScale
      for (const item of adjustment.details.contributions) item.cents *= gainScale
      adjustment.uncertainty *= gainScale
    }
    details.individual = adjustment.details
    uncertainty = adjustment.uncertainty
    effectCents += adjustment.details.adjustmentCents
  }
  if (uplift!.adaptive && id !== none && effectCents != null && t && c) {
    // Equivalent expanded and compressed observations can straddle 0.30 by a few ulps.
    const highOrganic = details.controlRate! + 1e-12 >= organicThreshold
    const vt = meanVariance(t, treatedN),
      vc = meanVariance(c, controlN)
    const margin = !highOrganic
      ? 0
      : vt == null || vc == null
        ? null
        : marginFactor * (Math.sqrt(vt + vc) + uncertainty)
    details.marginCents = margin
    details.guarded = highOrganic && (margin == null || effectCents <= margin)
  }
  return {
    id,
    mean: netCents / capCents,
    draw: details.guarded ? 0 : (effectCents ?? 0) / capCents,
    expectedCosts,
    expectedCents,
    netCents,
    payRate: arm.paid / arm.mass,
    payerCents: arm.paid ? arm.gross / arm.paid : 0,
    uplift: { ...details, effectCents },
  }
}

function greedy(scores: Score[]) {
  scores.sort((a, b) => b.draw - a.draw)
  return scores[0].draw > 1e-12 ? scores[0] : scores.find((s) => s.id === none)!
}

function attachMonitor(gate: SegmentGate, monitor: NonNullable<SegmentGate['monitor']>) {
  if (monitor.status === 'restored' && !gate.enabled) {
    monitor.status = 'fallback'
    monitor.trigger = 'hold'
    if (monitor.fast) {
      monitor.fast.recovery = 'none'
      monitor.fast.gainScale = 1
    }
  }
  gate.monitor = monitor
}

// A short feedback pass needs only finalized factual logs from the trailing
// window. Reuse the full fit and leave every previously issued snapshot intact.
export function refreshRapid(
  p: Policy,
  anchor: UpliftModel,
  rows: Observation[],
  normalize: (row: Row) => Row,
) {
  const config = p.revenue?.uplift
  check(config?.rapid, 'TRAINING_INVALID')
  const prices = new Map(p.actions.map((a) => [a.id, pricing(p, a.id)]))
  const samples = new Map<string, Parameters<typeof monitorWindow>[0]>()
  for (const { uplift, at, action, weight = 1, features, value, paidCosts, fold } of rows) {
    if (!uplift?.tracking || at == null || !Number.isFinite(at) || settlementOnly(uplift) || !weight)
      continue
    const input = normalize(features)
    check(
      validAssignment(uplift, action) &&
        Number.isSafeInteger(weight) &&
        weight > 0 &&
        value >= 0 &&
        value <= 1 &&
        uplift.candidates.every((id) => prices.has(id)) &&
        p.actions.every(
          (a) => !a.condition || !uplift.candidates.includes(a.id) || input[a.condition] === true,
        ),
      'TRAINING_INVALID',
    )
    const key = stratum(p, input)
    if (!samples.has(key)) samples.set(key, [])
    const net =
      value * p.revenue!.capCents -
      costFor(prices.get(action)!, 1, Number(value > 0), paidCosts).totalCents
    samples.get(key)!.push({ at, log: uplift, net, count: weight, fold })
  }
  const updated = { ...anchor }
  for (const [key, window] of rapidWindows(samples, config.exploreBps / 10000, config.minSamples)) {
    const { monitor } = window
    if (config.resilience)
      monitor.actions = (config.swift ? swiftHealth : resilientHealth)(
        samples.get(key)!,
        window.end,
        config.minSamples,
        p.revenue!.capCents,
        anchor[key]?.[none]?.gate?.monitor?.actions,
      )
    else if (config.actionGuard)
      monitor.actions = actionHealth(
        samples.get(key)!,
        window.end,
        config.minSamples,
        p.revenue!.capCents,
      )
    const control = anchor[key]?.[none]
    if (!control?.gate) continue
    const gate = { ...control.gate }
    const next = { ...control, gate }
    if (config.memory && control.archive) {
      next.archive = evaluateArchive(
        anchor[key],
        control.archive,
        window,
        samples.get(key)!,
        config.minSamples,
        config.exploreBps / 10000,
        config.resilience,
        config.swift,
      )
      gate.monitor = monitor
    } else attachMonitor(gate, monitor)
    updated[key] = { ...anchor[key], [none]: next }
  }
  return updated
}

export function fitUplift(
  p: Policy,
  rows: Observation[],
  normalize: (row: Row) => Row,
  lineage?: Lineage,
) {
  const config = p.revenue!.uplift!
  const prices = new Map(p.actions.map((a) => [a.id, pricing(p, a.id)]))
  const windows = new Map<string, ReturnType<typeof monitorWindow>>()
  const samples = new Map<string, Parameters<typeof monitorWindow>[0]>()
  const factors = config.continual ? new Map<Observation, number>() : undefined
  if (factors) {
    const byKey = new Map<string, Observation[]>()
    const cache = new Map<Row, Row>()
    const transform = normalize
    normalize = (row) => {
      let input = cache.get(row)
      if (!input) {
        input = transform(row)
        cache.set(row, input)
      }
      return input
    }
    for (const row of rows) {
      const { at, uplift, action, weight = 1, value, paidCosts } = row
      if (!uplift || settlementOnly(uplift) || !weight) continue
      check(validAssignment(uplift, action) && prices.has(action), 'TRAINING_INVALID')
      const key = stratum(p, normalize(row.features))
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key)!.push(row)
      if (!uplift.tracking || at == null || !Number.isFinite(at)) continue
      const cost = costFor(prices.get(action)!, 1, Number(value > 0), paidCosts)
      if (!samples.has(key)) samples.set(key, [])
      samples.get(key)!.push({
        at,
        log: uplift,
        net: value * p.revenue!.capCents - cost.totalCents,
        count: weight,
        fold: row.fold,
      })
    }
    const fast = config.rapid
      ? rapidWindows(samples, config.exploreBps / 10000, config.minSamples)
      : undefined
    for (const [key, list] of byKey) {
      const window =
        fast?.get(key) ??
        monitorWindow(samples.get(key) ?? [], config.exploreBps / 10000, config.minSamples)
      windows.set(key, window)
      for (const row of list) {
        const factor = config.rapid ? recentFactor(row.at, window) : learningFactor(row.at, window)
        factors.set(row, coverage(row.uplift!) * factor)
      }
    }
  }
  const model = fitArms(p, rows, normalize, 2.58, factors, !!config.continual)
  if (config.v250?.integrated && p.multiTouch) {
    // Keep the population fit available for sparse histories. Fit the
    // matched layer independently so it never supplies its own prior.
    const histories = new Map<string, Observation[]>()
    for (const row of rows) {
      if (!row.touch) continue
      const key = touchKey(p, row.touch)
      const group = histories.get(key) ?? []
      group.push(row)
      histories.set(key, group)
    }
    for (const [key, list] of histories) {
      if (list.reduce((n, r) => n + (r.weight ?? 1), 0) < config.minSamples) continue
      for (const [stratumKey, arms] of Object.entries(fitArms(p, list, normalize)))
        model[key + stratumKey] = arms
    }
  }
  if (!config.autoSegment) return model
  const left = rows.filter((r) => r.fold),
    right = rows.filter((r) => !r.fold)
  if (!left.length || !right.length) return model
  const evidence = new Map<string, ReturnType<typeof gateEvidence>>()
  const review = new Map<string, ReturnType<typeof gateEvidence>>()
  for (const [training, validation] of [
    [left, right],
    [right, left],
  ]) {
    // A lower screen is for validation candidates only. Serving coefficients
    // always have to pass the original full-data 2.58-SE threshold.
    const relaxed = fitArms(p, training, normalize, config.recover ? 1.645 : 2.58, factors)
    const strict: UpliftModel = {}
    for (const [key, group] of Object.entries(relaxed)) {
      strict[key] = config.recover
        ? Object.fromEntries(
            Object.entries(group).map(([id, pair]) => [
              id,
              {
                ...pair,
                individual: pair.individual?.filter(
                  (t) => Math.abs(t.slope) > 2.58 * Math.sqrt(t.variance) + 1e-8,
                ),
              },
            ]),
          )
        : group
    }
    for (const row of validation) {
      const { action, features, weight = 1, value, paidCosts, uplift, fold } = row
      if (!uplift || settlementOnly(uplift) || !weight) continue
      const normalized = normalize(features)
      const key = stratum(p, normalized)
      const ids = uplift.candidates
      const target = factors?.get(row) ?? overlap(p, uplift)
      let baseline: Score | undefined
      function compare(store: typeof evidence, group: UpliftModel[string] | undefined) {
        let stats = store.get(key)
        if (!stats) {
          stats = gateEvidence()
          store.set(key, stats)
        }
        if (!group || !ids.some((id) => group[id]?.individual?.length)) {
          stats.observe(
            fold,
            weight,
            action,
            uplift!.probability,
            0,
            undefined,
            undefined,
            undefined,
            target,
          )
          return
        }
        baseline ??= greedy(ids.map((id) => score(p, normalized, id, group[id], false)))
        const personal = greedy(ids.map((id) => score(p, normalized, id, group[id], true)))
        const costs = costFor(prices.get(action)!, 1, Number(value > 0), paidCosts)
        stats.observe(
          fold,
          weight,
          action,
          uplift!.probability,
          value * p.revenue!.capCents - costs.totalCents,
          baseline,
          personal,
          group,
          target,
        )
      }
      compare(evidence, strict[key])
      if (config.recover) compare(review, relaxed[key])
    }
  }
  for (const [key, stats] of evidence) {
    const control = model[key]?.[none]
    if (!control) continue
    control.gate = stats.decide(config.minSamples)
    if (!control.gate.enabled && config.recover) {
      const candidate = review.get(key)!.decide(config.minSamples, true)
      const term = candidate.recovered
      if (term && model[key][term.action]?.individual?.some((t) => t.feature === term.feature)) {
        control.originalGate = control.gate
        control.gate = candidate
      }
    }
    const window = windows.get(key)
    if (window && config.memory) {
      const recent = samples.get(key) ?? []
      const previous = lineage?.previous?.[key]
      if (config.resilience)
        window.monitor.actions = (config.swift ? swiftHealth : resilientHealth)(
          recent,
          window.end,
          config.minSamples,
          p.revenue!.capCents,
          previous?.[none]?.gate?.monitor?.actions,
        )
      else if (config.actionGuard)
        window.monitor.actions = actionHealth(recent, window.end, config.minSamples, p.revenue!.capCents)
      const active = previous?.[none]?.archive
      // A per-receipt rebuild must not replace the paired policies before
      // they can gather independent, out-of-time randomized evidence.
      const age = active ? window.end - active.since : 0
      // Carry a thin but active comparison for at most one additional quarter.
      // Keep both arms frozen together. Never pool different model identities.
      const extra =
        config.resilience &&
        active?.saved &&
        age >= 90 * day &&
        age < 180 * day &&
        window.monitor.status !== 'fallback'
          ? compareVersions(
              recent,
              active.version,
              active.saved.id,
              window.end,
              config.minSamples,
              true,
              config.swift,
            )
          : null
      const extend = !!extra && (active?.extended || (extra.compared >= 20 && extra.lowerCents === null))
      const hold = !!active?.saved && age >= 0 && (age < 90 * day || extend)
      const archive = hold
        ? extend
          ? { ...active, extended: true }
          : active
        : archiveForFit(
            previous,
            lineage?.version ?? 'initial',
            recent,
            window.end,
            config.minSamples,
            config.resilience,
            config.swift,
          )
      if (hold && previous) {
        const gate = { ...previous[none].gate!, monitor: window.monitor }
        const copy = { ...previous[none], gate }
        model[key] = { ...previous, [none]: copy }
        copy.archive = evaluateArchive(
          model[key],
          archive,
          window,
          recent,
          config.minSamples,
          config.exploreBps / 10000,
          config.resilience,
          config.swift,
        )
        continue
      }
      control.archive = evaluateArchive(
        model[key],
        archive,
        window,
        recent,
        config.minSamples,
        config.exploreBps / 10000,
        config.resilience,
        config.swift,
      )
      control.gate.monitor = window.monitor
    } else if (window) attachMonitor(control.gate, window.monitor)
  }
  return model
}

// Use causal net lift for preference, absolute payments for feasibility,
// and net currency (including the organic component) for the loss budget.
function jointAllocation(
  p: Policy,
  scores: Score[],
  best: string,
  rate: number,
  shares: Record<string, number> | undefined,
  roll: number,
  correction?: PayAdjustment,
) {
  const { payGuard, uplift } = p.revenue!
  if (!payGuard) return
  const supported = scores.filter((s) =>
    s.id === none ? s.uplift!.controlN + 1e-9 >= uplift!.minSamples : s.uplift!.effectCents != null,
  )
  if (supported.length < 2 || !supported.some((s) => s.id === none)) return
  for (const s of supported) {
    const n = s.id === none ? s.uplift!.controlN : s.uplift!.treatedN
    s.paySE = Math.sqrt(Math.max(0, s.payRate! * (1 - s.payRate!)) / (n + 3))
  }
  // Keep the benchmark even if the leading payment arm has negative
  // lift or is under stop-loss. Never relax the target by removing it.
  const leader = supported.reduce((a, b) => (a.payRate! >= b.payRate! ? a : b))
  const eligible = supported.filter((s) => s.id === none || s.draw > 1e-12)
  const arms = scores.map((s) => {
    // Unseen exploratory draws reserve fixed costs and zero payments.
    if (s.payRate == null)
      return { ...s, payRate: 0, netCents: -costFor(pricing(p, s.id), 1, 0).totalCents }
    const discount = correction?.discounts[s.id]
    if (discount && s.payRate > 0 && payGuard.maxCorrectionLossBps != null) {
      const costs = s.expectedCosts!
      // Use observed redemption prices, not configured face values. A
      // per-contact gift remains due even when predicted payments fall.
      const contingent =
        costs.couponCents + (pricing(p, s.id).giftOn === 'payment' ? costs.giftCents : 0)
      s.correctionNetCents =
        s.netCents! - Math.min(1, discount / s.payRate) * (s.expectedCents! - contingent)
    }
    return s
  })
  const audit = { arms, shares, leader }
  const plan = optimizeMix(eligible, best, payGuard, roll, rate, correction, audit)
  if (uplift!.v250?.balanced && uplift!.v250.longTerm && rate < 1)
    protectValue(p, plan, eligible, roll, rate, correction, audit)
  if (supported.length !== scores.length) plan.payPlan.partial = true
  return plan
}

export function selectUplift(
  p: Policy,
  features: Row,
  ids: string[],
  model: UpliftModel | undefined,
  rng: () => number,
  correction?: PayAdjustment,
  context: JointContext = {},
): Pick<Evaluation, 'action' | 'scores' | 'uplift' | 'payPlan'> & { blocked: boolean } {
  check(ids.includes(none), 'NO_ELIGIBLE_ACTION')
  const key = stratum(p, features)
  let current = model?.[key]
  const touchMatched: string[] = []
  if (p.revenue!.uplift!.v250?.integrated && p.multiTouch && context.touch && current) {
    const matched = model?.[touchKey(p, context.touch) + key]
    if (matched) {
      current = { ...current }
      for (const id of ids) {
        const fit = matched[id]?.value
        if (!fit) continue
        const n = Math.min(
          fit.short.control?.n ?? 0,
          id === none ? Infinity : (fit.short.treated?.n ?? 0),
        )
        if (n + 1e-9 < p.revenue!.uplift!.minSamples && fit.state !== 'decline') continue
        current[id] = matched[id]
        touchMatched.push(id)
      }
    }
  }
  const archive = p.revenue!.uplift!.memory ? current?.[none]?.archive : undefined
  const saved = archive?.saved
  const group = archive?.usingSaved && saved ? saved.arms : current
  const { adaptive, exploreBps, minSamples, individual, autoSegment, continual } = p.revenue!.uplift!
  const source = group?.[none]?.gate
  const gate =
    source && group !== current ? { ...source, monitor: current?.[none]?.gate?.monitor } : source
  const initialGate = autoSegment
    ? ((gate?.recovered && !p.revenue!.uplift!.recover ? group?.[none]?.originalGate : gate) ??
      gateEvidence().decide(minSamples))
    : undefined
  const monitor = continual ? initialGate?.monitor : undefined
  const fallback = monitor?.status === 'fallback'
  const segmentGate = fallback && initialGate ? { ...initialGate, enabled: false } : initialGate
  const gainScale = gate?.monitor?.fast?.gainScale ?? 1
  const guarded = p.revenue!.uplift!.actionGuard && exploreBps !== 10000
  const resilient = guarded && p.revenue!.uplift!.resilience
  const cap = p.revenue!.capCents
  const health = guarded ? monitor?.actions : undefined
  const protect = (items: Score[], arms: typeof group) =>
    guardScores(
      items,
      health,
      cap,
      (id) => {
        const a = arms?.[id]
        if (!a) return 0
        return Math.sqrt(
          (meanVariance(a.treated, effective(a.treated)) ?? 0) +
            (meanVariance(a.control, effective(a.control)) ?? 0),
        )
      },
      resilient,
    )
  const v250 = p.revenue!.uplift!.v250
  const scores = ids.map((id) =>
    v250
      ? valueScore(p, features, id, group?.[id]?.value, context)
      : score(p, features, id, group?.[id], segmentGate?.enabled ?? !!individual, gainScale),
  )
  const stopped = applyHourly(p, scores, context?.hourly, context?.at)
  const protection = guarded ? protect(scores, group) : undefined
  if (v250?.sharedDailyCents != null) paceSharedBudget(p, scores, context.usage, context.at)
  // Strictly positive expected *incremental net* only. Equal estimates
  // break ties in policy order so the allocation propensity is known.
  const winner = greedy(scores)
  const best = winner.id
  if (ids.length === 1) return { action: none, scores, blocked: true }
  const decision = v250 ? valueExploration(p, scores, (id) => group?.[id]?.value) : undefined
  let rate = decision?.rate ?? exploreBps / 10000
  let mature = false
  if (adaptive && rate > 0 && rate < 1) {
    // The least-supported available treatment limits decay. Continue
    // sampling *every* candidate, including no contact and protected arms.
    const support = Math.min(
      ...scores
        .filter((s) => s.id !== none)
        .map((s) => Math.min(s.uplift!.treatedN, s.uplift!.controlN)),
    )
    if (support > 2 * minSamples) {
      const fraction = (2 * minSamples) / support
      mature = true
      rate *= autoSegment ? Math.max(0.02, fraction ** 2) : Math.max(0.1, fraction)
    }
  }
  if (fallback && mature) rate = Math.max(rate, Math.min(0.012, exploreBps / 40000))
  const ordinary = autoSegment
    ? reviewShares(ids, explorationMix(scores, best, mature), health)
    : decision?.shares
  const review =
    resilient && ordinary
      ? reviewBudget(ids, health, rate, exploreBps / 10000, p.revenue!.uplift!.swift)
      : undefined
  if (review) rate = review.rate
  const broad = review
    ? Object.fromEntries(
        ids.map((id) => [
          id,
          (review.ordinary * ordinary![id] + review.mass * (review.shares[id] ?? 0)) / rate,
        ]),
      )
    : ordinary
  let explorationShares = broad
  let pendingAudit: Omit<NonNullable<Assignment['audit']>, 'personalP' | 'baselineP'> | undefined
  let alternate: string | undefined
  const general = rate
  if (monitor && (segmentGate?.enabled || fallback) && broad && rate > 0 && rate < 1) {
    const opposite = ids.map((id) => score(p, features, id, group?.[id], fallback, gainScale))
    if (guarded) protect(opposite, group)
    const rival = greedy(opposite)
    if (rival.id !== best && rival.netCents != null && winner.netCents != null) {
      const personal = fallback ? rival : winner
      const baseline = fallback ? winner : rival
      alternate = rival.id
      const desired = resilient ? Math.min(monitor.exploration, exploreBps / 10000) : monitor.exploration
      const mix = auditMix(ids, broad, rate, desired, alternate)
      rate = mix.rate
      explorationShares = mix.shares
      pendingAudit = {
        personal: personal.id,
        baseline: baseline.id,
        personalNet: personal.netCents!,
        baselineNet: baseline.netCents!,
        probe: false,
      }
    }
  }
  let pendingContest: Omit<NonNullable<Assignment['contest']>, 'currentP' | 'historyP'> | undefined
  let testAction: string | undefined
  let testStart = rate
  if (archive && saved && current && broad && !fallback && rate > 0 && rate < 1) {
    const other = archive.usingSaved ? current : saved.arms
    const alternative = ids.map((id) =>
      score(p, features, id, other[id], !!other[none]?.gate?.enabled, gainScale),
    )
    if (guarded) protect(alternative, other)
    const challenger = greedy(alternative)
    if (challenger.id !== best && challenger.netCents != null && winner.netCents != null) {
      const fresh = archive.usingSaved ? challenger : winner
      const prior = archive.usingSaved ? winner : challenger
      // One draw across both audits. When three distinct actions compete,
      // split the directed traffic instead of adding a second exploration cap.
      const needsEvidence = guarded && monitor?.memory?.lowerCents == null
      const budget =
        resilient && monitor?.memory
          ? contestBudget(monitor.memory, archive.usingSaved, minSamples)
          : undefined
      rate = Math.max(
        rate,
        budget ? budget.share * (exploreBps / 10000) : exploreBps / (needsEvidence ? 10000 : 20000),
      )
      testStart =
        alternate && alternate !== challenger.id
          ? general + (rate - general) * (budget ? 1 - budget.priority : needsEvidence ? 0.25 : 0.5)
          : general
      testAction = challenger.id
      explorationShares = Object.fromEntries(
        ids.map((id) => [
          id,
          (general * broad[id] +
            (id === alternate ? testStart - general : 0) +
            (id === testAction ? rate - testStart : 0)) /
            rate,
        ]),
      )
      pendingContest = {
        saved: saved.id,
        version: archive.version,
        current: fresh.id,
        history: prior.id,
        currentNet: fresh.netCents!,
        historyNet: prior.netCents!,
      }
    }
  }
  const roll = rng()
  const exploring = roll < rate
  const reviewed = !!review && roll >= review.ordinary && roll < general
  // Conditional on exploitation the remainder of the same roll is uniform.
  // Preserve all exploration (including audits) and the original RNG stream.
  const allocation = jointAllocation(
    p,
    scores,
    best,
    rate,
    explorationShares,
    exploring ? 0 : (roll - rate) / (1 - rate),
    correction,
  )
  const payPlan = allocation?.payPlan
  const chance = (id: string) => {
    const regular = payPlan ? (payPlan.mix.find((m) => m.id === id)?.share ?? 0) : Number(id === best)
    return (explorationShares ? rate * explorationShares[id] : rate / ids.length) + (1 - rate) * regular
  }
  const audit = pendingAudit && {
    ...pendingAudit,
    personalP: chance(pendingAudit.personal),
    baselineP: chance(pendingAudit.baseline),
  }
  const contest = pendingContest && {
    ...pendingContest,
    currentP: chance(pendingContest.current),
    historyP: chance(pendingContest.history),
  }
  let action = allocation?.action ?? best
  if (exploring && roll >= testStart && testAction) {
    action = testAction
    if (audit && alternate === action) audit.probe = true
  } else if (exploring && roll >= general && audit && alternate) {
    action = alternate
    audit.probe = true
  } else if (reviewed) {
    let draw = rng()
    const arms = Object.keys(review!.shares)
    action = arms.find((id) => (draw -= review!.shares[id]) < 0) ?? arms[arms.length - 1]
  } else if (exploring) {
    let draw = rng()
    if (!ordinary || (!mature && !guarded && !decision)) action = ids[Math.floor(draw * ids.length)]
    else action = ids.find((id) => (draw -= ordinary[id]) < 0) ?? ids[ids.length - 1]
  }
  const probability = chance(action)
  const response = continual ? group?.[action]?.response : undefined
  const tracking: Assignment['tracking'] = continual
    ? {
        state: fallback ? 'fallback' : segmentGate?.enabled ? 'active' : 'off',
        ...(response?.length && { signal: personalize(response, features, 0).details.adjustmentCents }),
      }
    : undefined
  let guard: Assignment['guard']
  if (protection) {
    const assigned = scores.find((s) => s.id === action)!
    const forecastCents = assigned.netCents == null ? null : assigned.netCents + (tracking?.signal ?? 0)
    const tentative = health?.[protection.original]
    guard = {
      ...(tentative?.confirmation === 'pending' &&
        protection.original !== best && {
          lossLimitCents: tentative.lossLimitCents,
          pendingLossCents: Math.max(
            0,
            scores.find((s) => s.id === protection.original)!.uplift!.effectCents! -
              (winner.uplift!.effectCents ?? 0),
          ),
        }),
      ...(resilient &&
        action !== none &&
        forecastCents != null && {
          calibratedForecastCents: forecastCents + (health?.[action]?.calibrationCents ?? 0),
        }),
      ...(review && { reviewRate: review.mass, reviewed, reviewAction: reviewed ? action : undefined }),
      original: protection.original,
      recommended: best,
      reason: protection.original === best ? 'none' : protection.reason,
      expensive: expensive(assigned, cap),
      forecastCents,
      edgeCents: advantage(assigned, scores),
      targeted: !!testAction && exploring && roll >= testStart,
      targetRate: testAction ? rate - testStart : 0,
    }
  }
  return {
    action,
    scores,
    blocked: false,
    ...(payPlan && { payPlan }),
    uplift: {
      action,
      probability,
      exploring,
      candidates: ids,
      ...((adaptive || p.revenue!.payGuard) && { actualExploreRate: rate }),
      ...(segmentGate && { segmentGate, explorationShares }),
      ...(decision && { explorationShares }),
      ...(v250?.explain &&
        decision && {
          v250: {
            ...(v250.integrated && { integrated: true, ...(p.multiTouch && { touchMatched }) }),
            ...(v250.adaptive && { adaptive: true }),
            ...(v250.responsive && { responsive: true }),
            ...(v250.intelligent && { intelligent: true }),
            ...(v250.balanced && { balanced: true }),
            ...(v250.sparseEvidence && { sparseEvidence: true }),
            ...(v250.horizonBalance && { horizonBalance: true }),
            ...(v250.preciseCredit && { preciseCredit: true }),
            ...(v250.earlyGuard && { earlyGuard: true }),
            ...(stopped.length && { hourly: stopped }),
            ...(decision.sparse?.length && { sparse: decision.sparse }),
            best,
            reason: exploring
              ? 'explore'
              : action !== best
                ? 'pay_guard'
                : best === none
                  ? 'no_action'
                  : 'value',
            drift: decision.drift,
            recovered: decision.recovered,
            ...(decision.fastRecovery && { fastRecovery: decision.fastRecovery }),
            longTerm: decision.longTerm,
            transferred: decision.transferred,
            exploreLossCents: decision.exploreLossCents,
          } as const,
        }),
      ...(tracking && { tracking }),
      ...(guard && { guard }),
      ...(contest && { contest }),
      ...(audit && { audit }),
    },
  }
}
