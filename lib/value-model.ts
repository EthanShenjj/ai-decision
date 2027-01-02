import {
  continuation44,
  fitHurdle44,
  hurdleValue,
  type Hurdle44,
  type RepeatModel,
  type Opportunity44,
} from './learning44'
import { fitEffects43, adjust43, responseCells43, type Effects43 } from './learning43'
import { trainTiming } from './timing42'
import { decide42 } from './policy42'
import { check, type Evaluation, type Policy } from './domain'
import { type Bandit, fitBandit, fitJoint, jointMean, type Joint } from './contextual-sampling'
import { type OfflineResult, offlinePolicy, type Outcomes } from './offline-policy'
import { hierarchy, cellAt, chooseBlend, combine, type Hierarchy, type Blend } from './adaptive41'
import { transform } from './engine'
import { estimate, fitValueHead, predictValue, type ValueHead } from './value-fit'

// Caller supplies only complete, mature, randomized AI-probe cohorts. An
// outer manual/holdout user must never be a fitting or validation example.
export type ValueSample = {
  batch: number
  slot42?: number
  continuations?: Opportunity44[]
  candidates: string[]
  action: string
  baseline: string
  features: Evaluation['features']
  probeRate: number
  inclusion?: number
  converted: boolean
  // Net includes the billable send and variable costs, not the AI fee.
  netCents: number | null
  grossCents?: number
  revenueCents?: number
}
type Objective = 'conversion' | 'incremental_net_value'
type Observation = ValueSample & { weight: number; y: number }
type Validation = {
  n: number
  ess: number
  matchedEss: number
  vsManual: number | null
  vsHoldout: number | null
  lowerManual: number | null
  lowerHoldout: number | null
}
export type ValueLayer = {
  objective: Objective
  candidates: string[]
  samples: number
  converted: number
  payers: number
  batches: number
  ess: number
  weights: { min: number; max: number }
  byAction: Record<string, { samples: number; ess: number }>
  ready: boolean
  passed: boolean
  reasons: string[]
  heads: Record<string, ValueHead>
  auxiliary?: Record<string, { login: ValueHead; payer: ValueHead; revenue: ValueHead }>
  hierarchy?: Hierarchy
  blend?: Blend
  hurdle44?: Record<string, Hurdle44>
  effects43?: Effects43
  armBlends?: Record<string, Blend>
  joint?: Joint
  offline?: OfflineResult
  training: { n: number; ess: number; through: number }
  calibrationBatch: number | null
  validationBatch: number | null
  calibration: number | null
  validation: Validation
}
export type ValueModel = {
  objective: Objective
  strata: Record<string, ValueLayer>
  pool?: import('./knowledge').Posterior
  joint?: Record<string, Joint>
  probes41?: Record<string, Hierarchy>
  follow44?: RepeatModel
  local43?: import('./timing42').TimingTable
  timing42?: import('./timing42').TimingTable
  clicks41?: Record<string, Record<string, number>>
  bandits?: Record<string, Bandit>
  early?: { fingerprint: string; samples: number; heads: Record<string, Bandit> }
}
const none = 'no_action'
const paid = (r: ValueSample) => (r.grossCents ?? r.netCents ?? 0) > 0
const ess = (rows: Observation[]) => estimate(rows, () => 0).ess
const enough = (rows: Observation[], n: number) => ess(rows) + 1e-8 >= n

