import {
  converted,
  day,
  failedExecution,
  hour,
  isEffective,
  modelWindow,
  reward,
  type Decision,
  type PayGuard,
  type CorrectionLimit,
  type PayAdjustment,
  type PayShock,
  type PayCorrection,
  type Policy,
  type Binding,
} from './domain'

export const correctionLimits = { minSamples: 500, coverageRequired: 0.98, maxExtra: 0.02 } as const
const { minSamples, coverageRequired, maxExtra } = correctionLimits

// A cohort is indexed by the decision day in UTC+8, never the receipt day.
export const cohortStart = (at: number) => Math.floor((at + 8 * hour) / day) * day - 8 * hour
type Evidence = { n: number; paid: number; expected: number; variance: number }
const empty = (): Evidence => ({ n: 0, paid: 0, expected: 0, variance: 0 })
export function newCohort(at: number) {
  const start = cohortStart(at)
  return {
    start,
    ready: start + day,
    total: 0,
    priced: 0,
    constrained: 0,
    lossCents: 0,
    positiveBaseCents: 0,
    ...empty(),
    actions: {} as Record<string, Evidence>,
  }
}
type Cohort = ReturnType<typeof newCohort>
function observe(e: Evidence, actual: number, expected: number) {
  e.n++
  e.paid += actual
  e.expected += expected
  e.variance += expected * (1 - expected)
}
export function addOutcome(
  c: Cohort,
  floor: number,
  paid: number | undefined,
  action: string,
  prediction?: number,
  limit?: CorrectionLimit,
) {
  c.total++
  if (paid === undefined) return
  observe(c, paid, floor)
  if (limit?.adaptive) {
    if (limit.baselineNetCents > 0) {
      c.priced++
      if (limit.status === 'reduced') c.constrained++
    }
    c.lossCents += Math.max(0, limit.baselineNetCents - limit.planNetCents)
    c.positiveBaseCents += Math.max(0, limit.baselineNetCents)
  }
  // Compare the selected arm's forecast to its own outcome, including probes.
  // Do not compare an individual arm with the planned traffic mix.
  if (prediction !== undefined) observe((c.actions[action] ??= empty()), paid, prediction)
}

export function assignmentFloor(d: Decision, guard: PayGuard) {
  if (!isEffective(d) || d.eval.blocked) return
  if (d.eval.payPlan) return d.eval.payPlan.floorRate
  if (guard.referenceBps != null) return (guard.referenceBps - guard.maxDropBps) / 10000
}
export function paymentOutcome(d: Decision) {
  if (failedExecution(d)) return 0
  if (d.gaps.length || d.conflict || reward(d) == null) return
  return Number(converted(d))
}

function aggregate(rows: Evidence[]) {
  const sum = empty()
  for (const r of rows) {
    sum.n += r.n
    sum.paid += r.paid
    sum.expected += r.expected
    sum.variance += r.variance
  }
  return sum
}

// Ignore noise inside the dead band. A single bad day needs stronger
// evidence than a persistent shortfall. Missing outcomes never count as zero.
function excess(e: Evidence, z: number) {
  if (e.n < minSamples) return 0
  return Math.max(0, (e.expected - e.paid - z * Math.sqrt(e.variance)) / e.n)
}
function pressure(rows: Cohort[]) {
  const last = rows.at(-1)
  if (!last) return 0
  const slow = rows.filter((r) => r.start > last.start - 7 * day)
  const pair = slow.filter((r) => r.start >= last.start - day)
  const value = Math.max(
    excess(last, 1.65),
    pair.length === 2 ? excess(aggregate(pair), 1) : 0,
    slow.length >= 3 ? excess(aggregate(slow), 0.5) : 0,
  )
  return value < 0.0005 ? 0 : Math.min(maxExtra, 2 * value)
}

// A missed target alone is common during cold start. Check the latest
// mature day's forecast residual against both sampling noise and the
// preceding three days on the same route, before blending days together.
function abruptMiss(recent: Cohort[], latest: Cohort): PayShock | undefined {
  if (excess(latest, 1.65) < 0.0005) return
  const previous = recent.filter((c) => c.start < latest.start && c.start >= latest.start - 3 * day)
  const missed = latest.expected - latest.paid
  let largest = 0
  let shock: PayShock | undefined
  for (const [action, e] of Object.entries(latest.actions)) {
    if (e.n < 200 || e.n < latest.n * 0.1) continue
    const error = e.expected - e.paid
    if (error <= largest || error < missed * 0.4 || error <= 2.5 * Math.sqrt(e.variance)) continue
    const prior = aggregate(previous.map((c) => c.actions[action]).filter(Boolean))
    if (prior.n < minSamples) continue
    const overstatement = error / e.n
    const increase = overstatement - (prior.expected - prior.paid) / prior.n
    const se = Math.sqrt(e.variance / e.n ** 2 + prior.variance / prior.n ** 2)
    if (increase <= 2 * se) continue
    shock = { action, gap: missed / latest.n, overstatement }
    largest = error
  }
  return shock
}

