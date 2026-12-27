import type { Row } from './domain'

// Fit a separate, propensity-weighted net outcome regression for an action
// and its eligible controls. A predictor of organic purchases alone must not
// raise the targeting score. Only differences between slopes can do so.
export type Point = {
  x: number[]
  net: number
  mass: number
  squaredMass: number
}
export type IndividualFit = {
  feature: string
  center: number
  scale: number
  low: number
  high: number
  slope: number
  variance: number
}[]

const zeros = (n: number) => Array<number>(n).fill(0)
function stats(rows: Point[], d: number) {
  let mass = 0,
    squares = 0,
    meanNet = 0
  const mean = zeros(d),
    low = zeros(d).fill(Infinity),
    high = zeros(d).fill(-Infinity)
  for (const row of rows) {
    mass += row.mass
    squares += row.squaredMass
    const fraction = row.mass / mass
    meanNet += fraction * (row.net - meanNet)
    for (let j = 0; j < d; j++) {
      mean[j] += fraction * (row.x[j] - mean[j])
      low[j] = Math.min(low[j], row.x[j])
      high[j] = Math.max(high[j], row.x[j])
    }
  }
  return { mass, n: mass ? mass ** 2 / squares : 0, meanNet, mean, low, high }
}

// The standardized normal matrix is symmetric positive definite after the
// ridge penalty. At most six columns. The intercept is centered out.
function inverse(matrix: number[][]) {
  const d = matrix.length
  const out = matrix.map((_, i) => zeros(d).map((_, j) => Number(i === j)))
  for (let i = 0; i < d; i++) {
    const pivot = matrix[i][i]
    if (!(pivot > 0) || !Number.isFinite(pivot)) return
    for (let j = 0; j < d; j++) {
      matrix[i][j] /= pivot
      out[i][j] /= pivot
    }
    for (let k = 0; k < d; k++) {
      if (k === i) continue
      const multiple = matrix[k][i]
      for (let j = 0; j < d; j++) {
        matrix[k][j] -= multiple * matrix[i][j]
        out[k][j] -= multiple * out[i][j]
      }
    }
  }
  return out
}
function dot(a: number[], b: number[]) {
  let result = 0
  for (let j = 0; j < a.length; j++) result += a[j] * b[j]
  return result
}

function regress(rows: Point[], arm: ReturnType<typeof stats>, scales: number[], penalty: number) {
  const d = scales.length
  const x = zeros(d),
    cross = zeros(d),
    matrix = scales.map(() => zeros(d))
  function center(row: Point) {
    for (let j = 0; j < d; j++) x[j] = (row.x[j] - arm.mean[j]) / scales[j]
  }
  for (const row of rows) {
    center(row)
    const weight = row.mass / arm.mass
    for (let j = 0; j < d; j++) {
      cross[j] += weight * x[j] * (row.net - arm.meanNet)
      for (let k = 0; k < d; k++) matrix[j][k] += weight * x[j] * x[k]
    }
  }
  for (let j = 0; j < d; j++) matrix[j][j] += penalty
  const inv = inverse(matrix)
  if (!inv) return
  const slopes = inv.map((line) => dot(line, cross))
  // Sandwich variance diagonal. Repeated observations contribute m / p²,
  // not (m / p)². This is a noise screen, not evidence of policy superiority.
  const variance = zeros(d)
  for (const row of rows) {
    center(row)
    const residual = row.net - arm.meanNet - dot(slopes, x)
    const weight = row.squaredMass * (residual / arm.mass) ** 2
    for (let j = 0; j < d; j++) variance[j] += weight * dot(inv[j], x) ** 2
  }
  return { slopes, variance }
}

export function fitIndividual(
  names: string[],
  treated: Point[],
  control: Point[],
  minimum: number,
  screen = 2.58,
  response?: IndividualFit,
): IndividualFit {
  const d = names.length
  const a = stats(treated, d),
    b = stats(control, d)
  const support = Math.min(a.n, b.n)
  if (support + 1e-9 < Math.max(minimum, 100, 30 * d)) return []
  // Use a common scale and equal shrinkage in both arms. The original
  // Hájek estimate stays the anchor at the pooled center.
  const scales = zeros(d)
  for (const [rows, arm] of [
    [treated, a],
    [control, b],
  ] as const) {
    for (const row of rows)
      for (let j = 0; j < d; j++)
        scales[j] += 0.5 * (row.mass / arm.mass) * (row.x[j] - arm.mean[j]) ** 2
  }
  for (let j = 0; j < d; j++) {
    scales[j] = Math.sqrt(scales[j])
    if (!(scales[j] > 0) || !Number.isFinite(scales[j])) scales[j] = Infinity
  }
  const left = regress(treated, a, scales, 100 / support)
  const right = regress(control, b, scales, 100 / support)
  if (!left || !right) return []
  const terms: IndividualFit = []
  for (let j = 0; j < d; j++) {
    const low = Math.max(a.low[j], b.low[j]),
      high = Math.min(a.high[j], b.high[j])
    const slope = left.slopes[j] - right.slopes[j]
    const variance = left.variance[j] + right.variance[j]
    const center = (a.mean[j] + b.mean[j]) / 2
    // Factual arm prediction, solely for checking out-of-time calibration.
    // Unlike the treatment contrast below this also captures organic demand.
    if (
      response &&
      Number.isFinite(scales[j]) &&
      Number.isFinite(left.slopes[j]) &&
      Math.abs(left.slopes[j]) > 2.58 * Math.sqrt(left.variance[j]) + 1e-8
    )
      response.push({
        feature: names[j],
        center: a.mean[j],
        scale: scales[j],
        low: a.low[j],
        high: a.high[j],
        slope: left.slopes[j],
        variance: left.variance[j],
      })
    if (
      high <= low ||
      center < low ||
      center > high ||
      !Number.isFinite(scales[j]) ||
      !Number.isFinite(slope) ||
      !(Math.abs(slope) > screen * Math.sqrt(variance) + 1e-8)
    )
      continue
    terms.push({ feature: names[j], center, scale: scales[j], low, high, slope, variance })
  }
  return terms
}

export function personalize(fit: IndividualFit, features: Row, baseCents: number) {
  const contributions: { feature: string; cents: number }[] = []
  let adjustmentCents = 0,
    uncertainty = 0
  for (const { feature, center, scale, low, high, slope, variance } of fit) {
    const value = features[feature]
    if (typeof value !== 'number' || value < low || value > high)
      return { details: { baseCents, adjustmentCents: 0, contributions: [] }, uncertainty: 0 }
    const z = Math.max(-3, Math.min(3, (value - center) / scale))
    const cents = z * slope
    contributions.push({ feature, cents })
    adjustmentCents += cents
    // Bound the sum of slope errors without assuming independent features.
    uncertainty += Math.abs(z) * Math.sqrt(variance)
  }
  return { details: { baseCents, adjustmentCents, contributions }, uncertainty }
}
