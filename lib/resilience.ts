import { check, day, type ActionHealth, type SegmentGate } from './domain'
import type { Sample } from './continual'

type Memory = NonNullable<NonNullable<SegmentGate['monitor']>['memory']>
const moment = () => ({ n: 0, sum: 0, squares: 0 })
type Moment = ReturnType<typeof moment>
function add(m: Moment, value: number, count: number) {
  m.n += count
  m.sum += value * count
  m.squares += value * value * count
}
const mean = (m: Moment) => (m.n ? m.sum / m.n : 0)
const se = (m: Moment) =>
  m.n > 1 ? Math.sqrt(Math.max(0, m.squares - m.sum * mean(m)) / (m.n * (m.n - 1))) : Infinity
export const locked = (h?: ActionHealth) => !!h?.phase && h.phase !== 'released'

// Compare disjoint residual windows. A stable prediction error is part of the
// expected baseline. Never allow a sustained loss to redefine a locked baseline.
export function resilientHealth(
  rows: Sample[],
  end: number,
  minimum: number,
  cap: number,
  previous: Record<string, ActionHealth> = {},
): Record<string, ActionHealth> {
  const byAction = new Map<string, Sample[]>()
  for (const [id, h] of Object.entries(previous))
    if (locked(h) || h.phase === 'released') byAction.set(id, [])
  for (const row of rows) {
    const { at, log, net } = row
    const g = log.guard
    if (!g || g.forecastCents == null || at > end || at <= end - 90 * day || log.action === 'no_action')
      continue
    check(
      Number.isFinite(g.forecastCents) &&
        Number.isFinite(net) &&
        (g.edgeCents == null || Number.isFinite(g.edgeCents)) &&
        (!g.reviewed || g.reviewAction === log.action),
      'TRAINING_INVALID',
    )
    if (!byAction.has(log.action)) byAction.set(log.action, [])
    byAction.get(log.action)!.push(row)
  }
  const required = Math.max(80, minimum)
  return Object.fromEntries(
    Array.from(byAction, ([id, samples]) => {
      const old = previous[id]
      const held = locked(old)
      const since = old?.since ?? -Infinity
      const current = moment(),
        base = moment(),
        nowNet = moment(),
        pastNet = moment(),
        edge = moment(),
        probe = moment()
      const pastEdge = moment(),
        probeEdge = moment()
      for (const { at, log, count, net } of samples) {
        const g = log.guard!
        if (old?.phase === 'released' && at <= since) continue
        const residual = net - g.forecastCents!
        if (at > end - 15 * day) {
          add(current, residual, count)
          add(nowNet, net, count)
          if (g.expensive && g.edgeCents != null) add(edge, residual + g.edgeCents, count)
        } else {
          add(base, residual, count)
          add(pastNet, net, count)
          if (g.expensive && g.edgeCents != null) add(pastEdge, residual + g.edgeCents, count)
        }
        // Only new, explicitly randomized checks from this stage qualify.
        if (held && at > since && at > end - 30 * day && g.reviewed && g.reviewAction === id) {
          add(probe, net, count)
          if (g.edgeCents != null) add(probeEdge, residual + g.edgeCents, count)
        }
      }
      const residualCents = mean(current)
      const calibrationCents = base.n >= required ? (mean(base) * base.n) / (base.n + required) : 0
      const point: ActionHealth = {
        n: current.n,
        residualCents,
        calibrationCents,
        penaltyCents: 0,
        status: 'watch',
      }
      if (held) {
        const phase = old.phase!
        const floor = old.floorCents!
        const gap = Math.max(cap * 0.005, old.referenceCents! - floor)
        const threshold = phase === 'held' ? 0.32 : phase === 'trial' ? 0.42 : 0.52
        const confidence = phase === 'held' ? 0.84 : phase === 'trial' ? 1.04 : 1.28
        const recovered = mean(probe) - floor
        const eligible =
          probe.n >= Math.max(12, Math.ceil((required * 14) / 100)) && end - since >= 7 * day
        const safe = phase !== 'ramp' || (probeEdge.n === probe.n && mean(probeEdge) > 0)
        const advance = eligible && safe && recovered > Math.max(threshold * gap, confidence * se(probe))
        const relapse = eligible && phase !== 'held' && recovered < 0.2 * gap
        const next = advance
          ? phase === 'held'
            ? 'trial'
            : phase === 'trial'
              ? 'ramp'
              : 'released'
          : relapse
            ? 'held'
            : phase
        if (next === 'released') Object.assign(point, { phase: next, since: end, reviewN: probe.n })
        else
          Object.assign(point, {
            ...old,
            n: current.n,
            residualCents,
            reviewN: probe.n,
            phase: next,
            since: next === phase ? since : end,
          })
        return [id, point]
      }
      if (old?.phase === 'released' && end - since < 90 * day) {
        point.phase = 'released'
        point.since = since
      }
      const baselineReady = base.n >= required
      const uncertainty = Math.hypot(se(current), baselineReady ? se(base) : 0)
      const deficit = calibrationCents - residualCents
      const threshold = baselineReady ? 2.75 : 3.5
      const drop = current.n >= required && deficit > cap * 0.006 + threshold * uncertainty
      const loss = edge.n >= required && mean(edge) + 2.58 * se(edge) < 0
      const severe = drop && deficit > cap * 0.012
      const sustainedLoss = loss && pastEdge.n >= required && mean(pastEdge) + 2.58 * se(pastEdge) < 0
      if (severe || (drop && loss) || sustainedLoss) {
        point.status = loss ? 'stop' : 'decay'
        point.phase = 'held'
        point.since = end
        point.reviewN = 0
        point.floorCents = mean(nowNet)
        point.referenceCents = Math.max(
          mean(nowNet) + deficit * 0.75,
          baselineReady ? mean(pastNet) : mean(nowNet) + deficit,
        )
        point.penaltyCents = Math.max(0, deficit)
      } else if (drop) {
        point.status = 'decay'
        point.penaltyCents = deficit - 1.645 * uncertainty
      }
      return [id, point]
    }),
  )
}

