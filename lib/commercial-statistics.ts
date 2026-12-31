import type { ExperimentArm as Arm } from './domain'

type ByArm<T> = Record<Arm, T>
export type CommercialUser = { arm: Arm; revenueCents: number; costCents: number; stratum: string }
export type CommercialPlan = {
  minimum: ByArm<number>
  manualMarginCents: number
  holdoutMarginCents: number
}
type Bounds = { low: number; high: number }
export type CommercialContrast = {
  left: Arm
  right: Arm
  netCents: number | null
  interval: Bounds | null
  costInterval: Bounds | null
  roiUnstable: boolean
  reasons: string[]
}
export type CommercialStatistics = {
  status: 'insufficient' | 'positive' | 'negative' | 'inconclusive'
  label: string
  reasons: string[]
  comparisons: CommercialContrast[]
  seed: number
  replicates: number
  confidence: number
}

const arms = ['ai', 'manual', 'holdout'] as const
const names = { ai: 'AI 组', manual: '人工策略组', holdout: '不触达组' }
const seed = 3501772
const replicates = 10_000
const confidence = 1 - 0.05 / 3
const z = 2.39397979981851 // two-sided, 5% familywise / three contrasts
const floor = 30

function generator(initial: number) {
  let state = initial
  // Mulberry32. Uniforms strictly inside (0,1).
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return (((x ^ (x >>> 14)) >>> 0) + 0.5) / 4294967296
  }
}

// Equal-SD normal planning approximation. The two contrasts share the *same*
// simulated AI mean. Invert the two lower-bound tests for the total sample
// required in each replicate, then take the joint power quantile. A separate
// pilot should check skew, sparsity and safety endpoints before launch.
export function commercialPlan(
  split: ByArm<number>,
  sdCents: number,
  manualGapCents: number,
  holdoutGapCents: number,
) {
  if (
    !arms.every((a) => Number.isInteger(split[a]) && split[a] > 0) ||
    split.ai + split.manual + split.holdout !== 100 ||
    ![sdCents, manualGapCents, holdoutGapCents].every((x) => Number.isFinite(x) && x > 0)
  )
    return null
  const random = generator(seed)
  const gaussian = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
  const scale = (a: Arm) => sdCents / Math.sqrt(split[a] / 100)
  const a = scale('ai'),
    m = scale('manual'),
    h = scale('holdout')
  const am = z * Math.hypot(a, m),
    ah = z * Math.hypot(a, h)
  const sizes = new Float64Array(replicates)
  for (let i = 0; i < replicates; i++) {
    const ai = gaussian() * a
    sizes[i] =
      Math.max(
        0,
        (am - ai + gaussian() * m) / manualGapCents,
        (ah - ai + gaussian() * h) / holdoutGapCents,
      ) ** 2
  }
  // Require the Wilson 95% lower bound for joint success to reach 80%.
  sizes.sort()
  const index = Math.ceil(0.8 * replicates + 1.96 * Math.sqrt(replicates * 0.8 * 0.2)) - 1
  const needed = Math.max(
    Math.floor(sizes[index]) + 1,
    Math.ceil((floor * 100) / Math.min(split.ai, split.manual, split.holdout)),
  )
  const count = (arm: Arm) => Math.ceil((needed * split[arm]) / 100)
  const minimum = { ai: count('ai'), manual: count('manual'), holdout: count('holdout') }
  const total = Math.ceil(Math.max(...arms.map((arm) => (100 * minimum[arm]) / split[arm])))
  if (!Number.isSafeInteger(total) || total > Number.MAX_SAFE_INTEGER / 100) return null
  return { minimum, total, jointPower: sizes.filter((x) => x < total).length / replicates }
}

type Bucket = { net: number; cost: number; count: number }
type Cell = { n: number; revenue: number; cost: number; paid: number; buckets: Map<string, Bucket> }
function cell(): Cell {
  return { n: 0, revenue: 0, cost: 0, paid: 0, buckets: new Map() }
}

function group(users: readonly CommercialUser[]) {
  const strata = new Map<string, ByArm<Cell>>()
  for (const { arm, revenueCents: r, costCents: c, stratum } of users) {
    if (
      !arms.includes(arm) ||
      typeof stratum !== 'string' ||
      !Number.isSafeInteger(r) ||
      !Number.isSafeInteger(c) ||
      r < 0 ||
      c < 0
    )
      return null
    let cells = strata.get(stratum)
    if (!cells) {
      cells = { ai: cell(), manual: cell(), holdout: cell() }
      strata.set(stratum, cells)
    }
    const row = cells[arm]
    row.n++
    row.revenue += r
    row.cost += c
    row.paid += Number(r > 0)
    const key = r + ',' + c
    const bucket = row.buckets.get(key)
    if (bucket) bucket.count++
    else row.buckets.set(key, { net: r - c, cost: c, count: 1 })
  }
  return Array.from(strata.keys())
    .sort()
    .map((name) => {
      const cells = strata.get(name)!
      return { cells, weight: (cells.ai.n + cells.manual.n + cells.holdout.n) / users.length }
    })
}

