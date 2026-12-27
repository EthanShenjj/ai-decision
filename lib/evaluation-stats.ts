// Independent, fixed-horizon groups. One observation per assigned member,
// including non-payers. Monetary values are cents, sumSquares is cents².
export type Stats = { n: number; sum: number; sumSquares: number }

export function standardDeviation({ n, sum, sumSquares }: Stats): number | null {
  if (
    !Number.isSafeInteger(n) ||
    n < 2 ||
    !Number.isFinite(sum) ||
    !Number.isFinite(sumSquares) ||
    sumSquares < 0
  )
    return null
  const centered = sumSquares - (sum / n) * sum
  const tolerance = 8 * Number.EPSILON * sumSquares
  if (centered < -tolerance) return null
  return centered <= tolerance ? 0 : Math.sqrt(centered / (n - 1))
}

function alpha(confidence: number, comparisons: number) {
  if (
    !Number.isFinite(confidence) ||
    confidence <= 0 ||
    confidence >= 1 ||
    !Number.isSafeInteger(comparisons) ||
    comparisons < 1
  )
    throw new RangeError('Invalid confidence or comparison count')
  return (1 - confidence) / comparisons
}

// Positive half of the symmetric eight-point Gauss–Legendre rule.
const nodes = [
  [0.1834346424956498, 0.362683783378362],
  [0.525532409916329, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745],
  [0.9602898564975363, 0.1012285362903763],
]

// Transform Student t via z² = df log(1 + t²/df). Including the Jacobian
// gives this rapidly decaying kernel even for df near 1. Infinite df gives
// the normal distribution. Ratios to tail(0) cancel the density constant.
function tail(z: number, df: number) {
  function density(x: number) {
    const u = (x * x) / df
    return Math.exp(-0.5 * x * x) * (u ? Math.sqrt(u / -Math.expm1(-u)) : 1)
  }
  let total = 0
  // Integrate the tail directly to avoid cancellation in small p-values.
  while (z < 39) {
    const half = Math.min(0.5, 2 / (1 + z))
    const mid = z + half
    let area = 0
    for (const [x, w] of nodes) area += half * w * (density(mid - x * half) + density(mid + x * half))
    total += area
    if (area <= Number.EPSILON * total) break
    z += 2 * half
  }
  return total
}

// Positive critical value with total probability p outside ±critical.
function critical(p: number, df = Infinity, mass = tail(0, df)) {
  if (p === 1) return 0
  let lo = 0,
    hi = 16
  for (let i = 0; i < 55; i++) {
    const mid = (lo + hi) / 2
    if (tail(mid, df) > p * mass) lo = mid
    else hi = mid
  }
  return df === Infinity ? hi : Math.sqrt(df * Math.expm1((hi * hi) / df))
}

function tInterval(delta: number, se: number, df: number, level: number, comparisons: number) {
  if (!(se > 0 && Number.isFinite(se) && Number.isFinite(delta))) return null
  const mass = tail(0, df)
  const margin = se * critical(level, df, mass)
  const z = Math.sqrt(df * Math.log1p((delta / se) ** 2 / df))
  const p = Math.min(1, tail(z, df) / mass)
  const adjustedP = Math.min(1, p * comparisons)
  return { delta, low: delta - margin, high: delta + margin, p, adjustedP, significant: p < level }
}

// One independent difference in cents per paired run. Retain ties (zero
// differences), and use the variation between runs for the standard error.
export function pairedDifferences(deltas: number[], confidence: number, comparisons: number) {
  const level = alpha(confidence, comparisons)
  const n = deltas.length
  if (n < 2) return null
  // Center before summing so large common offsets do not mask small differences.
  const origin = deltas[0]
  let sum = 0
  for (const value of deltas) {
    if (!Number.isFinite(value)) return null
    sum += value - origin
  }
  const shift = sum / n
  let squares = 0
  for (const value of deltas) squares += (value - origin - shift) ** 2
  const se = Math.sqrt(squares / (n - 1) / n)
  return tInterval(origin + shift, se, n - 1, level, comparisons)
}

// Welch–Satterthwaite with Bonferroni simultaneous confidence intervals.
// A constant group can simply mean no purchases have been observed yet.
export function compareMeans(a: Stats, b: Stats, confidence: number, comparisons: number) {
  const level = alpha(confidence, comparisons)
  const sa = standardDeviation(a),
    sb = standardDeviation(b)
  if (!sa || !sb) return null
  const va = (sa * sa) / a.n,
    vb = (sb * sb) / b.n
  const se = Math.sqrt(va + vb)
  const share = va / (va + vb)
  const df = 1 / (share ** 2 / (a.n - 1) + (1 - share) ** 2 / (b.n - 1))
  return tInterval(a.sum / a.n - b.sum / b.n, se, df, level, comparisons)
}

// Equal allocation, two-sided normal approximation. Return members per arm.
export function planSamples(
  sd: number,
  mde: number,
  confidence: number,
  power: number,
  comparisons: number,
) {
  const level = alpha(confidence, comparisons)
  if (![sd, mde, power].every(Number.isFinite) || sd <= 0 || mde <= 0 || power < 0.5 || power >= 1)
    throw new RangeError('Invalid standard deviation, minimum detectable effect or power')
  const z = critical(level) + critical(2 * (1 - power))
  const n = Math.ceil(2 * ((z * sd) / mde) ** 2)
  if (!Number.isSafeInteger(n)) throw new RangeError('Sample size exceeds safe integer range')
  return Math.max(2, n)
}
