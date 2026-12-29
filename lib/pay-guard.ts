import { assignmentFloor, paymentOutcome } from './pay-correction'
import {
  check,
  type CorrectionLimit,
  type PayAdjustment,
  type Decision,
  type PayGuard,
  type PayPlan,
  type Score,
} from './domain'

// Avoid manufacturing microscopic splits on an exact basis-point boundary.
const epsilon = 1e-12

type Edge = { high: Score; low: Score; share: number }
type Metric = (score: Score) => number
const paid: Metric = (s) => s.payRate!
const draw: Metric = (s) => s.draw
function net(s: Score) {
  const value = s.correctionNetCents ?? s.netCents
  check(value != null && Number.isFinite(value), 'INVALID_SCORE')
  return value
}
const mixValue = (m: Edge, f: Metric) => f(m.high) * (1 - m.share) + f(m.low) * m.share

// The optimum of a linear objective with one minimum is a pure arm or
// the intersection of the minimum with a two-arm edge (at most 12 arms).
function bestEdge(scores: Score[], target: number, x: Metric, y: Metric): Edge {
  let value = -Infinity,
    best: Edge | undefined
  for (const above of scores) {
    const a = x(above)
    if (a + epsilon < target) continue
    if (y(above) > value) {
      value = y(above)
      best = { high: above, low: above, share: 0 }
    }
    if (a <= target + epsilon) continue
    for (const below of scores) {
      const b = x(below)
      if (b >= target - epsilon || y(below) <= y(above)) continue
      const share = (a - target) / (a - b)
      const mix = y(above) + share * (y(below) - y(above))
      if (mix > value) {
        value = mix
        best = { high: above, low: below, share }
      }
    }
  }
  check(best, 'INVALID_SCORE')
  return best
}

// Include independent probes in the plan while leaving their routing intact.
export function selectPayEdge(
  scores: Score[],
  netAction: string,
  floor: number,
  se: number,
  probeRate: number,
  extra: number,
  explorationMean?: number,
) {
  const bestRate = Math.max(...scores.map(paid))
  const probeMean =
    explorationMean ?? (probeRate ? scores.reduce((v, s) => v + paid(s), 0) / scores.length : 0)
  const reserve = floor > 0 ? Math.min(se, Math.max(0, bestRate - floor)) : 0
  const buffered = floor + reserve + extra
  // Causal exploration is part of the policy itself. Its expected payments
  // can cover part of the floor even if they exceed the exploitation rate.
  const required = Math.max(
    explorationMean == null ? buffered : 0,
    (buffered - probeRate * probeMean) / (1 - probeRate),
  )
  const target = Math.min(bestRate, required)
  const winner = scores.find((s) => s.id === netAction)!
  const edge =
    paid(winner) + epsilon >= target
      ? { high: winner, low: winner, share: 0 }
      : bestEdge(scores, target, paid, draw)
  return { edge, probeMean, reserve, target }
}

// Compare only routes available to this decision. Do not spend money on
// switching when it cannot improve the calibrated payment rate.
function adaptiveLimit(
  scores: Score[],
  baseline: Edge,
  baselineNet: number,
  projected: (edge: Edge) => number,
  probeRate: number,
  probeMean: number,
  ceilingBps: number,
  floor: number,
  correction: PayAdjustment,
) {
  const regular = 1 - probeRate
  const calibratedRate = (s: Score) => paid(scores.find((a) => a.id === s.id)!)
  const base = mixValue(baseline, calibratedRate)
  const best = Math.max(...scores.map(paid))
  const headroom = regular * Math.max(0, best - base)
  const channelDrop = Math.max(0, mixValue(baseline, paid) - base)
  // pressure() doubles the noise-adjusted miss before applying its cap
  // and gradual release. Use the same retained evidence on model replay.
  const signalRate = correction.extra / 2
  const adaptive = { ceilingBps, signalRate, channelDrop, headroom }
  if (!ceilingBps || baselineNet <= 0 || headroom <= epsilon) return { maxLossBps: 0, adaptive }

  // Only the part of the uncorrected mix exposed to a confirmed miss
  // can justify opening the budget. This does not force spending it.
  const shock = correction.shock
  if (shock && mixValue(baseline, (s) => Number(s.id === shock.action)) > epsilon)
    return { maxLossBps: ceilingBps, adaptive: { ...adaptive, shock } }

  const gap = Math.max(0, floor - (regular * base + probeRate * probeMean))
  // A miss alone (e.g. after cold start) unlocks only 1–3%. A projected
  // shortfall of 2% of the floor, or a large supported channel error
  // alongside a miss, opens the full configured budget.
  const pressure = Math.min(1, signalRate / 0.01)
  const normal = Math.min(ceilingBps, 100 + 200 * pressure)
  const risk = Math.min(
    1,
    Math.max(gap / (0.02 * floor), Math.min(1, 2 * pressure) * Math.min(1, channelDrop / (0.1 * floor))),
  )
  let bps = Math.round(normal + risk * (ceilingBps - normal))
  // Price the cheapest mix to protect the original floor before trimming
  // the extra buffer. Always include the unchanged probe traffic.
  if (gap > epsilon && bps < ceilingBps) {
    const target = Math.min(best, (floor - probeRate * probeMean) / regular)
    const cost = baselineNet - projected(bestEdge(scores, target, paid, net))
    bps = Math.max(bps, Math.ceil((cost / baselineNet) * 10000))
  }
  return { maxLossBps: Math.min(ceilingBps, bps), adaptive }
}