const logFacts = [0]
for (let i = 1; i <= 256; i++) logFacts.push(logFacts[i - 1] + Math.log(i))
function logFactorial(n: number) {
  return (
    logFacts[n] ??
    (n + 0.5) * Math.log(n) - n + 0.5 * Math.log(2 * Math.PI) + 1 / (12 * n) - 1 / (360 * n ** 3)
  )
}

// Draw an exact multinomial bootstrap over identical user ledgers using
// conditional binomials. Invert the PMF outwards from its mode so the cost
// for repeated values scales with the spread, not the whole population.
function binomial(n: number, p: number, u: number) {
  if (!n || !p) return 0
  if (p === 1) return n
  const mode = n * p < 8 && p <= 0.5 ? 0 : Math.floor((n + 1) * p)
  const logQ = Math.log1p(-p)
  let mass = Math.exp(
    mode === 0
      ? n * logQ
      : logFactorial(n) -
          logFactorial(mode) -
          logFactorial(n - mode) +
          mode * Math.log(p) +
          (n - mode) * logQ,
  )
  const odds = p / (1 - p)
  let left = mode,
    right = mode,
    lower = mass
  u -= mass
  while (u > 0 && (left > 0 || right < n)) {
    if (left > 0) {
      lower *= left / ((n - left + 1) * odds)
      left--
      if ((u -= lower) <= 0) return left
    }
    if (right < n) {
      mass *= ((n - right) * odds) / (right + 1)
      right++
      if ((u -= mass) <= 0) return right
    }
    if ((!left || !lower) && (right === n || !mass)) break
  }
  return mode
}

type Layer = { buckets: Bucket[]; size: number; weight: number }

// If almost every paying customer has a different amount, one conditional
// draw per non-modal user is cheaper than a binomial per distinct amount.
// Keep net and cost paired, including when most records are exactly zero.
function drawRare(
  buckets: Bucket[],
  size: number,
  random: () => number,
  net: Float64Array,
  cost: Float64Array,
) {
  const mode = buckets[buckets.length - 1]
  const rest = size - mode.count
  const values = new Float64Array(2 * rest)
  let index = 0
  for (const b of buckets) {
    if (b === mode) break
    for (let i = 0; i < b.count; i++) {
      values[index++] = b.net
      values[index++] = b.cost
    }
  }
  for (let i = 0; i < replicates; i++) {
    const n = binomial(size, rest / size, random())
    let amount = mode.net * (size - n),
      expense = mode.cost * (size - n)
    for (let k = 0; k < n; k++) {
      const slot = 2 * Math.floor(random() * rest)
      amount += values[slot]
      expense += values[slot + 1]
    }
    net[i] = amount
    cost[i] = expense
  }
}

function draw(layers: Layer[], random: () => number) {
  const net = new Float64Array(replicates),
    cost = new Float64Array(replicates)
  const users = layers.reduce((n, l) => n + l.size, 0)
  for (const { buckets, size, weight } of layers) {
    const netSum = new Float64Array(replicates),
      costSum = new Float64Array(replicates)
    if (buckets.length > 2 && size - buckets[buckets.length - 1].count < buckets.length * 12) {
      drawRare(buckets, size, random, netSum, costSum)
    } else {
      const remaining = new Uint32Array(replicates).fill(size)
      let population = size
      for (const b of buckets) {
        const p = b.count / population
        for (let i = 0; i < replicates; i++) {
          const count = p === 1 ? remaining[i] : binomial(remaining[i], p, random())
          remaining[i] -= count
          netSum[i] += b.net * count
          costSum[i] += b.cost * count
        }
        population -= b.count
      }
    }
    for (let i = 0; i < replicates; i++) {
      net[i] += (netSum[i] / size) * weight
      // The descriptive ROI in the report divides raw arm means, so its
      // denominator must retain each arm's own stratum weights.
      cost[i] += costSum[i] / users
    }
  }
  return { net, cost }
}