function components(
  layer: ValueLayer,
  id: string,
  x: number[],
  features: Evaluation['features'],
): [number, number, number, number] {
  const head = layer.heads[id],
    m = layer.hierarchy!
  const bound = (v: number) => Math.max(head.low, Math.min(head.high, v))
  return [
    m.cells[id].global.mean,
    cellAt(m, id, features).mean,
    predictValue({ ...head, offset: 0 }, x),
    bound(jointMean(layer.joint!, id, x)),
  ]
}
function pooledValue(layer: ValueLayer, id: string, x: number[], features: Evaluation['features']) {
  const head = layer.heads[id]
  if (!layer.joint) return predictValue(head, x)
  const base = predictValue({ ...head, offset: 0 }, x)
  const score =
    (layer.blend
      ? combine((layer.armBlends?.[id] ?? layer.blend).weights, components(layer, id, x, features))
      : 0.75 * base + 0.25 * jointMean(layer.joint, id, x)) + head.offset
  return Math.max(head.low, Math.min(head.high, score))
}
export function scoreValue(
  p: Policy,
  layer: ValueLayer,
  features: Evaluation['features'],
  baseline: string,
) {
  const e = p.experiment!
  const conversion = layer.objective === 'conversion'
  const fee = conversion ? 0 : e.economics?.aiCostCents
  check(
    layer.ready &&
      layer.objective === e.adaptiveLearning?.objective &&
      fee != null &&
      layer.candidates.includes(baseline),
    'VALUE_UNSUPPORTED',
  )
  const x = transform(p, features).x
  const combined = (id: string) => {
    const base = pooledValue(layer, id, x, features),
      h = layer.hurdle44?.[id]
    if (!h?.weight) return base
    const head = layer.heads[id]
    return Math.min(head.high, Math.max(head.low, base + h.weight * (hurdleValue(h, x) - base)))
  }
  const control = combined(none)
  const errors43: Record<string, number> = {}
  const scores = layer.candidates.map((action) => {
    const raw = combined(action)
    const { value, penalty } = adjust43(
      p,
      layer.effects43,
      features,
      action,
      raw,
      control,
      layer.heads[action],
    )
    const h = layer.hurdle44?.[action]
    errors43[action] = Math.hypot(penalty, h ? h.weight * h.error : 0)
    const aux = layer.auxiliary?.[action]
    const goal = e.optimization?.intelligence
    if (aux && goal) {
      const login = predictValue(aux.login, x),
        payer = predictValue(aux.payer, x),
        revenue = predictValue(aux.revenue, x)
      return {
        action,
        value,
        lift: value - control,
        login,
        payer,
        revenue,
        utility: value + login * goal.loginCents + payer * goal.payerCents,
      }
    }
    return { action, value, lift: value - control }
  })
  const manual = scores.find((s) => s.action === baseline)!
  // Preference weights rank profitable actions. They never enter financial
  // reports and cannot make an action with negative predicted lift eligible.
  const best = scores.reduce((winner, s) => {
    if (s.utility != null && winner.utility != null) {
      if (s.lift <= 1e-9) return winner
      return winner.lift <= 1e-9 || s.utility > winner.utility + 1e-9 ? s : winner
    }
    return s.value > winner.value + 1e-9 ? s : winner
  }, manual)
  const minimum = conversion ? e.uplift!.minLiftPercent / 100 : 0
  const settings = e.optimization?.intelligence?.program?.autopilot
  const guard = settings
    ? decide42(
        settings,
        scores,
        baseline,
        fee,
        Object.fromEntries(
          scores.map((v) => [
            v.action,
            Math.hypot(
              layer.armBlends?.[v.action]?.error ?? layer.blend?.error ?? 0,
              errors43[v.action],
            ),
          ]),
        ),
        conversion,
        minimum,
      )
    : undefined
  const choice = guard
    ? scores.find((v) => v.action === guard.action)!
    : best.lift > 1e-9 && best.lift + 1e-9 >= minimum
      ? best
      : scores.find((s) => s.action === none)!
  // The fixed fee cancels between any two AI actions. Deduct once when
  // comparing the whole policy with each external counterfactual.
  const blend = layer.armBlends?.[choice.action] ?? layer.blend
  const uncertainty =
    choice.action === baseline
      ? 0
      : Math.hypot(blend?.error ?? 0, layer.armBlends?.[baseline]?.error ?? 0)
  return {
    ...(guard && { guard }),
    ...(blend && {
      tier: blend.tier,
      uncertainty,
      vsManualConservative: guard?.manualFloor ?? choice.value - manual.value - fee - uncertainty,
    }),
    recommended: choice.action,
    scores,
    vsManual: choice.value - manual.value - fee,
    vsHoldout: choice.lift - fee,
  }
}