function limitLoss(
  scores: Score[],
  baseline: Edge,
  full: Edge,
  target: number,
  probeRate: number,
  probeMean: number,
  ceilingBps: number,
  dynamic?: { floor: number; reserve: number; correction: PayAdjustment },
  explorationNet?: number,
) {
  const regular = 1 - probeRate
  const probeNet =
    explorationNet ?? (probeRate ? scores.reduce((sum, s) => sum + net(s), 0) / scores.length : 0)
  const projected = (edge: Edge) => regular * mixValue(edge, net) + probeRate * probeNet
  const baselineNetCents = projected(baseline)
  const limits = dynamic
    ? adaptiveLimit(
        scores,
        baseline,
        baselineNetCents,
        projected,
        probeRate,
        probeMean,
        ceilingBps,
        dynamic.floor,
        dynamic.correction,
      )
    : { maxLossBps: ceilingBps }
  // A non-positive baseline must not become more negative.
  const budget = (Math.max(0, baselineNetCents) * limits.maxLossBps) / 10000
  const minimumNetCents = baselineNetCents - budget
  const unlimitedNetCents = projected(full)
  let edge = full
  let status: CorrectionLimit['status'] = 'within'
  if (unlimitedNetCents + epsilon < minimumNetCents) {
    // First check if any mixture can fund the full protection, including
    // its safety buffer. If not, maximize pay rate within the net floor.
    const alternative = bestEdge(scores, target, paid, net)
    if (projected(alternative) + epsilon >= minimumNetCents) {
      edge = alternative
      status = 'substitute'
    } else {
      const netFloor = mixValue(baseline, net) - budget / regular
      const best = bestEdge(scores, netFloor, net, paid)
      // Keep the same roll orientation as the uncapped paid-rate split.
      edge = best.share ? { high: best.low, low: best.high, share: 1 - best.share } : best
      status = 'reduced'
    }
  }
  const lossLimit: CorrectionLimit = {
    ...limits,
    baselineNetCents,
    minimumNetCents,
    unlimitedNetCents,
    planNetCents: projected(edge),
    requestedRate: regular * target + probeRate * probeMean,
    status,
  }
  // Keep the fast plan's pricing, probes and budget. Once its shortfall
  // has been repaid, only the remaining extra margin is negotiable.
  const adaptive = lossLimit.adaptive
  const recovery = dynamic?.correction.recovery
  if (
    dynamic &&
    recovery &&
    adaptive &&
    !dynamic.correction.shock &&
    dynamic.correction.mode === 'release' &&
    baselineNetCents > 0 &&
    lossLimit.planNetCents + epsilon < baselineNetCents &&
    mixValue(baseline, (s) => Number(s.id === recovery.action)) > epsilon
  ) {
    const beforeRate = regular * mixValue(edge, paid) + probeRate * probeMean
    const minimum = Math.max(
      dynamic.floor + Math.max(dynamic.reserve, recovery.dailyReserve),
      beforeRate - Math.min(recovery.allowance, dynamic.correction.extra),
    )
    const reduceMargin = (needed: number, rate: number, minimumGain = 0) => {
      if (needed + epsilon >= rate) return false
      const cheaper = bestEdge(scores, (needed - probeRate * probeMean) / regular, paid, net)
      const after = projected(cheaper)
      if (after > lossLimit.planNetCents + minimumGain + epsilon) {
        adaptive.saving ??= {
          action: recovery.action,
          surplusRate: recovery.surplusRate,
          beforeRate,
          beforeNetCents: lossLimit.planNetCents,
        }
        lossLimit.planNetCents = after
        edge = cheaper
        return true
      }
      return false
    }
    reduceMargin(minimum, beforeRate)
    // Price both steps on the very same calibrated scores. Their combined
    // release is bounded by the single surplus budget, including probes.
    const startRate = regular * mixValue(edge, paid) + probeRate * probeMean
    const control = dynamic.correction.costControl
    if (control && lossLimit.planNetCents + epsilon < baselineNetCents) {
      const rate = startRate
      const netBefore = lossLimit.planNetCents
      const required = Math.max(
        dynamic.floor + dynamic.reserve,
        beforeRate - recovery.allowance,
        rate - control.credit,
      )
      if (reduceMargin(required, rate))
        adaptive.control = { ...control, beforeRate: rate, beforeNetCents: netBefore }
    }
    const recent = dynamic.correction.recentCost
    if (recent && lossLimit.planNetCents + epsilon < baselineNetCents * (1 - recent.targetRate)) {
      const rate = regular * mixValue(edge, paid) + probeRate * probeMean
      const netBefore = lossLimit.planNetCents
      // The short and weekly credits overlap. Both are measured from the
      // same plan; never add two estimates of the same forecast decline.
      const required = Math.max(
        dynamic.floor + dynamic.reserve,
        beforeRate - recovery.allowance,
        startRate - recent.credit,
      )
      // Skip the second adjustment when the plan's cost has already
      // fallen by at least as much as this release could save.
      const priorLoss = baselineNetCents * recent.lossRate
      const decline = Math.max(0, priorLoss - (baselineNetCents - netBefore))
      if (reduceMargin(required, rate, decline))
        adaptive.recentSaving = { ...recent, beforeRate: rate, beforeNetCents: netBefore }
    }
  }
  return { edge, lossLimit }
}

