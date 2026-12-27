import { check, day } from './domain'
import { monitorWindow, type Sample, type Monitor } from './continual'
import type { UpliftModel } from './uplift'
import { normalizedContrast, type Disagreement } from './model-verification'

type Arms = UpliftModel[string]
type Verdict = NonNullable<Monitor['memory']>
export type Archive = {
  version: string
  since: number
  saved?: { id: string; arms: Arms }
  usingSaved: boolean
  extended?: boolean
}
export type Lineage = { version: string; previous?: UpliftModel }

// Only compare recommendations locked before the draw. The randomized
// policy can also select a third action. Both predictions still contribute.
export function compareVersions(
  rows: Sample[],
  version: string,
  saved: string,
  end: number,
  minimum: number,
  resilient = false,
  swift = false,
) {
  const paired: Disagreement[] | undefined = swift ? [] : undefined
  let n = 0,
    sum = 0,
    squares = 0
  const mass = [0, 0],
    square = [0, 0]
  let pause = -Infinity
  for (const row of rows)
    if (row.at <= end && row.log.tracking?.state === 'fallback') pause = Math.max(pause, row.at)
  for (const { log, net, count, at } of rows) {
    const c = log.contest
    if (
      !c ||
      c.version !== version ||
      c.saved !== saved ||
      at <= Math.max(end - (resilient ? 180 : 90) * day, pause) ||
      at > end
    )
      continue
    const arm = log.action === c.current ? 0 : log.action === c.history ? 1 : -1
    check(
      c.current !== c.history &&
        log.candidates.includes(c.current) &&
        log.candidates.includes(c.history) &&
        c.currentP > 0 &&
        c.historyP > 0 &&
        c.currentP + c.historyP <= 1 + 1e-9 &&
        Number.isFinite(c.currentNet) &&
        Number.isFinite(c.historyNet) &&
        (arm < 0
          ? log.probability + c.currentP + c.historyP <= 1 + 1e-9
          : Math.abs(log.probability - (arm ? c.historyP : c.currentP)) < 1e-9),
      'TRAINING_INVALID',
    )
    let delta = c.currentNet - c.historyNet
    if (paired) {
      check(
        version !== saved &&
          Number.isFinite(at) &&
          Number.isSafeInteger(count) &&
          count > 0 &&
          Number.isFinite(net) &&
          log.candidates.includes(log.action) &&
          log.probability > 0 &&
          Number.isFinite(1 / log.probability),
        'TRAINING_INVALID',
      )
      paired.push({
        at,
        count,
        arm,
        contrast: delta,
        inverse: 1 / log.probability,
        residual: arm < 0 ? 0 : net - (arm ? c.historyNet : c.currentNet),
      })
    }
    if (arm >= 0) {
      const p = log.probability
      delta += ((arm ? -1 : 1) * (net - (arm ? c.historyNet : c.currentNet))) / p
      mass[arm] += count / p
      square[arm] += count / (p * p)
    }
    n += count
    sum += count * delta
    squares += count * delta * delta
  }
  const effective = mass.map((m, i) => (square[i] > 0 ? (m * m) / square[i] : 0))
  const enough = n >= Math.max(50, minimum) && effective.every((n) => n + 1e-9 >= 6)
  const meanCents = enough ? sum / n : null
  if (paired) {
    // Permit pooling a sparse trial across quarters, but stale wins alone
    // cannot authorize a switch. Require recent factual feedback for both arms.
    const fresh = paired.filter((x) => x.at > end - 45 * day)
    const active = fresh.some((x) => x.arm === 0) && fresh.some((x) => x.arm === 1)
    const all = enough && active ? normalizedContrast(paired, minimum) : null
    const recent = all && normalizedContrast(fresh, minimum)
    const recentReversal = !!recent && recent.upper < 0
    // Don't promote on estimator disagreement or a well-supported recent loss.
    // Keep the unmodified lower bound for a losing or inconclusive challenger.
    const allow = Number.isFinite(meanCents) && (meanCents ?? 0) > 0 && !recentReversal
    return {
      compared: n,
      meanCents: all?.mean ?? null,
      lowerCents: all ? (allow ? all.lower : Math.min(0, all.lower)) : null,
      currentESS: effective[0],
      historyESS: effective[1],
      rawMeanCents: meanCents,
      balancedMeanCents: all?.mean ?? null,
      recentReversal,
    }
  }
  const lowerCents =
    meanCents === null
      ? null
      : meanCents - 1.645 * Math.sqrt(Math.max(0, squares - (sum * sum) / n) / (n * (n - 1)))
  return {
    compared: n,
    meanCents,
    lowerCents,
    ...(resilient && { currentESS: effective[0], historyESS: effective[1] }),
  }
}

