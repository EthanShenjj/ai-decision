import { day, type ActionHealth } from './domain'
import type { Sample } from './continual'
import { locked, resilientHealth } from './resilience'

function moments(rows: Sample[], value: (s: Sample) => number) {
  let n = 0,
    sum = 0,
    squares = 0
  for (const row of rows) {
    const x = value(row)
    n += row.count
    sum += row.count * x
    squares += row.count * x * x
  }
  const mean = n ? sum / n : 0
  const variance = n > 1 ? Math.max(0, (squares - sum * mean) / (n - 1)) : 0
  return { n, mean, variance, se: n > 1 ? Math.sqrt(variance / n) : Infinity }
}
const residual = (s: Sample) => s.net - s.log.guard!.forecastCents!
const edge = (s: Sample) => residual(s) + s.log.guard!.edgeCents!

// Keep the slow path, including relapse and immutable low/reference anchors.
// Neither the scenario label nor the simulator's expected payoff enters here.
export function swiftHealth(
  rows: Sample[],
  end: number,
  minimum: number,
  cap: number,
  previous: Record<string, ActionHealth> = {},
) {
  const result = resilientHealth(rows, end, minimum, cap, previous)
  for (const [id, h] of Object.entries(result)) {
    const old = previous[id]
    if (!locked(old) && h.status === 'watch') continue
    const recent = rows.filter(
      ({ at, log }) =>
        at > end - 15 * day &&
        at <= end &&
        log.action === id &&
        log.guard?.forecastCents != null &&
        (old?.phase !== 'released' || at > old.since!),
    )
    if (locked(old)) {
      if (end - old.since! < 7 * day || h.phase === 'released') continue
      const checks = recent.filter(
        ({ at, log }) =>
          at > old.since! &&
          log.exploring &&
          log.guard?.reviewed &&
          log.guard.reviewAction === id &&
          log.guard.edgeCents != null,
      )
      const probe = moments(checks, (s) => s.net)
      if (probe.n < Math.max(10, Math.ceil(minimum / 10))) continue
      const gain = probe.mean - old.floorCents!
      const gap = Math.max(cap * 0.005, old.referenceCents! - old.floorCents!)
      // Standardize against the adverse regime, allowing for uncertainty in
      // its frozen mean and for a degenerate or sparse low window.
      const variance = Math.max(
        old.lowVariance ?? probe.variance,
        0.25 * probe.variance,
        (cap * 0.005) ** 2,
      )
      const score = gain / Math.sqrt(variance * (1 / probe.n + 1 / (old.lowN ?? minimum)))
      h.recoveryScore = score
      if (
        score >= 3 &&
        gain > 0.55 * gap &&
        moments(checks, edge).mean > 0 &&
        checks.reduce((n, row) => n + (row.net > old.floorCents! ? row.count : 0), 0) >= 4
      ) {
        result[id] = {
          n: h.n,
          residualCents: h.residualCents,
          calibrationCents: h.calibrationCents,
          phase: 'released',
          status: 'watch',
          since: end,
          reviewN: probe.n,
          fastRelease: true,
          recoveryScore: score,
          penaltyCents: 0,
        }
      }
      continue
    }
    // A single noisy alarm can only change close calls. A persistent lock
    // requires disjoint support, using folds assigned independently of outcomes
    // or observations strictly after the first warning.
    const required = Math.max(30, Math.ceil(minimum * 0.35))
    function confirms(set: Sample[]) {
      const error = moments(set, residual)
      if (error.n < required) return false
      const drop = (h.calibrationCents ?? 0) - error.mean
      if (drop > Math.max(0.35 * (h.referenceCents ?? 0), 0.006 * cap + 1.96 * error.se)) return true
      if (h.status !== 'stop') return false
      const net = moments(
        set.filter((s) => s.log.guard!.expensive && s.log.guard!.edgeCents != null),
        edge,
      )
      return net.n >= required && net.mean + 1.96 * net.se < 0
    }
    const later =
      old?.confirmation === 'pending' && confirms(recent.filter((s) => s.at > old.pendingSince!))
    if (
      h.phase === 'held' &&
      (later ||
        (confirms(recent.filter((s) => s.fold === false)) &&
          confirms(recent.filter((s) => s.fold === true))))
    ) {
      const low = moments(recent, (s) => s.net)
      h.confirmation = later ? 'later' : 'split'
      h.lowVariance = low.variance
      h.lowN = low.n
    } else {
      const limit = cap * 0.0025
      result[id] = {
        n: h.n,
        residualCents: h.residualCents,
        calibrationCents: h.calibrationCents,
        status: 'decay',
        confirmation: 'pending',
        pendingSince: old?.pendingSince ?? end,
        lossLimitCents: limit,
        penaltyCents: Math.min(limit, h.penaltyCents),
      }
    }
  }
  return result
}
