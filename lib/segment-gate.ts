import { check, type Evaluation, type Score, type SegmentGate } from './domain'
import type { IndividualFit } from './individual-uplift'

// Downweight the whole decision context, never just the rare action.
// The exploration floor depends on the pre-draw distribution, so all
// competing actions (including the control) get the same target population.
export function coverage(a: NonNullable<Evaluation['uplift']>) {
  const rate = a.actualExploreRate
  if (rate == null) return 1
  const shares = a.candidates.map((id) =>
    a.explorationShares ? a.explorationShares[id] : 1 / a.candidates.length,
  )
  check(
    rate > 0 &&
      rate <= 1 &&
      shares.every((q) => q > 0 && q <= 1) &&
      Math.abs(shares.reduce((n, q) => n + q, 0) - 1) < 1e-8 &&
      a.probability + 1e-12 >= rate * Math.min(...shares),
    'TRAINING_INVALID',
  )
  return Math.min(1, 20 * rate * Math.min(...shares))
}

// Validate the incremental value of changing the decision, not the fit of
// the outcome model. Each assignment is scored using only the other fold.
export function gateEvidence() {
  const folds = [0, 1].map(() => ({
    n: 0,
    mass: 0,
    mass2: 0,
    sum: 0,
    squares: 0,
    switches: new Map<string, IndividualFit>(),
  }))
  const overlap = [0, 1].map(() => ({ mass: 0, squared: 0 }))
  let changed = 0,
    squares = 0
  function observe(
    fold: boolean,
    count: number,
    action: string,
    probability: number,
    net: number,
    baseline?: Score,
    individual?: Score,
    models?: Record<string, { individual?: IndividualFit }>,
    target = 1,
  ) {
    const side = folds[Number(fold)]
    side.n += count
    side.mass += count * target
    side.mass2 += count * target ** 2
    if (!baseline || !individual || baseline.id === individual.id) return
    changed += count
    // Track only actions involved in an actual policy change. Each model
    // contains terms screened on the opposite fold, before validation.
    for (const id of [baseline.id, individual.id]) {
      const fit = models?.[id]?.individual
      if (fit?.length) side.switches.set(id, fit)
    }
    // Augmented inverse-propensity estimate of the paired policy difference.
    // The same fitted stratum means are used for both policies. The residual
    // correction uses only the observed arm and its *marginal* probability.
    let delta = individual.netCents! - baseline.netCents!
    const matching = action === individual.id ? 1 : action === baseline.id ? 0 : -1
    if (matching >= 0) {
      const arm = overlap[matching]
      arm.mass += (count * target) / probability
      arm.squared += count * (target / probability) ** 2
      const prediction = matching ? individual.netCents! : baseline.netCents!
      delta += ((matching ? 1 : -1) * (net - prediction)) / probability
    }
    delta *= target
    side.sum += delta * count
    side.squares += delta ** 2 * count
    squares += delta ** 2 * count
  }
  function decide(minimum: number, review = false): SegmentGate {
    const n = folds[0].n + folds[1].n
    const mass = folds[0].mass + folds[1].mass
    const gainCents = mass ? (folds[0].sum + folds[1].sum) / mass : 0
    const result: SegmentGate = {
      n,
      changed,
      gainCents,
      lowerCents: null,
      reason: 'insufficient',
      enabled: false,
    }
    if (
      folds.some((side) => !side.mass2 || side.mass ** 2 / side.mass2 + 1e-9 < Math.max(minimum, 100)) ||
      !Number.isFinite(squares)
    )
      return result
    if (!changed) return { ...result, reason: 'no_gain', lowerCents: 0 }
    // Very rare actions can otherwise dominate the entire validation result.
    if (overlap.some((a) => !a.squared || a.mass ** 2 / a.squared < 20)) return result
    const se = (Math.sqrt(Math.max(0, squares / n - ((gainCents * mass) / n) ** 2) / (n - 1)) * n) / mass
    // A conservative decision score, not a formal confidence interval:
    // the two fitted policies need not be independent.
    const lowerCents = gainCents - 1.645 * se
    const enabled = lowerCents > 0 && folds.every((side) => side.sum > 0)
    // A strict payoff-only gate can miss reproducible heterogeneity when
    // few changed actions are observed. Require a positive pooled net gain,
    // no clear reversal, and the SAME action, feature and slope direction.
    if (
      (review || !enabled) &&
      gainCents > 0 &&
      folds.every(
        (side) =>
          side.sum +
            1.645 * Math.sqrt(Math.max(0, (side.squares * side.n - side.sum ** 2) / (side.n - 1))) >
          0,
      )
    ) {
      for (const [action, terms] of folds[0].switches) {
        const other = folds[1].switches.get(action)
        const match = terms.find((t) =>
          other?.some((u) => {
            if (u.feature !== t.feature || t.slope * u.slope <= 0) return false
            if (!review) return true
            const z1 = Math.abs(t.slope) / Math.sqrt(t.variance),
              z2 = Math.abs(u.slope) / Math.sqrt(u.variance)
            return Math.min(z1, z2) > 1.645 && (z1 + z2) / Math.SQRT2 > 3.29
          }),
        )
        if (match)
          return {
            ...result,
            lowerCents,
            enabled: true,
            reason: 'gain',
            [review ? 'recovered' : 'replicated']: { action, feature: match.feature },
          }
      }
    }
    return {
      ...result,
      lowerCents,
      enabled: enabled && !review,
      reason: enabled && !review ? 'gain' : 'no_gain',
    }
  }
  return { observe, decide }
}

// Use net opportunity cost so that cheaper but ineffective actions are not
// favoured over genuinely competitive actions. Preserve randomized support.
export function explorationMix(scores: Score[], best: string, mature: boolean) {
  const value = (s: Score) => s.uplift?.effectCents ?? 0
  const winner = value(scores.find((s) => s.id === best)!)
  const scale = Math.max(1, ...scores.map((s) => Math.abs(s.netCents ?? 0) * 0.05))
  const weights = scores.map((s) => {
    const loss = Math.max(0, winner - value(s))
    return mature ? 0.2 + 0.8 / (1 + (loss / scale) ** 2) : 1
  })
  const total = weights.reduce((s, w) => s + w, 0)
  return Object.fromEntries(scores.map((s, i) => [s.id, weights[i] / total]))
}