// Each candidate retains support. When several arms are paused their reviews
// share a single envelope, leaving room for ordinary exploration and audits.
export function reviewBudget(
  ids: string[],
  health: Record<string, ActionHealth> | undefined,
  base: number,
  limit: number,
  swift = false,
) {
  if (!health || !base || limit >= 1) return
  const arms = ids.filter((id) => id !== 'no_action' && locked(health[id]))
  if (!arms.length) return
  const weights = arms.map((id) =>
    health[id].phase === 'ramp'
      ? 0.96
      : health[id].phase === 'trial'
        ? swift
          ? 0.92
          : 0.75
        : swift
          ? 0.82
          : 0.46,
  )
  const total = weights.reduce((n, x) => n + x, 0)
  const amount = Math.min(0.96, total) * limit
  const rate = Math.min(limit, Math.max(base, amount + Math.min(base, 0.04 * limit)))
  const mass = Math.min(amount, rate - 0.04 * base)
  return {
    rate,
    ordinary: rate - mass,
    mass,
    shares: Object.fromEntries(arms.map((id, i) => [id, weights[i] / total])) as Record<string, number>,
  }
}

// Spend scarce disagreement draws on the under-sampled challenger. Once the
// interval separates, retain a small check instead of spending the full cap.
export function contestBudget(memory: Memory, usingSaved: boolean, minimum: number) {
  const support = (usingSaved ? memory.currentESS : memory.historyESS) ?? 0
  const ready = memory.lowerCents != null && memory.meanCents != null
  const clear = ready && (memory.lowerCents! > 0 || 2 * memory.meanCents! - memory.lowerCents! < 0)
  const scarce = support < 6 || memory.compared < Math.max(50, minimum)
  const share = clear ? 0.25 : scarce ? 1 : Math.max(0.5, Math.min(1, 12 / Math.max(1, support)))
  return { share, priority: clear ? 0.4 : scarce ? 0.92 : 0.75 }
}