// Replay only mature facts: a revision can revoke a prior shock or a
// recovery. Never pay off a shortfall with pre-shock conversions.
function recoveryBudget(rows: Cohort[]) {
  const latest = rows.at(-1)!
  for (let i = rows.length - 1; i >= 0; i--) {
    const c = rows[i]
    const age = rows.length - 1 - i
    if (age >= 7 || latest.start - c.start !== age * day || c.n < minSamples) return
    if (age < 2 && c.paid + 1e-8 < c.expected) return
    if (age < 2 || c.paid >= c.expected) continue
    const shock = abruptMiss(rows.slice(0, i), c)
    if (!shock) continue
    const period = rows.slice(i)
    const sum = aggregate(period)
    const surplus = sum.paid - sum.expected
    if (surplus <= 1e-8) return
    // Retain at least half of the observed surplus for a day of similar
    // volume, and never remove more than half a percentage point.
    const volume = Math.max(latest.n, sum.n / period.length)
    return {
      action: shock.action,
      surplusRate: surplus / sum.n,
      allowance: Math.min(0.005, surplus / (2 * volume)),
      // Keep a full day of sampling uncertainty even when the model's
      // posterior standard error has become small after many rounds.
      dailyReserve: Math.sqrt(latest.variance) / latest.n,
    }
  }
}

// Use frozen prices on settled decisions only. A soft target controls
// how much excess margin may be released, never the hard spending cap.
function costControl(
  recent: Cohort[],
  recovery: NonNullable<PayAdjustment['recovery']>,
  discount: number,
  ceilingBps: number,
  useRecentCost: boolean,
) {
  if (!ceilingBps || !discount) return
  const latest = recent.at(-1)!
  const last = latest.actions[recovery.action]
  if (!last || last.n < minSamples) return
  const calibration = recent.filter((c) => c.start >= latest.start - 2 * day)
  if (calibration.length !== 3) return
  const prior = aggregate(calibration.map((c) => c.actions[recovery.action]).filter(Boolean))
  // Part of the 3-day residual can be stale as the model learns.
  // Compare like-for-like channel means, not an individual user to a cohort.
  const absorbed = (prior.expected - (prior.n * last.expected) / last.n) / (prior.n + 100)
  if (absorbed <= 0) return
  const base = recent.reduce((s, c) => s + c.positiveBaseCents, 0)
  if (!base) return
  const ceiling = ceilingBps / 10000
  const targetRate = 0.6 * ceiling
  function signal(lossRate: number, scale = 0.5) {
    if (lossRate <= targetRate) return
    const pressure = Math.min(1, (lossRate - targetRate) / (ceiling - targetRate))
    const credit = Math.min(absorbed, discount / 2, pressure * recovery.dailyReserve * scale)
    if (credit > 0) return { lossRate, targetRate, credit }
  }
  const costControl = signal(recent.reduce((s, c) => s + c.lossCents, 0) / base)
  // A rolling week can include cheap days before the shock. Require
  // sustained high spending on both recovered days, not one outlier.
  if (useRecentCost) {
    const pair = calibration.slice(-2)
    // If the cap was already binding for most decisions on both days,
    // high spend alone is not evidence of spare protection.
    const funded = pair.filter((c) => 2 * c.constrained < c.priced).length
    if (
      funded &&
      pair.every((c) => c.priced >= minSamples && c.lossCents > targetRate * c.positiveBaseCents)
    ) {
      const recentCost = signal(
        (pair[0].lossCents + pair[1].lossCents) /
          (pair[0].positiveBaseCents + pair[1].positiveBaseCents),
        funded / 2,
      )
      if (recentCost && recentCost.credit > (costControl?.credit ?? 0))
        return { costControl, recentCost }
    }
  }
  return { costControl }
}

