import { optimizeMix } from './pay-guard'
import { fitUplift, selectUplift } from './uplift'
import { costFor, pricing } from './profit'
import { emptyUsage, ruleExclusions, rulesActive, type Usage } from './constraints'
import { touchCell, touchVector } from './multitouch'
import {
  check,
  example,
  inputFeatures,
  type Policy,
  type PaidCosts,
  type Row,
  type Evaluation,
  type Model,
  type Params,
  type Algorithm,
  type Encoding,
  type TouchContext,
} from './domain'

export function random(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
function normal(r: Rng) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())
}
// Marsaglia–Tsang for shape >= 1 (our Beta prior is uniform).
function gamma(shape: number, r: Rng) {
  const d = shape - 1 / 3,
    c = 1 / Math.sqrt(9 * d)
  while (true) {
    const x = normal(r),
      v = (1 + c * x) ** 3
    if (v > 0 && Math.log(r()) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v
  }
}
export function thompsonDraw(a: number, b: number, r: Rng) {
  const u = gamma(a, r)
  return u / (u + gamma(b, r))
}
// A pooled payer stabilizes sparse arms. The simulator can reuse these
// posterior parameters for decisions that share an immutable model.
export function ticketPosterior(
  a: number,
  b: number,
  squares: number,
  spend: NonNullable<Model['spend']>,
) {
  const mass = a + b - 1
  const mean = (a - 1 + spend.mean) / mass
  const dispersion = Math.max(0, (squares + spend.second) / mass - mean ** 2)
  return { mean, sd: Math.sqrt(dispersion / mass) }
}
export function ticketDraw(mean: number, sd: number, r: Rng) {
  return Math.min(1, Math.max(0, mean + normal(r) * sd))
}
function sigmoid(a: number) {
  return 1 / (1 + Math.exp(-a))
}
export function eligible(condition: string, row: Row) {
  return !condition || [true, 'true', 1, '1'].includes(row[condition] as string)
}
export type Observation = {
  sourceWeight?: number
  deductedCents?: number
  controlDeductions?: Record<string, number>
  thirtyNetCents?: number
  controlThirty?: Record<string, number>
  controls?: Record<string, number>
  controlFuture?: Record<string, number>
  at?: number
  donor?: boolean
  // Settled net after the short attribution window up to day 90. Missing is censored.
  futureNetCents?: number
  uplift?: Evaluation['uplift']
  paidCosts?: PaidCosts
  touch?: TouchContext
  action: string
  features: Row
  value: number
  fold: boolean
  weight?: number
}
export type GlobalPrior = Pick<Observation, 'action' | 'value' | 'weight' | 'paidCosts'>
const mass = (rows: Observation[]) => rows.reduce((sum, r) => sum + (r.weight ?? 1), 0)

// With unit weights, skip floor(n * fraction) observations from the specified
// end, including at exact integer boundaries (the V1.1 trimming convention).
function weightedTail(sorted: { n: number; weight: number }[], skip: number, reverse = false) {
  let seen = 0
  for (let i = 0; i < sorted.length; i++) {
    const sample = sorted[reverse ? sorted.length - 1 - i : i]
    seen += sample.weight
    if (seen > skip) return sample.n
  }
  throw Error('INVALID_QUANTILE')
}

// Validation limits are not distribution estimates. Fit on observed, eligible
// training rows only. Legacy snapshots without an encoding still use n / max.
function fitEncoding(p: Policy, rows: Observation[]): Encoding {
  const scales: Encoding['scales'] = {}
  for (const f of p.features) {
    if (f.type !== 'number' || f.eligibilityOnly) continue
    const values = []
    let total = 0
    for (const { features, weight = 1 } of rows) {
      const n = features[f.name]
      if (typeof n !== 'number' || !Number.isFinite(n)) continue
      values.push({ n, weight })
      total += weight
    }
    if (total < 20) continue
    values.sort((a, b) => a.n - b.n)
    const lo = weightedTail(values, total * 0.01)
    const hi = weightedTail(values, total * 0.01, true)
    // Keep well-scaled bounded fields (e.g. membership progress) unchanged.
    if (hi <= lo || hi >= f.max / 2) continue
    // Compress a long right tail, but preserve spacing for a uniform count.
    const median = weightedTail(values, total / 2)
    const log = hi >= 10 && hi - median > 2 * (median - lo)
    scales[f.name] = { low: log ? Math.log1p(lo) : lo, high: log ? Math.log1p(hi) : hi, log }
  }
  return { version: 1, scales }
}

export function transform(p: Policy, row: Row, encoding?: Encoding) {
  const x = [1],
    features: Row = {}
  for (const f of inputFeatures(p)) {
    const v = row[f.name],
      missing = v == null || v === ''
    check(!missing || !f.required, 'FEATURE_MISSING', f.name)
    if (f.type === 'number') {
      const n = missing ? 0 : Number(v)
      check(
        (missing || typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) &&
          Number.isFinite(n) &&
          n >= 0 &&
          n <= f.max,
        'NUMBER_RANGE',
        f.name,
      )
      if (!missing && f.name === 'inactive_days' && p.rules?.audience.some((c) => c.field === f.name))
        check(Number.isInteger(n), 'NUMBER_RANGE', f.name)
      if (!f.eligibilityOnly) {
        const scale = encoding?.scales[f.name]
        if (!scale || missing) x.push(n / f.max)
        else {
          const t = ((scale.log ? Math.log1p(n) : n) - scale.low) / (scale.high - scale.low)
          // Center around the midpoint to reduce coupling with the intercept.
          x.push(Math.max(0, Math.min(1, t)) - 0.5)
        }
      }
      features[f.name] = missing ? null : n
    } else if (f.type === 'enum') {
      check(
        missing || (typeof v === 'string' && (f.eligibilityOnly || f.values.includes(v))),
        'ENUM_INVALID',
        f.name,
      )
      if (!f.eligibilityOnly) x.push(...f.values.map((s) => Number(!missing && s === String(v))))
      features[f.name] = missing ? null : v
    } else {
      check(
        missing || [true, false, 'true', 'false', '1', '0', 1, 0].includes(v as string),
        'BOOLEAN_INVALID',
        f.name,
      )
      const b = eligible(f.name, row)
      if (!f.eligibilityOnly) x.push(+b)
      features[f.name] = missing ? null : b
    }
    if (!f.required && !f.eligibilityOnly) x.push(+missing)
  }
  return { x: p.algorithm === 'thompson' ? [] : x, features }
}
export function candidates(p: Policy, row: Row, usage: Usage = emptyUsage(), encoding?: Encoding) {
  const { x, features } = transform(p, row, encoding)
  const excluded = ruleExclusions(p, features, usage)
  for (const a of p.experiment?.optimization?.intelligence?.program?.bank ?? [])
    if (a.stock === 0 || usage.depleted?.includes(a.incentive)) excluded[a.action] = '激励库存不足'
  const actions = p.actions.filter((a) => {
    if (excluded[a.id]) return false
    if (eligible(a.condition, features)) return true
    excluded[a.id] = a.condition + (features[a.condition] === null ? ' 缺失' : ' 未授权')
    return false
  })
  if (p.audienceSync && actions.length > 1)
    return { x, features, excluded, actions: actions.filter((a) => a.id !== 'no_action') }
  check(actions.length, 'NO_ELIGIBLE_ACTION')
  return { x, features, excluded, actions }
}
export function choose(
  p: Policy,
  row: Row,
  model: Pick<
    Model,
    | 'id'
    | 'params'
    | 'coldStart'
    | 'conversionUplift'
    | 'valueModel'
    | 'encoding'
    | 'reliability'
    | 'sendRates'
    | 'hourly'
    | 'touchStats'
    | 'spend'
    | 'paidCosts'
    | 'payCorrection'
    | 'uplift'
  >,
  seed: number,
  usage: Usage = emptyUsage(),
  touch?: TouchContext,
  at?: number,
): Evaluation {
  check(p.algorithm !== 'llm', 'LLM_REQUIRED')
  const { x: base, features, excluded, actions } = candidates(p, row, usage, model.encoding),
    x = p.algorithm === 'contextual' && p.multiTouch ? base.concat(touchVector(p, touch)) : base,
    r = random(seed)
  const guard = p.revenue?.payGuard
  const correction =
    guard?.autoCorrect && model.payCorrection && (at == null || at < model.payCorrection.expires)
      ? model.payCorrection.adjustment
      : undefined
  if (p.revenue?.uplift) {
    return {
      ...selectUplift(
        p,
        features,
        actions.map((a) => a.id),
        model.uplift,
        r,
        correction,
        {
          touch,
          reliability: model.reliability,
          sendRates: model.sendRates,
          hourly: model.hourly,
          at,
          usage,
        },
      ),
      ...(p.multiTouch && touch ? { touch } : {}),
      ...((rulesActive(p.rules) || usage.shared) && { usage }),
      excluded,
      x,
      features,
      model: model.id,
      seed,
    }
  }
  // Counts, recency and last channel describe the same history. The diagonal
  // approximation would otherwise sum independent variances for every proxy.
  // Average their draw variances, leaving the learned logit and user features intact.
  const touchNoise =
    x === base ? 1 : 1 / Math.sqrt(Math.max(1, x.slice(base.length).filter(Boolean).length))
  function estimate(
    id: string,
    head: Pick<Model, 'params' | 'touchStats'>,
    r: Rng,
    spend?: Model['spend'],
  ) {
    const m = head.params[id]
    const variance = spend ? Math.max(0, spend.second - spend.mean ** 2) : 0
    // Uniform ticket sizes should leave the probability ranking unchanged.
    if (spend && (variance <= 1e-12 * spend.second || (!m && p.algorithm === 'contextual')))
      return { mean: spend.mean, draw: spend.mean }
    let mean: number, draw: number
    if (p.algorithm === 'thompson') {
      let a = 1 + (m?.s ?? 0),
        b = 1 + (m?.f ?? 0)
      const key = touchCell(p, id, touch)
      const cell = key && head.touchStats?.[key]
      let squares = spend?.squares[id] ?? 0
      if (cell) {
        // Borrow at most 32 observations from the other contexts of this arm.
        const s = Math.max(0, a - 1 - cell.s),
          f = Math.max(0, b - 1 - cell.f)
        const share = 32 / Math.max(32, s + f)
        a = 1 + cell.s + s * share
        b = 1 + cell.f + f * share
        if (spend && key) {
          const local = spend.squares[key] ?? 0
          squares = local + (squares - local) * share
        }
      }
      if (spend) {
        const ticket = ticketPosterior(a, b, squares, spend)
        mean = ticket.mean
        draw = ticketDraw(mean, ticket.sd, r)
      } else {
        mean = a / (a + b)
        draw = thompsonDraw(a, b, r)
      }
    } else if (p.algorithm === 'contextual') {
      check(!m || m.w.length === x.length, 'MODEL_INCOMPATIBLE')
      mean = sigmoid(x.reduce((v, n, i) => v + n * (m?.w[i] ?? 0), 0))
      // No history means a zero suffix. Preserve the original random stream.
      const drawVector = touch?.count ? x : base
      const scale = spend ? Math.sqrt(Math.min(1, variance / (spend.mean * (1 - spend.mean)))) : 1
      draw = sigmoid(
        drawVector.reduce((v, n, i) => {
          const sd = (m?.sd[i] ?? 1) * (i < base.length ? 1 : touchNoise) * scale
          return v + n * ((m?.w[i] ?? 0) + normal(r) * sd)
        }, 0),
      )
    } else return { mean: null, draw: r() }
    check(Number.isFinite(draw), 'INVALID_SCORE')
    return { mean, draw }
  }
  // Keep the conversion draw independent of the amount draw and reproducible
  // with the same seed as a conversion-only policy.
  const spendRng = p.revenue ? random(seed ^ 0x71ce351d) : undefined
  const scores = actions
    .map(({ id }) => {
      const { mean, draw } = estimate(id, model, r)
      const reliability = model.reliability?.[id]
      if (p.revenue && spendRng && mean !== null) {
        const spend = model.spend
          ? estimate(id, model.spend, spendRng, model.spend)
          : { mean: 0.5, draw: 0.5 }
        const payRate = mean * (reliability ?? 1)
        const payerCents = spend.mean! * p.revenue.capCents
        const expectedCents = payRate * payerCents
        const grossDraw = draw * spend.draw * (reliability ?? 1)
        const gross = {
          id,
          mean: expectedCents / p.revenue.capCents,
          draw: grossDraw,
          payRate,
          payerCents,
          expectedCents,
          ...(reliability !== undefined && { reliability }),
        }
        if (!p.revenue.costs) return gross
        const price = pricing(p, id)
        const billRate =
          price.billing === 'activation'
            ? 1
            : price.billing === 'sent'
              ? (model.sendRates?.[id] ?? 1)
              : (reliability ?? 1)
        const costs = (probability: number) =>
          costFor(price, billRate, probability, model.paidCosts?.[id])
        const expectedCosts = costs(payRate)
        const netCents = expectedCents - expectedCosts.totalCents
        // Reprice both plans with the same recent payment calibration.
        // Per-contact charges stay fixed, pay-contingent subsidies change.
        const discount = guard?.maxCorrectionLossBps != null && correction?.discounts[id]
        const adjustedRate = discount ? Math.max(0, payRate - discount) : payRate
        const counts = model.params[id]
        // Share the payment draw between revenue and contingent costs.
        return {
          ...gross,
          billRate,
          ...(p.revenue.payGuard &&
            counts && { paySE: Math.sqrt((payRate * (1 - payRate)) / (counts.s + counts.f + 3)) }),
          expectedCosts,
          netCents,
          ...(discount && {
            correctionNetCents: adjustedRate * payerCents - costs(adjustedRate).totalCents,
          }),
          mean: netCents / p.revenue.capCents,
          draw: grossDraw - costs(draw * (reliability ?? 1)).totalCents / p.revenue.capCents,
        }
      }
      if (mean !== null && reliability !== undefined)
        return { id, mean: mean * reliability, draw: draw * reliability, reliability }
      return { id, mean, draw }
    })
    .sort((a, b) => b.draw - a.draw)
  check(scores.length, 'NO_ELIGIBLE_ACTION')
  // A delayed arm's untrained prior (mean 50%) should not beat an observed
  // conversion rate just because it matures later. Keep 1/K for each unseen
  // arm during staggered startup. Observed arms compete for the remainder.
  let pool = scores
  if (
    p.algorithm !== 'random' &&
    actions.some(
      (a) => a.attributionHours !== undefined || (a.attributionFrom && a.attributionFrom !== 'decision'),
    )
  ) {
    const known = (id: string) => model.params[id] !== undefined || (model.reliability?.[id] ?? 1) < 1
    const shortest = Math.min(
      ...actions.filter((a) => known(a.id)).map((a) => a.attributionHours ?? p.hours),
    )
    if (
      Number.isFinite(shortest) &&
      actions.some(
        (a) =>
          !known(a.id) &&
          ((a.attributionHours ?? p.hours) > shortest ||
            (a.attributionFrom ?? 'decision') !== 'decision'),
      )
    ) {
      const slot = actions[Math.floor(r() * actions.length)]
      pool = scores.filter((s) => (known(slot.id) ? known(s.id) : s.id === slot.id))
    }
  }
  const tied = pool.filter((s) => s.draw === pool[0].draw)
  const result: Evaluation = {
    ...(p.multiTouch && touch ? { touch } : {}),
    ...(pool !== scores ? { windowBalance: true } : {}),
    ...(rulesActive(p.rules) ? { usage } : {}),
    blocked: actions.every((a) => a.id === 'no_action'),
    action: tied[Math.floor(r() * tied.length)].id,
    scores,
    excluded,
    x,
    features,
    model: model.id,
    seed,
  }
  // The 50% cold prior must not become a business target. Keep any
  // unobserved arm's exploration slot and staggered-window allocation.
  if (!guard || result.blocked || !model.params[result.action]) return result
  const observed = pool.filter((s) => model.params[s.id])
  const allocation = optimizeMix(
    observed,
    result.action,
    guard,
    random(seed ^ 0x4ea354d1)(),
    0,
    correction,
  )
  if (observed.length !== scores.length) allocation.payPlan.partial = true
  return { ...result, ...allocation }
}

// Commit-time adjustment once matching, budget and monitoring state are
// known. The independent random probe is still assigned by assignProbe.
export function reserveProbes(p: Policy, e: Evaluation, rate: number): Evaluation {
  if (
    !p.revenue?.payGuard ||
    e.uplift ||
    !e.payPlan ||
    e.payPlan.partial ||
    e.windowBalance ||
    e.seed === undefined ||
    !rate
  )
    return e
  return {
    ...e,
    ...optimizeMix(
      e.scores,
      e.payPlan.netAction,
      p.revenue.payGuard,
      random(e.seed ^ 0x4ea354d1)(),
      rate,
      e.payPlan.correction,
    ),
  }
}
function fit(p: Policy, rows: Observation[], encoding: Encoding, prior: GlobalPrior[] = []) {
  const vector = (features: Row, touch?: TouchContext) =>
    transform(p, features, encoding).x.concat(touchVector(p, touch))
  // Global history has no user covariates. Update just the intercept, never
  // impute an audience, missing-value indicators, or eligibility flags.
  const neutral =
    prior.length && p.algorithm === 'contextual' ? vector(example(p)).map((_, i) => Number(i === 0)) : []
  const params = train(
    p.algorithm,
    rows
      .map(({ action, features, value, weight, touch }) => ({
        action,
        weight,
        x: p.algorithm === 'contextual' ? vector(features, touch) : [],
        value,
      }))
      .concat(prior.map(({ action, value, weight }) => ({ action, value, weight, x: neutral }))),
  )
  if (p.multiTouch && p.algorithm === 'thompson') {
    const touchStats: NonNullable<Model['touchStats']> = {}
    for (const { action, touch, weight = 1, value } of rows) {
      const key = touchCell(p, action, touch)
      if (!key) continue
      const cell = (touchStats[key] ??= { s: 0, f: 0 })
      cell.s += weight * value
      cell.f += weight * (1 - value)
    }
    return { params, encoding, touchStats }
  }
  return { params, encoding }
}

// Compare encodings on held-out logged actions, never on synthetic counterfactual
// labels or Thompson draws. Score in logit space to avoid log(0).
function logLoss(p: Policy, model: ReturnType<typeof fit>, rows: Observation[]) {
  let loss = 0
  for (const { action, features, value, weight = 1, touch } of rows) {
    const w = model.params[action]?.w
    if (!w) continue // unseen in this fold, both models have the same prior
    const x = transform(p, features, model.encoding).x.concat(touchVector(p, touch))
    const z = w.reduce((sum, weight, j) => sum + weight * x[j], 0)
    loss += weight * (Math.max(0, z) - value * z + Math.log1p(Math.exp(-Math.abs(z))))
  }
  return loss
}

// Re-encode raw snapshots together. Stored x belongs to the model that made
// that decision and must never be mixed with vectors from a later encoding.
export function fitModel(
  p: Policy,
  rows: Observation[],
  prior: GlobalPrior[] = [],
  lineage?: import('./strategy-memory').Lineage,
): Pick<Model, 'params' | 'touchStats' | 'spend' | 'paidCosts' | 'uplift'> & { encoding: Encoding } {
  if (p.revenue?.uplift) {
    return {
      params: {},
      encoding: { version: 1, scales: {} },
      uplift: fitUplift(p, rows, (row) => transform(p, row).features, lineage),
    }
  }
  if (!p.revenue) return fitBaseModel(p, rows, prior)
  // Hurdle model. Every mature assignment informs payment probability.
  // Only payers inform the conditional bounded spend, with the same frozen
  // features, scale, decay weights and multi-touch context in both fits.
  function conversion<T extends { value: number }>(row: T) {
    check(Number.isFinite(row.value) && row.value >= 0 && row.value <= 1, 'TRAINING_INVALID')
    return { ...row, value: Number(row.value > 0) }
  }
  const occurrence = fitBaseModel(p, rows.map(conversion), prior.map(conversion))
  const payers = rows.filter((row) => row.value > 0),
    history = prior.filter((row) => row.value > 0)
  const { params, touchStats } = fit(p, payers, occurrence.encoding, history)
  let mass = 0,
    sum = 0,
    second = 0
  const squares: Record<string, number> = {}
  const amounts: (GlobalPrior & Pick<Observation, 'touch'>)[] = [...payers, ...history]
  for (const row of amounts) {
    const { action, value, weight = 1 } = row
    mass += weight
    sum += value * weight
    const sq = weight * value * value
    second += sq
    squares[action] = (squares[action] ?? 0) + sq
    const key = touchStats && touchCell(p, action, row.touch)
    if (key) squares[key] = (squares[key] ?? 0) + sq
  }
  // Shrink each reported cost toward one configured payer. Missing fields
  // are unobserved, explicit zeros are genuine non-redemptions.
  const paidCosts: Record<string, PaidCosts> = {}
  if (p.revenue.costs) {
    for (const { id } of p.actions) {
      if (id === 'no_action') continue
      const price = pricing(p, id)
      for (const key of ['couponCents', 'giftCents'] as const) {
        if (key === 'giftCents' && price.giftOn === 'contact') continue
        let sum = 0,
          mass = 0
        for (const row of amounts) {
          const cost = row.paidCosts?.[key]
          if (row.action !== id || cost === undefined) continue
          sum += cost * (row.weight ?? 1)
          mass += row.weight ?? 1
        }
        if (mass) (paidCosts[id] ??= {})[key] = (price[key] + sum) / (1 + mass)
      }
    }
  }
  return {
    ...occurrence,
    ...(Object.keys(paidCosts).length && { paidCosts }),
    spend: {
      params,
      touchStats,
      squares,
      mean: mass ? sum / mass : 0.5,
      second: mass ? second / mass : 0.25,
    },
  }
}
function fitBaseModel(p: Policy, rows: Observation[], prior: GlobalPrior[]) {
  const original: Encoding = { version: 1, scales: {} }
  if (p.algorithm !== 'contextual' || mass(rows) < 40) return fit(p, rows, original, prior)
  const candidate = fitEncoding(p, rows)
  if (!Object.keys(candidate.scales).length) return fit(p, rows, original, prior)
  // Require improvement in both directions on disjoint sets of users, with
  // quantiles fitted on the training side only. Refit the winner on all rows.
  const a = rows.filter((r) => r.fold),
    b = rows.filter((r) => !r.fold)
  if (mass(a) < 20 || mass(b) < 20) return fit(p, rows, original, prior)
  for (const [training, validation] of [
    [a, b],
    [b, a],
  ]) {
    const encoding = fitEncoding(p, training)
    if (Object.keys(candidate.scales).some((name) => !encoding.scales[name]))
      return fit(p, rows, original, prior)
    const baseline = logLoss(p, fit(p, training, original, prior), validation)
    const scaled = logLoss(p, fit(p, training, encoding, prior), validation)
    if (scaled >= baseline) return fit(p, rows, original, prior)
  }
  return fit(p, rows, candidate, prior)
}
export type Sample = { action: string; x: number[]; value: number; weight?: number }
// Coordinate Newton updates for the MAP, with a unit Gaussian prior.
export function train(algo: Algorithm, samples: Sample[]) {
  const params: Record<string, Params> = {}
  if (algo === 'random' || algo === 'llm') return params
  for (const id of new Set(samples.map((s) => s.action))) {
    const rows = samples.filter((s) => s.action === id)
    let s = 0,
      f = 0
    for (const { value, weight = 1 } of rows) {
      check(Number.isFinite(weight) && weight >= 0, 'TRAINING_INVALID')
      s += weight * value
      f += weight * (1 - value)
    }
    const w: number[] = [],
      sd: number[] = []
    params[id] = { s, f, w, sd }
    if (algo !== 'contextual') continue
    const z = rows.map(() => 0)
    for (let pass = 0; pass < 60; pass++) {
      let max = 0
      for (let j = 0; j < rows[0].x.length; j++) {
        let g = -(w[j] ?? 0),
          h = 1
        for (let i = 0; i < rows.length; i++) {
          const p = sigmoid(z[i]),
            x = rows[i].x[j]
          const weight = rows[i].weight ?? 1
          g += weight * x * (rows[i].value - p)
          h += weight * x * x * p * (1 - p)
        }
        const delta = Math.max(-1, Math.min(1, g / h))
        w[j] = (w[j] ?? 0) + delta
        sd[j] = 1 / Math.sqrt(h)
        check(Number.isFinite(w[j]), 'TRAINING_INVALID')
        max = Math.max(max, Math.abs(delta))
        for (let i = 0; i < rows.length; i++) z[i] += rows[i].x[j] * delta
      }
      if (max < 1e-6) break
    }
  }
  return params
}