function checkSupport(
  p: Policy,
  layer: ValueLayer,
  rows: Observation[],
  part: '训练' | '校准' | '保留验证',
) {
  const reasons: string[] = []
  const e = p.experiment!
  const conversion = layer.objective === 'conversion'
  if (!rows.length) return [part + '需要独立的成熟批次']
  if (
    rows.some(
      (r) =>
        !Number.isFinite(r.weight) ||
        r.weight <= 0 ||
        r.probeRate > 1 ||
        r.probeRate <= 0 ||
        (r.inclusion != null && (!(r.inclusion > 0) || r.inclusion > r.probeRate)) ||
        !layer.candidates.includes(r.action) ||
        !layer.candidates.includes(r.baseline) ||
        (conversion
          ? typeof r.converted !== 'boolean'
          : !Number.isSafeInteger(r.netCents) ||
            (r.grossCents != null && (!Number.isSafeInteger(r.grossCents) || r.grossCents < 0))),
    )
  ) {
    return [part + '样本缺失账单、分配动作或真实探测概率']
  }
  if (part === '训练' && !enough(rows, e.coldStart!.minSamples)) reasons.push('训练有效样本量不足')
  if (conversion) {
    if (
      !enough(
        rows.filter((r) => r.converted),
        5,
      ) ||
      !enough(
        rows.filter((r) => !r.converted),
        5,
      )
    )
      reasons.push(part + '需至少 5 个有效转化和 5 个有效未转化样本')
  } else if (!enough(rows.filter(paid), 5)) reasons.push(part + '有效支付人数不足 5 人')
  const min = part === '训练' ? e.uplift!.minPerAction : 10
  for (const action of layer.candidates) {
    const arm = rows.filter((r) => r.action === action)
    if (!enough(arm, min)) reasons.push(part + '各动作含静默的有效样本量需达到 ' + min)
    if (conversion) continue
    // Both rare high receipts and high expenses can dominate a policy.
    // Keep the factual outcome intact and quarantine the thin cell.
    for (const amount of [(r: Observation) => Math.abs(r.y), (r: Observation) => r.grossCents ?? 0]) {
      let total = 0,
        peak = 0
      for (const r of arm) {
        total += r.weight * amount(r)
        peak = Math.max(peak, r.weight * amount(r))
      }
      if (peak > total / 2) reasons.push(part + '单一用户金额占比过高')
    }
  }
  return [...new Set(reasons)]
}

// The holdout here is a later slice of A probes, never the H experiment arm.
// The frozen policy is evaluated with a doubly robust contrast. Within a
// layer, inverse joint inclusion weights standardize action draws to a
// uniform 1/K reference even for adaptive probes. Under that reference
// the residual multiplier is K. Do not apply inverse action weights twice.
function validate(p: Policy, layer: ValueLayer, rows: Observation[]) {
  const k = layer.candidates.length
  const estimates = rows.map((r) => {
    const decision = scoreValue(p, layer, r.features, r.baseline)
    const residual = r.y - decision.scores.find((s) => s.action === r.action)!.value
    const match = Number(r.action === decision.recommended)
    const correction = (other: string) => k * residual * (match - Number(other === r.action))
    return {
      weight: r.weight,
      match,
      manual: decision.vsManual + correction(r.baseline),
      silent: decision.vsHoldout + correction(none),
    }
  })
  const manual = estimate(estimates, (r) => r.manual)
  const silent = estimate(estimates, (r) => r.silent)
  const matchedEss = estimate(
    estimates.filter((r) => r.match),
    () => 0,
  ).ess
  layer.validation = {
    n: rows.length,
    ess: manual.ess,
    matchedEss,
    vsManual: manual.mean,
    vsHoldout: silent.mean,
    lowerManual: manual.mean - 1.96 * manual.se,
    lowerHoldout: silent.mean - 1.96 * silent.se,
  }
  if (matchedEss + 1e-8 < 10) layer.reasons.push('保留验证与推荐动作重合的有效样本量不足')
  if (manual.mean - 1.96 * manual.se <= 1e-9 || silent.mean - 1.96 * silent.se <= 1e-9)
    layer.reasons.push('保留验证的增量下界尚未同时超过人工和静默')
  const exp = p.experiment!
  if (exp.optimization?.intelligence) {
    const net = layer.objective === 'incremental_net_value'
    layer.offline = offlinePolicy(
      rows.map((r) => {
        const decision = scoreValue(p, layer, r.features, r.baseline)
        const predictions = Object.fromEntries(
          decision.scores.map((s) => [
            s.action,
            net
              ? { conversion: s.login!, payer: s.payer, revenue: s.revenue, net: s.value }
              : { conversion: s.value },
          ]),
        )
        const outcome: Outcomes = {
          conversion: Number(r.converted),
          ...(net && { net: r.netCents!, payer: Number(paid(r)), revenue: r.revenueCents }),
        }
        return {
          predictions,
          actual: r.action,
          target: decision.recommended,
          baseline: r.baseline,
          probe: r.probeRate,
          joint: r.inclusion ?? 0,
          outcome,
        }
      }),
      net ? exp.economics!.aiCostCents! : 0,
      exp.coldStart!.explorePercent / 100,
    )
    const audit = layer.offline
    if (!audit) layer.reasons.push('离线策略缺少有效概率或匹配样本')
    else if (
      audit.comparisons.some((c) => (c.metrics[net ? 'net' : 'conversion']?.low ?? -Infinity) <= 0)
    )
      layer.reasons.push('离线纯推荐或含探测策略的增量下界未同时超过两条基线')
  }
  layer.passed = layer.reasons.length === 0
}

