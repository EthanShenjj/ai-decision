import { check, day, type ActionGuardLog, type ActionHealth, type Score } from './domain'
import type { Sample } from './continual'
import { locked } from './resilience'

type Moment = { n: number; sum: number; squares: number }
const moment = (): Moment => ({ n: 0, sum: 0, squares: 0 })
function add(m: Moment, x: number, n: number) {
  m.n += n
  m.sum += n * x
  m.squares += n * x * x
}
const se = (m: Moment) =>
  m.n > 1 ? Math.sqrt(Math.max(0, m.squares - (m.sum * m.sum) / m.n) / (m.n * (m.n - 1))) : Infinity

// Factual deviations from pre-draw forecasts. These are risk signals in the
// assigned population, not randomized estimates of pairwise superiority.
export function actionHealth(
  rows: Sample[],
  end: number,
  minimum: number,
  cap: number,
): Record<string, ActionHealth> {
  const windows = new Map<string, { short: Moment; long: Moment; edge: Moment; shortEdge: Moment }>()
  for (const { at, log, net, count } of rows) {
    const g = log.guard
    if (!g || g.forecastCents == null || at > end || at <= end - 90 * day || log.action === 'no_action')
      continue
    check(
      Number.isFinite(g.forecastCents) &&
        Number.isFinite(net) &&
        (g.edgeCents == null || Number.isFinite(g.edgeCents)),
      'TRAINING_INVALID',
    )
    let a = windows.get(log.action)
    if (!a) {
      a = { short: moment(), long: moment(), edge: moment(), shortEdge: moment() }
      windows.set(log.action, a)
    }
    const diff = net - g.forecastCents
    add(a.long, diff, count)
    if (at > end - 45 * day) add(a.short, diff, count)
    if (g.expensive && g.edgeCents != null) {
      add(a.edge, diff + g.edgeCents, count)
      if (at > end - 45 * day) add(a.shortEdge, diff + g.edgeCents, count)
    }
  }
  const required = Math.max(minimum, 80)
  return Object.fromEntries(
    Array.from(windows, ([id, a]) => {
      const r = a.short.n >= required ? a.short : a.long
      const risk = a.shortEdge.n >= required ? a.shortEdge : a.edge
      const residualCents = r.sum / r.n
      const alarm = r.n >= required && residualCents + 1.645 * se(r) < -cap * 0.0025
      const stop = risk.n >= required && risk.sum / risk.n + 1.645 * se(risk) < 0
      const point: ActionHealth = {
        n: r.n,
        residualCents,
        penaltyCents: alarm ? Math.max(0, -residualCents - 0.84 * se(r)) : 0,
        status: stop ? 'stop' : alarm ? 'decay' : 'watch',
      }
      return [id, point]
    }),
  )
}

const price = (s: Score) => s.expectedCosts?.totalCents ?? 0
const effect = (s: Score) => s.uplift?.effectCents
export function expensive(s: Score, cap: number) {
  return s.id !== 'no_action' && price(s) >= Math.max(cap * 0.005, (s.expectedCents ?? 0) * 0.1)
}

export function advantage(s: Score, scores: Score[]) {
  const base = effect(s)
  if (base == null || s.id === 'no_action') return null
  let rival = 0
  for (const other of scores) {
    if (price(other) >= price(s) || other.uplift?.guarded) continue
    rival = Math.max(rival, effect(other) ?? 0)
  }
  return base - rival
}

// Re-rank each model and its own protected alternative on the same legal
// set. Do not discount net twice: the buffer is bounded by uncertainty.
export function guardScores(
  scores: Score[],
  health: Record<string, ActionHealth> | undefined,
  cap: number,
  uncertainty: (id: string) => number,
  resilient = false,
) {
  let winner = 'no_action',
    top = 1e-12
  for (const s of scores)
    if (s.draw > top) {
      winner = s.id
      top = s.draw
    }
  let reason: ActionGuardLog['reason'] = 'none'
  for (const s of scores) {
    if (s.id === 'no_action' || s.draw <= 0) continue
    const stats = health?.[s.id]
    const risk = expensive(s, cap)
    // Keep a small uncertainty reserve in ordinary operation. React strongly
    // only to independently observed deterioration in settled outcomes.
    const loss = risk ? Math.min((resilient ? 0.08 : 0.35) * price(s), 1.28 * uncertainty(s.id)) : 0
    const penalty = stats?.penaltyCents ?? 0
    if (s.id === winner)
      reason = stats?.status === 'stop' ? 'stop' : penalty > 0 ? 'decay' : loss > 0 ? 'margin' : 'none'
    const buffer =
      stats?.confirmation === 'pending'
        ? Math.min(penalty + loss, stats.lossLimitCents ?? 0)
        : penalty + loss
    s.draw = stats?.status === 'stop' || locked(stats) ? 0 : Math.max(0, s.draw - buffer / cap)
  }
  return { original: winner, reason }
}

// Preserve non-zero support for review, but never redirect a targeted draw
// to a stopped arm. Explicit uniform assignment stays uniform.
export function reviewShares(
  ids: string[],
  shares: Record<string, number>,
  health: Record<string, ActionHealth> | undefined,
) {
  if (!health || !ids.some((id) => health[id]?.status === 'stop')) return shares
  const weights = ids.map((id) => shares[id] * (health[id]?.status === 'stop' ? 0.1 : 1))
  const total = weights.reduce((n, x) => n + x, 0)
  return Object.fromEntries(ids.map((id, i) => [id, weights[i] / total]))
}