function prepare(arm: Arm, strata: NonNullable<ReturnType<typeof group>>, plan: CommercialPlan) {
  const layers: Layer[] = []
  const reasons: string[] = []
  let users = 0,
    paid = 0,
    net = 0,
    revenueTotal = 0,
    costTotal = 0
  let maxInfluence = 0,
    variance = 0
  for (const { cells, weight } of strata) {
    const { n, revenue, cost: c, paid: positive, buckets: map } = cells[arm]
    users += n
    paid += positive
    revenueTotal += revenue
    costTotal += c
    if (!n) continue
    const mean = (revenue - c) / n
    net += weight * mean
    const buckets = Array.from(map.values()).sort(
      (a, b) => a.count - b.count || a.net - b.net || a.cost - b.cost,
    )
    layers.push({ buckets, size: n, weight })
    for (const b of buckets) {
      const influence = ((weight * (b.net - mean)) / n) ** 2
      maxInfluence = Math.max(maxInfluence, influence)
      variance += b.count * influence
    }
  }
  const name = names[arm]
  const covered = users > 0 && layers.length === strata.length
  const safe = Number.isSafeInteger(revenueTotal) && Number.isSafeInteger(costTotal)
  if (!safe) reasons.push(name + '金额合计超出有效范围')
  if (!covered) reasons.push(name + '缺少可比的随机化层')
  else if (layers.some((l) => l.size < 2)) reasons.push(name + '存在不足两人的随机化层')
  const min = plan.minimum[arm]
  if (!Number.isSafeInteger(min) || min < floor) reasons.push(name + '商业样本计划无效')
  else if (users < min) reasons.push(name + '商业样本不足，需至少 ' + min + ' 人')
  if (paid < 5) reasons.push(name + '有收入用户不足 5 人')
  else if (!variance) reasons.push(name + '净收益无组内变异')
  else if (maxInfluence > 0.25 * variance)
    reasons.push(name + '净收益过度依赖单个用户，需核查大单敏感性')
  return { net: covered && safe ? net : null, cost: users ? costTotal / users : 0, reasons, layers }
}

function bounds(a: Float64Array, b: Float64Array, confidence: number): Bounds {
  const values = a.map((x, i) => x - b[i]).sort()
  const k = Math.floor((replicates * (1 - confidence)) / 2)
  return { low: values[k], high: values[replicates - 1 - k] }
}

// One row per original assignment including failures and non-payers. The caller
// verifies identity, fixed horizon, coverage, reconciliation and SRM first.
// The pooled assignment mix fixes identical target weights for every contrast.
export function commercialStatistics(
  users: readonly CommercialUser[],
  plan: CommercialPlan,
  family: 3 | 6 = 3,
): CommercialStatistics {
  const meta = { seed, replicates, confidence: family === 3 ? confidence : 1 - 0.05 / family }
  const strata = group(users)
  if (
    !strata ||
    ![plan.manualMarginCents, plan.holdoutMarginCents].every((x) => Number.isFinite(x) && x >= 0)
  )
    return {
      ...meta,
      status: 'insufficient',
      label: '商业验证数据无效',
      comparisons: [],
      reasons: ['请核对用户账本和人均净收益门槛'],
    }
  const data = {
    ai: prepare('ai', strata, plan),
    manual: prepare('manual', strata, plan),
    holdout: prepare('holdout', strata, plan),
  }
  const samples: Partial<ByArm<ReturnType<typeof draw>>> = {}
  function sample(arm: Arm) {
    return (samples[arm] ??= draw(data[arm].layers, generator(seed + arms.indexOf(arm))))
  }
  function contrast(left: Arm, right: Arm): CommercialContrast {
    const a = data[left],
      b = data[right]
    const reasons = [...a.reasons, ...b.reasons]
    const netCents = a.net == null || b.net == null ? null : a.net - b.net
    let interval = null,
      costInterval = null
    if (!reasons.length) {
      const l = sample(left)
      const r = sample(right)
      interval = bounds(l.net, r.net, meta.confidence)
      costInterval = bounds(l.cost, r.cost, meta.confidence)
      if (interval.low >= interval.high) {
        interval = null
        reasons.push('净收益区间退化，需更多独立用户')
      }
    }
    return {
      left,
      right,
      netCents,
      interval,
      costInterval,
      roiUnstable: a.cost > b.cost && (!costInterval || costInterval.low <= 0),
      reasons,
    }
  }
  const comparisons = [
    contrast('ai', 'manual'),
    contrast('ai', 'holdout'),
    contrast('manual', 'holdout'),
  ]
  const [m, h] = comparisons
  const result = { ...meta, comparisons, reasons: Array.from(new Set([...m.reasons, ...h.reasons])) }
  if ([m, h].some((c) => c.interval && c.interval.high < 0))
    return { ...result, status: 'negative', label: 'AI 相比至少一条基线净收益显著受损' }
  if (!m.interval || !h.interval) return { ...result, status: 'insufficient', label: '商业验证证据不足' }
  if (m.interval.low > plan.manualMarginCents && h.interval.low > plan.holdoutMarginCents)
    return { ...result, status: 'positive', label: 'AI 对人工和不触达的人均净收益均超过门槛' }
  return { ...result, status: 'inconclusive', label: '人均净收益未同时证实超过两条门槛' }
}