function fitLayer(p: Policy, objective: Objective, group: ValueSample[]) {
  const conversion = objective === 'conversion'
  const candidates = group[0].candidates
  const batches = [...new Set(group.map((r) => r.batch))].sort((a, b) => a - b)
  const rows: Observation[] = group.map((r) => {
    const weight = r.inclusion == null ? candidates.length / r.probeRate : 1 / r.inclusion
    return {
      ...r,
      weight: Number.isFinite(weight * weight) && weight > 0 ? weight : 0,
      y: conversion ? Number(r.converted) : (r.netCents ?? NaN),
    }
  })
  // Split by time first, independent of outcomes and traffic volume. Never
  // cut a batch, retrain on the test slice or tune on the final comparisons.
  // Grow the non-training slices one at a time. If both jumped from one
  // to two on the tenth batch, a former training batch would reappear in
  // calibration. Both boundaries must advance monotonically.
  const reserved = Math.max(2, Math.floor((2 * batches.length) / 5))
  const lastTraining = Math.max(0, batches.length - reserved - 1)
  const trainingThrough = batches[lastTraining]
  const validationBatch = batches.length >= 3 ? batches[batches.length - Math.floor(reserved / 2)] : null
  const calibrationBatch = batches[lastTraining + 1] ?? null
  const training = rows.filter((r) => r.batch <= trainingThrough)
  const calibration = rows.filter(
    (r) => r.batch > trainingThrough && (validationBatch === null || r.batch < validationBatch),
  )
  const validation = rows.filter((r) => validationBatch !== null && r.batch >= validationBatch)
  const layer: ValueLayer = {
    objective,
    candidates: [...candidates],
    samples: rows.length,
    ess: ess(rows),
    batches: batches.length,
    converted: rows.filter((r) => r.converted).length,
    payers: rows.filter(paid).length,
    weights: {
      min: rows.reduce((v, r) => Math.min(v, r.weight), Infinity),
      max: rows.reduce((v, r) => Math.max(v, r.weight), 0),
    },
    byAction: Object.fromEntries(
      candidates.map((id) => {
        const arm = rows.filter((r) => r.action === id)
        return [id, { samples: arm.length, ess: ess(arm) }]
      }),
    ),
    ready: false,
    passed: false,
    reasons: [],
    heads: {},
    training: { n: training.length, ess: ess(training), through: trainingThrough },
    calibrationBatch,
    validationBatch,
    calibration: null,
    validation: {
      n: validation.length,
      ess: ess(validation),
      matchedEss: 0,
      vsManual: null,
      vsHoldout: null,
      lowerManual: null,
      lowerHoldout: null,
    },
  }
  if (
    candidates.length < 2 ||
    new Set(candidates).size !== candidates.length ||
    !candidates.includes(none) ||
    candidates.some((id) => !p.actions.some((a) => a.id === id)) ||
    batches.some((b) => !Number.isFinite(b))
  )
    layer.reasons.push('资格层动作集合或成熟时间批次无效')
  if (
    !conversion &&
    (p.experiment!.economics?.aiCostCents == null || p.experiment!.economics?.sendCostCents == null)
  )
    layer.reasons.push('需明确发送费用和 AI 单价，免费请填 0')
  layer.reasons.push(
    ...checkSupport(p, layer, training, '训练'),
    ...checkSupport(p, layer, calibration, '校准'),
  )
  if (layer.reasons.length) return layer
  if (p.experiment?.optimization?.intelligence?.program)
    layer.joint = fitJoint(p, candidates, training, undefined, true)
  let error = 0
  for (const id of candidates) {
    const arm = training
      .filter((r) => r.action === id)
      .map((r) => ({ x: transform(p, r.features).x, weight: r.weight, y: r.y }))
    const head = fitValueHead(arm, conversion)
    if (!conversion && p.experiment!.optimization?.intelligence) {
      if (
        rows.some((r) => !Number.isSafeInteger(r.grossCents) || !Number.isSafeInteger(r.revenueCents))
      ) {
        layer.reasons.push('多目标学习需完整支付及退款后收入')
        return layer
      }
      const auxiliary = (layer.auxiliary ??= {})
      const facts = training.filter((r) => r.action === id)
      const fit = (outcome: (r: Observation) => number, binary = true) =>
        fitValueHead(
          arm.map((r, i) => ({ ...r, y: outcome(facts[i]) })),
          binary,
        )
      auxiliary[id] = {
        login: fit((r) => Number(r.converted)),
        payer: fit((r) => Number(paid(r))),
        revenue: fit((r) => r.revenueCents!, false),
      }
    }
    layer.heads[id] = head
  }
  if (p.experiment?.optimization?.intelligence?.program?.autopilot?.journey)
    layer.effects43 = fitEffects43(p, layer.heads, calibration)
  if (p.experiment?.optimization?.intelligence?.program?.adaptive) {
    layer.hierarchy = hierarchy(p, candidates, training)
    const predict = (r: Observation) =>
      components(layer, r.action, transform(p, r.features).x, r.features)
    layer.blend = chooseBlend(layer.hierarchy, calibration, predict)
    layer.armBlends = Object.fromEntries(
      candidates.map((id) => [
        id,
        chooseBlend(
          layer.hierarchy!,
          calibration.filter((r) => r.action === id),
          predict,
        ),
      ]),
    )
  }
  for (const id of candidates) {
    const head = layer.heads[id]
    const held = calibration.filter((r) => r.action === id)
    const residual = estimate(
      held,
      (r) => r.y - pooledValue(layer, id, transform(p, r.features).x, r.features),
    )
    error += Math.abs(residual.mean) / candidates.length
    // Veto large out-of-time drift before adjusting a fixed per-arm offset.
    if (
      Math.abs(residual.mean) > Math.max(conversion ? 0.02 : 1, 3.29 * Math.hypot(residual.se, head.se))
    )
      layer.reasons.push(id + ' 的校准偏差过大')
    head.offset = residual.mean
  }
  if (!conversion && p.experiment?.optimization?.intelligence?.program?.autopilot?.journey?.sequence) {
    for (const id of candidates) {
      const head = fitHurdle44(
        p,
        training.filter((r) => r.action === id),
        calibration.filter((r) => r.action === id),
        (r) => pooledValue(layer, id, transform(p, r.features).x, r.features),
      )
      if (head) (layer.hurdle44 ??= {})[id] = head
    }
  }
  layer.calibration = error
  if (layer.reasons.length) return layer
  layer.ready = true
  layer.reasons.push(...checkSupport(p, layer, validation, '保留验证'))
  if (!layer.reasons.length) validate(p, layer, validation)
  return layer
}

