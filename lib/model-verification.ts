// Inputs are only the matched, post-pause disagreements already checked by
// compareVersions. A third action contributes the pre-draw prediction contrast
// but never supplies an invented outcome for either of the two recommendations.
export type Disagreement = {
  at: number
  count: number
  contrast: number
  arm: 0 | 1 | -1
  inverse: number
  residual: number
}

// Self-normalize each arm's residual correction separately. Unequal numbers of
// randomized assignments no longer multiply a persistent prediction error.
export function normalizedContrast(rows: Disagreement[], minimum: number) {
  let n = 0,
    prediction = 0
  const mass = [0, 0],
    squares = [0, 0],
    correction = [0, 0]
  for (const { count, contrast, arm, inverse, residual } of rows) {
    n += count
    prediction += count * contrast
    if (arm === -1) continue
    mass[arm] += count * inverse
    squares[arm] += count * inverse * inverse
    correction[arm] += count * inverse * residual
  }
  if (n < Math.max(50, minimum)) return null
  const support = Math.min(...mass.map((m, i) => (squares[i] ? (m * m) / squares[i] : 0)))
  if (!Number.isFinite(support) || support + 1e-9 < 6) return null
  const offset = correction.map((c, i) => c / mass[i])
  const mean = prediction / n + offset[0] - offset[1]
  // Influence of the centered prediction and both ratio estimators, including
  // their covariance. Apply a small-sample correction using the weaker arm.
  let variance = 0
  for (const { count, contrast, arm, inverse, residual } of rows) {
    let influence = contrast - prediction / n
    if (arm !== -1) influence += (((arm ? -1 : 1) * n) / mass[arm]) * inverse * (residual - offset[arm])
    variance += count * influence * influence
  }
  const radius = 1.645 * Math.sqrt(((variance / (n * n)) * support) / (support - 1))
  if (!Number.isFinite(mean) || !Number.isFinite(radius)) return null
  return { mean, lower: mean - radius, upper: mean + radius }
}