export function optimizeMix(
  scores: Score[],
  netAction: string,
  guard: PayGuard,
  roll: number,
  probeRate = 0,
  adjustment?: PayAdjustment,
  exploration?: { arms: Score[]; shares?: Record<string, number>; leader: Score },
): { action: string; payPlan: PayPlan } {
  const leader = exploration?.leader ?? scores.reduce((a, b) => (paid(a) >= paid(b) ? a : b))
  const referenceRate = guard.referenceBps === undefined ? paid(leader) : guard.referenceBps / 10000
  const floorRate = Math.max(0, referenceRate - guard.maxDropBps / 10000)
  const correction =
    guard.autoCorrect &&
    floorRate > 0 &&
    adjustment &&
    (adjustment.extra > 0 || (exploration?.arms ?? scores).some((s) => adjustment.discounts[s.id] > 0))
      ? adjustment
      : undefined
  const calibratedRate = (s: Score) => Math.max(0, paid(s) - (correction?.discounts[s.id] ?? 0))
  const calibrated = correction ? scores.map((s) => ({ ...s, payRate: calibratedRate(s) })) : scores
  // The audit distribution can include held-out actions which cannot
  // compete for ordinary traffic. Price exactly this same distribution
  // on both sides of the correction budget.
  const average = (metric: Metric) =>
    exploration?.arms.reduce(
      (sum, s, _, arms) => sum + metric(s) * (exploration.shares?.[s.id] ?? 1 / arms.length),
      0,
    )
  if (probeRate === 1) {
    const planRate =
      average(calibratedRate) ?? calibrated.reduce((v, s) => v + paid(s), 0) / calibrated.length
    return {
      action: netAction,
      payPlan: {
        referenceRate,
        floorRate,
        netAction,
        reserve: 0,
        planRate,
        probeRate,
        mix: [],
        infeasible: planRate + epsilon < floorRate,
        ...(correction && { correction }),
      },
    }
  }
  const se = leader.paySE ?? 0
  const full = selectPayEdge(
    calibrated,
    netAction,
    floorRate,
    se,
    probeRate,
    correction?.extra ?? 0,
    average(calibratedRate),
  )
  const { probeMean, reserve, target } = full
  let edge = full.edge
  let lossLimit: CorrectionLimit | undefined
  if (correction && guard.maxCorrectionLossBps != null) {
    // V2.0.2 counterfactual: same posterior, candidates, draw and probes.
    const baseline = selectPayEdge(scores, netAction, floorRate, se, probeRate, 0, average(paid))
    const capped = limitLoss(
      calibrated,
      baseline.edge,
      edge,
      target,
      probeRate,
      probeMean,
      guard.maxCorrectionLossBps,
      guard.adaptiveCorrectionLimit ? { floor: floorRate, reserve, correction } : undefined,
      average(net),
    )
    edge = capped.edge
    lossLimit = capped.lossLimit
  }
  const { high, low, share } = edge
  const planRate = (1 - probeRate) * mixValue(edge, paid) + probeRate * probeMean
  return {
    action: roll < share ? low.id : high.id,
    payPlan: {
      netAction,
      ...(correction && { correction }),
      ...(lossLimit && { lossLimit }),
      referenceRate,
      floorRate,
      reserve,
      planRate,
      probeRate,
      infeasible: planRate + epsilon < floorRate,
      mix: share
        ? [
            { id: high.id, share: 1 - share },
            { id: low.id, share },
          ]
        : [{ id: high.id, share: 1 }],
    },
  }
}