export function fitValueModel(p: Policy, rows: ValueSample[], pool?: ValueModel['pool']): ValueModel {
  const objective = p.experiment!.adaptiveLearning!.objective
  const groups = new Map<string, ValueSample[]>()
  for (const row of rows) {
    const key = JSON.stringify(row.candidates)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const strata = Object.fromEntries(
    [...groups].map(([key, group]) => [key, fitLayer(p, objective, group)]),
  )
  return {
    objective,
    ...(p.experiment?.optimization?.intelligence?.program?.autopilot?.journey && {
      ...(p.experiment.optimization.intelligence.program.autopilot.journey.sequence && {
        follow44: continuation44(
          rows.filter((r) => r.batch <= strata[JSON.stringify(r.candidates)].training.through),
        ),
      }),
      local43: responseCells43(rows),
      bandits: Object.fromEntries(
        [...groups].map(([k, set]) => [k, fitBandit(p, JSON.parse(k), set, pool?.[k])]),
      ),
    }),
    ...(p.experiment?.optimization?.intelligence?.program?.autopilot && {
      timing42: trainTiming(p, rows),
    }),
    ...(p.experiment?.optimization?.intelligence?.program?.adaptive && {
      probes41: Object.fromEntries(
        [...groups].map(([key, group]) => [key, hierarchy(p, JSON.parse(key), group, pool?.[key])]),
      ),
    }),
    ...(p.experiment?.optimization?.intelligence?.program
      ? {
          joint: Object.fromEntries(
            [...new Set([...groups.keys(), ...Object.keys(pool ?? {})])].map((key) => [
              key,
              fitJoint(p, JSON.parse(key), groups.get(key) ?? [], pool?.[key]),
            ]),
          ),
        }
      : p.experiment?.optimization?.intelligence && {
          bandits: Object.fromEntries(
            [...new Set([...groups.keys(), ...Object.keys(pool ?? {})])].map((key) => [
              key,
              fitBandit(p, JSON.parse(key), groups.get(key) ?? [], pool?.[key]),
            ]),
          ),
        }),
    strata,
  }
}