function qualified(arms: Arms) {
  const gate = arms.no_action?.gate
  return !!(gate?.enabled && gate.gainCents > 0 && Object.values(arms).some((a) => a.individual?.length))
}
// Keep one immutable validated incumbent per segment. Strip earlier archives
// and mutable monitoring metadata so serialized models never form a chain.
function save(arms: Arms, id: string) {
  const { archive: _, gate, ...control } = arms.no_action
  const { monitor: __, ...qualification } = gate!
  return { id, arms: { ...arms, no_action: { ...control, gate: qualification } } }
}

export function archiveForFit(
  previous: Arms | undefined,
  version: string,
  rows: Sample[],
  end: number,
  minimum: number,
  resilient = false,
  swift = false,
): Archive {
  const prior = previous?.no_action?.archive
  let saved = prior?.saved
  if (previous && prior && qualified(previous)) {
    const result = saved
      ? compareVersions(rows, prior.version, saved.id, end, minimum, resilient, swift)
      : null
    if (!saved || (result?.lowerCents ?? 0) > 0) saved = save(previous, prior.version)
  }
  return { version, saved, usingSaved: !!saved, since: Number.isFinite(end) ? end : 0 }
}

// Always run current alarms, even with a historical winner. No historical
// status, exploration settings, or candidate permissions are restored.
export function evaluateArchive(
  arms: Arms,
  archive: Archive,
  window: ReturnType<typeof monitorWindow>,
  rows: Sample[],
  minimum: number,
  limit: number,
  resilient = false,
  swift = false,
) {
  const { saved, version } = archive
  const m = window.monitor
  const fast = m.fast
  const result = saved
    ? compareVersions(rows, version, saved.id, window.end, minimum, resilient, swift)
    : { compared: 0, meanCents: null, lowerCents: null }
  const use = !!saved && (result.lowerCents ?? 0) <= 0
  const selected = use ? saved!.arms : arms
  let review: Verdict['review'] = 'none'
  if (m.status === 'fallback' && fast) {
    // Low-cost first pass. Re-open only when the current pause itself
    // supplies both arms and a fresh, segment-local response rebound.
    const recent = monitorWindow(rows, limit, minimum, 15, 30, 5)
    const s = recent.signal
    const ratio = recent.monitor.responseRatio
    const recovering =
      window.state === 'fallback' &&
      recent.monitor.responseN >= Math.max(120, minimum) &&
      ratio != null &&
      s.xx > 0 &&
      ratio - (1.28 * Math.sqrt(s.variance)) / s.xx > 0.25
    const harm = m.upperCents !== null && m.upperCents < 0
    if (
      use &&
      recovering &&
      !harm &&
      qualified(selected) &&
      recent.monitor.meanCents !== null &&
      recent.monitor.meanCents > 0
    ) {
      m.status = 'restored'
      m.trigger = 'rebound'
      m.n = recent.monitor.n
      m.meanCents = recent.monitor.meanCents
      m.upperCents = recent.monitor.upperCents
      fast.recovery = 'memory'
      fast.gainScale = 0.85
    } else review = recovering ? 'verify' : 'quiet'
  }
  if (m.status === 'restored' && !qualified(selected)) {
    m.status = 'fallback'
    m.trigger = 'hold'
    review = 'quiet'
    if (fast) {
      fast.recovery = 'none'
      fast.gainScale = 1
    }
  }
  // The general exploration floor still applies. Never expand the user's cap.
  if (m.status === 'fallback') m.exploration = limit * (review === 'verify' ? 0.65 : 0.25)
  m.memory = {
    version,
    saved: saved?.id,
    selected: m.status === 'fallback' ? 'paused' : use ? 'history' : 'current',
    review,
    ...result,
  }
  return { ...archive, usingSaved: use }
}
