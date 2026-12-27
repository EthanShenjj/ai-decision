import { day } from './domain'
import { monitorWindow, type Sample, type Monitor } from './continual'

type Window = ReturnType<typeof monitorWindow>
function pool(windows: Map<string, Window>, latest: number, minimum: number) {
  let xx = 0,
    xy = 0,
    variance = 0,
    n = 0,
    groups = 0
  for (const w of windows.values()) {
    if (w.end < latest - 7 * day || w.monitor.responseN < minimum || w.signal.xx <= 0) continue
    // Each numerator and denominator was centered within segment AND action.
    // Pooled calibration can corroborate a local alarm but cannot cause one alone.
    xx += w.signal.xx
    xy += w.signal.xy
    variance += w.signal.variance
    n += w.monitor.responseN
    groups++
  }
  return groups >= 2 && n >= 500 && xx > 0 ? { ratio: xy / xx, se: Math.sqrt(variance) / xx } : null
}

export function rapidWindows(samples: Map<string, Sample[]>, limit: number, minimum: number) {
  const long = new Map<string, Window>()
  const short = new Map<string, Window>()
  let end = -Infinity
  for (const [key, rows] of samples) {
    const w = monitorWindow(rows, limit, minimum)
    long.set(key, w)
    short.set(key, monitorWindow(rows, limit, minimum, 15, 30))
    end = Math.max(end, w.end)
  }
  const required = Math.max(minimum, 120)
  const recent = pool(short, end, required)
  const month = pool(long, end, required)
  for (const [key, w] of long) {
    const quick = short.get(key)!
    const m = w.monitor
    const usable = w.end >= end - 7 * day
    const local = quick.monitor.responseN >= required ? quick : w
    const cohort = usable ? (local === quick ? recent : month) : null
    const ratio = local.monitor.responseRatio
    const se = local.signal.xx ? Math.sqrt(local.signal.variance) / local.signal.xx : Infinity
    const enough = usable && local.monitor.responseN >= required && ratio !== null && se < 1
    const sharedDrop = !!(
      enough &&
      cohort &&
      cohort.ratio + 1.05 * cohort.se < 0.65 &&
      ratio + 0.55 * se < 0.7
    )
    const localDrop = !!(enough && ratio + 1.645 * se < 0.5 && local.monitor.responseN >= 300)
    const drop = sharedDrop || localDrop
    const clearGain = quick.positive || w.positive
    let recovery: NonNullable<Monitor['fast']>['recovery'] = 'none'
    if (w.state === 'active' && m.status !== 'fallback') {
      if (quick.monitor.upperCents !== null && quick.monitor.upperCents < 0) {
        m.status = 'fallback'
        m.trigger = 'net'
      } else if (drop && !clearGain) {
        m.status = 'fallback'
        m.trigger = sharedDrop ? 'shared' : 'response'
      }
    }
    if (w.state === 'fallback') {
      // Require fresh randomized evidence within this pause. The faster
      // re-entry is provisional, with a smaller treatment adjustment.
      const trial = quick.monitor.meanCents !== null ? quick : w
      const gain = trial.monitor.meanCents
      const localRebound =
        enough &&
        ratio - 0.84 * se > 0.18 &&
        (ratio - 1.645 * se > 0.25 || !!(cohort && cohort.ratio - 0.84 * cohort.se > 0.4))
      const harm = m.upperCents !== null && m.upperCents < 0
      if (!drop && !harm && (m.status === 'restored' || (quick.positive && localRebound))) {
        m.status = 'restored'
        m.trigger = 'positive'
        recovery = 'net'
      } else if (!drop && !harm && localRebound && gain !== null && gain > 0) {
        m.status = 'restored'
        m.trigger = 'rebound'
        recovery = 'calibration'
      } else {
        m.status = 'fallback'
        m.trigger = 'hold'
      }
      if (m.status === 'restored' && trial === quick) {
        m.n = quick.monitor.n
        m.meanCents = quick.monitor.meanCents
        m.upperCents = quick.monitor.upperCents
      }
    }
    // A noisy calibration is shrunk towards the fitted contrast, never
    // inverted. Keep the full challenger visible to the randomized audit.
    let gainScale = 1
    if (recovery === 'calibration') gainScale = 0.8
    else if (w.state === 'active' && m.status !== 'fallback' && enough) {
      const trust = 0.16 / (0.16 + se * se)
      gainScale = Math.max(0.65, Math.min(1.1, 1 + trust * (ratio - 1)))
    }
    m.weight = m.status === 'fallback' ? 0.35 : m.meanCents !== null && m.meanCents < 0 ? 0.7 : 1
    m.exploration = limit * (m.status === 'stable' ? 0.3 : 1)
    m.fast = {
      gainScale,
      pooledRatio: cohort?.ratio ?? null,
      recentN: local.monitor.responseN,
      recentWeight: 1.5,
      recovery,
    }
  }
  return long
}

export function recentFactor(at: number | undefined, w: Window) {
  if (!Number.isFinite(w.end)) return 1
  if (at == null || at <= w.cutoff) return w.monitor.weight
  return at > w.end - 30 * day ? 1.5 : 1.25
}