// Recalculate from the latest revisions, without incrementing a counter
// when the same batch is ingested twice. Input days are in chronological order.
export function correctionFromDays(
  days: Cohort[],
  now: number,
  fast = false,
  trimAfterRecovery = fast,
  ceilingBps?: number,
  useRecentCost = true,
): PayCorrection | undefined {
  const closed = days.filter((c) => c.ready <= now && c.total > 0)
  const latest = closed.at(-1)
  if (!latest) return
  const expires = latest.ready + 3 * day
  if (now >= expires) return
  const rows = closed.filter(
    (c) => c.start > latest.start - 13 * day && c.n >= coverageRequired * c.total,
  )
  const recent = rows.filter((c) => c.start > latest.start - 7 * day)
  const sum = aggregate(recent)
  const base = {
    through: latest.start,
    expires,
    n: sum.n,
    paid: sum.paid,
    floor: sum.n ? sum.expected / sum.n : 0,
    coverage: latest.n / latest.total,
    latestRate: latest.n ? latest.paid / latest.n : null,
    latestFloor: latest.n ? latest.expected / latest.n : null,
  }
  if (base.coverage < coverageRequired) return { ...base, status: 'incomplete' }
  if (sum.n < minSamples) return { ...base, status: 'insufficient' }
  // Replay up to seven daily signals, each with seven days of history.
  // Ease the extra margin over three days. A persistent forecast error
  // can outlive the margin, so don't drop its calibration at the same time.
  const release = [1, 0.8, 0.6, 0.35]
  let extra = 0,
    triggered = false,
    current = 0
  for (let i = rows.length - 1; i >= 0; i--) {
    const age = (latest.start - rows[i].start) / day
    if (age >= 7) break
    const signal = pressure(rows.slice(0, i + 1))
    if (age === 0) current = signal
    if (!signal) continue
    triggered = true
    extra = Math.max(extra, signal * (release[age] ?? 0))
  }
  if (!triggered) return { ...base, status: 'stable' }
  const mode = current > 0 && current >= extra ? 'tighten' : 'release'
  // A stale, formerly strong route can already be receiving all traffic.
  // During a miss, discount only supported overestimates, never lower the
  // original benchmark or give a speculative bonus to a sparse alternative.
  const discounts: Record<string, number> = {}
  const shock = fast ? abruptMiss(recent, latest) : undefined
  const calibration = recent.filter((r) => r.start >= latest.start - 2 * day)
  for (const id of new Set(calibration.flatMap((c) => Object.keys(c.actions)))) {
    // Reprice the affected route using the newest evidence. Keep the
    // same shrinkage, noise allowance and cap as ordinary calibration.
    const e =
      shock?.action === id
        ? latest.actions[id]
        : aggregate(calibration.map((c) => c.actions[id]).filter(Boolean))
    if (e.n < 200) continue
    const error = e.expected - e.paid
    const noise = Math.sqrt(e.variance)
    // Once the buffer is gone, keep only large, well-supported residuals.
    if (!extra && (e.n < minSamples || error <= 2 * noise)) continue
    const over = (error - 0.8 * noise) / (e.n + 100)
    if (over > 0) discounts[id] = Math.min(0.08, over)
  }
  if (!extra && !Object.keys(discounts).length) return { ...base, status: 'stable' }
  const recovery =
    fast && trimAfterRecovery && !current && !shock && (extra > 0 || ceilingBps)
      ? recoveryBudget(rows)
      : undefined
  const { costControl: control, recentCost } =
    (recovery && ceilingBps
      ? costControl(recent, recovery, discounts[recovery.action], ceilingBps, useRecentCost)
      : undefined) ?? {}
  return {
    ...base,
    status: mode,
    adjustment: {
      mode,
      extra,
      discounts,
      ...(shock && { shock }),
      ...((extra || control || recentCost) && recovery && { recovery }),
      ...(recentCost && { recentCost }),
      ...(control && { costControl: control }),
    },
  }
}

export function rebuildCorrection(p: Policy, rounds: { b: Binding; rows: Decision[] }[], now: number) {
  const guard = p.revenue?.payGuard
  if (!guard?.autoCorrect) return
  const buckets = new Map<number, Cohort>()
  const window = modelWindow(p) * hour
  for (let i = rounds.length - 1; i >= 0; i--) {
    const { b, rows } = rounds[i]
    const old = b.config.revenue?.payGuard
    if (
      !old?.autoCorrect ||
      old.referenceBps !== guard.referenceBps ||
      old.maxDropBps !== guard.maxDropBps
    )
      break
    const comparable =
      old.adaptiveCorrectionLimit && old.maxCorrectionLossBps === guard.maxCorrectionLossBps
    for (const d of rows) {
      const floor = assignmentFloor(d, guard)
      if (floor == null) continue
      const start = cohortStart(d.at)
      let c = buckets.get(start)
      if (!c) {
        c = newCohort(d.at)
        buckets.set(start, c)
      }
      c.ready = Math.max(c.ready, d.at + window, d.end)
      const e = d.eval
      const plan = e.payPlan?.partial ? undefined : e.payPlan
      addOutcome(
        c,
        floor,
        paymentOutcome(d),
        e.action,
        plan ? e.scores.find((s) => s.id === e.action)?.payRate : undefined,
        comparable ? plan?.lossLimit : undefined,
      )
    }
  }
  const dynamic = guard.adaptiveCorrectionLimit === true
  return correctionFromDays(
    [...buckets.values()].sort((a, b) => a.start - b.start),
    now,
    dynamic,
    dynamic,
    guard.maxCorrectionLossBps,
  )
}
