import { train } from './engine'

type Weighted = { weight: number }
type RecordPoint = Weighted & { x: number[]; y: number }

// Hájek mean with a user-level sandwich standard error. The standard error
// is for candidate screening only; official evidence comes from the new RCT.
export function estimate<T extends Weighted>(rows: T[], outcome: (row: T) => number) {
  let total = 0,
    squares = 0,
    sum = 0
  for (const r of rows) {
    total += r.weight
    squares += r.weight ** 2
    sum += r.weight * outcome(r)
  }
  const mean = total ? sum / total : 0
  const ess = squares ? total ** 2 / squares : 0
  let variance = 0
  for (const r of rows) variance += (r.weight * (outcome(r) - mean)) ** 2
  const se = ess > 1 ? Math.sqrt((variance * ess) / (ess - 1)) / total : 0
  return { mean, ess, se, total }
}

export type ValueHead = {
  columns: { index: number; center: number; scale: number; lo: number; hi: number }[]
  coefficients: number[]
  probability: boolean
  offset: number
  low: number
  high: number
  se: number
}

function features(head: ValueHead, x: number[]) {
  return [
    1,
    ...head.columns.map(
      ({ index, center, scale, lo, hi }) => (Math.max(lo, Math.min(hi, x[index])) - center) / scale,
    ),
  ]
}

export function predictValue(head: ValueHead, x: number[]) {
  const vector = features(head, x)
  const score = head.coefficients.reduce((s, b, i) => s + b * vector[i], 0)
  const raw = head.probability ? 1 / (1 + Math.exp(-score)) : score
  return Math.max(head.low, Math.min(head.high, raw + head.offset))
}

// Separate heads estimate the factual outcome of assignment, including
// failures and negative ledgers. Feature ranges and scaling see training
// data only. Each arm's weights sum to its effective support so a tiny
// exploration probability cannot erase shrinkage.
export function fitValueHead(rows: RecordPoint[], probability: boolean) {
  const { mean, ess, total, se } = estimate(rows, (r) => r.y)
  const head: ValueHead = {
    columns: [],
    coefficients: [],
    probability,
    offset: 0,
    se,
    low: rows[0].y,
    high: rows[0].y,
  }
  for (const r of rows) {
    head.low = Math.min(head.low, r.y)
    head.high = Math.max(head.high, r.y)
  }
  // Constant factual outcomes need no fit. They are still checked against
  // both independent later slices.
  if (head.low === head.high) return head
  for (let index = 1; index < rows[0].x.length; index++) {
    const center = rows.reduce((s, r) => s + r.weight * r.x[index], 0) / total
    let lo = Infinity,
      hi = -Infinity,
      variance = 0
    for (const r of rows) {
      lo = Math.min(lo, r.x[index])
      hi = Math.max(hi, r.x[index])
      variance += r.weight * (r.x[index] - center) ** 2
    }
    const scale = Math.sqrt(variance / total)
    if (scale > 1e-12) head.columns.push({ index, center, scale, lo, hi })
  }
  const data = rows.map((r) => ({
    x: features(head, r.x),
    value: r.y,
    weight: (r.weight * ess) / total,
    action: 'head',
  }))
  if (probability) {
    head.coefficients = train('contextual', data).head.w
    return head
  }
  // Ridge regression on signed cents with a centered, unpenalized intercept.
  const beta = [mean, ...head.columns.map(() => 0)]
  const residual = data.map((r) => r.value - mean)
  for (let pass = 0; pass < 40; pass++) {
    let movement = 0
    for (let j = 1; j < beta.length; j++) {
      let g = -10 * beta[j],
        h = 10
      for (let i = 0; i < data.length; i++) {
        const { x, weight } = data[i]
        g += weight * x[j] * residual[i]
        h += weight * x[j] ** 2
      }
      const step = g / h
      beta[j] += step
      movement = Math.max(movement, Math.abs(step))
      for (let i = 0; i < data.length; i++) residual[i] -= step * data[i].x[j]
    }
    if (movement < 1e-7) break
  }
  head.coefficients = beta
  return head
}