// Compare realized outcomes with the targets frozen at assignment time.
// Confirmed execution failures are zero payments per assignment. Neither
// pending nor disputed orders constitute evidence of a missed target.
export function paySummary(guard: PayGuard, rows: Decision[]) {
  let cold = 0,
    blocked = 0,
    pending = 0,
    planned = 0,
    changed = 0,
    infeasible = 0,
    mixed = 0,
    correcting = 0,
    adaptiveCount = 0,
    shockCount = 0,
    savingCount = 0,
    controlCount = 0,
    controlledCents = 0,
    recentSavingCount = 0,
    recentSavedCents = 0,
    savedAfterRecoveryCents = 0,
    totalLimitBps = 0,
    minLimitBps = 10000,
    maxLimitBps = 0,
    substituted = 0,
    reduced = 0,
    limitedBelowFloor = 0,
    positiveBase = 0,
    estimatedLossCents = 0,
    retainedCents = 0,
    probes = 0,
    eligible = 0,
    success = 0,
    floor = 0,
    expected = 0
  for (const d of rows) {
    const e = d.eval,
      plan = e.payPlan
    if (e.arm && e.arm !== 'ai') continue
    if (e.blocked) {
      blocked++
      continue
    }
    if (e.probe) probes++
    if (plan) {
      planned++
      if (plan.correction) correcting++
      const limit = plan.lossLimit
      if (limit) {
        if (limit.adaptive) {
          adaptiveCount++
          if (limit.adaptive.shock) shockCount++
          const recent = limit.adaptive.recentSaving
          if (recent) {
            recentSavingCount++
            recentSavedCents += limit.planNetCents - recent.beforeNetCents
          }
          if (limit.adaptive.control) {
            controlCount++
            controlledCents +=
              (recent?.beforeNetCents ?? limit.planNetCents) - limit.adaptive.control.beforeNetCents
          }
          if (limit.adaptive.saving) {
            savingCount++
            savedAfterRecoveryCents += limit.planNetCents - limit.adaptive.saving.beforeNetCents
          }
          totalLimitBps += limit.maxLossBps
          minLimitBps = Math.min(minLimitBps, limit.maxLossBps)
          maxLimitBps = Math.max(maxLimitBps, limit.maxLossBps)
        }
        if (limit.status === 'substitute') substituted++
        if (limit.status === 'reduced') {
          reduced++
          if (plan.infeasible && limit.requestedRate + epsilon >= plan.floorRate) limitedBelowFloor++
        }
        positiveBase += Math.max(0, limit.baselineNetCents)
        estimatedLossCents += Math.max(0, limit.baselineNetCents - limit.planNetCents)
        retainedCents += Math.max(0, limit.planNetCents - limit.unlimitedNetCents)
      }
      expected += plan.planRate
      if (plan.infeasible) infeasible++
      if (plan.mix.length > 1) mixed++
      if (!e.probe && !e.uplift?.exploring && plan.netAction !== e.action) changed++
    } else cold++
    const outcome = paymentOutcome(d)
    if (outcome == null) {
      pending++
      continue
    }
    const target = assignmentFloor(d, guard)
    if (target === undefined) continue
    eligible++
    success += outcome
    floor += target
  }
  return {
    cold,
    blocked,
    pending,
    planned,
    changed,
    infeasible,
    mixed,
    correcting,
    adaptiveCount,
    shockCount,
    savingCount,
    controlCount,
    controlledCents,
    recentSavingCount,
    recentSavedCents,
    savedAfterRecoveryCents,
    averageLimitBps: adaptiveCount ? totalLimitBps / adaptiveCount : 0,
    minLimitBps: adaptiveCount ? minLimitBps : 0,
    maxLimitBps,
    substituted,
    reduced,
    limitedBelowFloor,
    estimatedLossCents,
    retainedCents,
    estimatedLossRate: positiveBase ? estimatedLossCents / positiveBase : null,
    probes,
    eligible,
    success,
    expected: planned ? expected / planned : null,
    actual: eligible ? success / eligible : null,
    floor: eligible ? floor / eligible : null,
    gap: eligible ? (success - floor) / eligible : null,
  }
}
