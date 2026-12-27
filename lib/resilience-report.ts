import type { ResilienceScenario, ResilienceStudy, Trajectory, resiliencePairs } from './coffee-learning'
import { buildGuardReport, guardRows } from './guard-report'
import { locked } from './resilience'

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0)
const count = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length

// Count a model comparison once, even if the same decision appears in
// several rolling snapshots. Unobserved end-of-horizon evidence stays censored.
function diagnostics(paths: Trajectory[]) {
  const pairs = new Map<
    string,
    { n: number; assessed: boolean; won: boolean; extended: boolean; promoted: boolean }
  >()
  let occasions = 0,
    freshAlerts = 0,
    held = 0,
    sparse = 0,
    eligible = 0,
    raw = 0,
    calibrated = 0,
    reviewed = 0,
    reviewCost = 0,
    targetCost = 0,
    reviewMass = 0
  for (const p of paths) {
    const prior = new Set<string>()
    for (const [t, m] of p.months.entries()) {
      for (const [segment, g] of Object.entries(m.groups)) {
        const log = g.guard!,
          monitor = g.monitor!,
          v = monitor.memory!
        const key = (ver: string) => [p.seed, segment, ver].join('/')
        if (v.saved) {
          const k = key(v.version) + '/' + v.saved
          const pair = pairs.get(k) ?? {
            n: 0,
            assessed: false,
            won: false,
            extended: false,
            promoted: false,
          }
          // A challenger can first clear the hurdle on the final batch
          // before a rebuild. This is distinct from a live serving switch.
          const prev = p.months[t - 1]?.groups[segment].monitor?.memory
          if (prev?.saved && prev.version === v.saved && prev.saved !== v.saved) {
            const replaced = pairs.get(key(prev.version) + '/' + prev.saved)
            if (replaced) {
              replaced.promoted = true
              replaced.assessed = true
            }
          }
          pair.n += g.contests!
          pair.assessed ||= v.lowerCents != null
          pair.won ||= v.selected === 'current'
          pair.extended ||= v.version !== 'Q' + (1 + Math.floor(t / 6))
          if (v.selected === 'current' && (v.lowerCents ?? 0) <= 0) throw Error('未通过择优门槛')
          pairs.set(k, pair)
        }
        const a = monitor.actions ?? {}
        for (const id of Object.keys(a)) {
          const h = a[id]
          const flag = segment + '/' + id
          if (h.status !== 'watch') {
            occasions++
            if (!prior.has(flag)) freshAlerts++
            prior.add(flag)
          }
          if (locked(h)) {
            held++
            if (h.n < 100) sparse++
            if (log.checks?.[id]?.regular) throw Error('保护期间出现常规分配')
          }
        }
        for (const previous of prior) {
          if (previous.startsWith(segment + '/')) {
            const id = previous.slice(segment.length + 1)
            if (!a[id] || a[id].status === 'watch') prior.delete(previous)
          }
        }
        reviewed += log.reviewed ?? 0
        reviewMass += log.reviewMass ?? 0
        reviewCost += log.reviewCost ?? 0
        targetCost += log.targetCost ?? 0
        for (const cell of Object.values(log.checks ?? {})) {
          if (cell.n < 100) continue
          eligible += cell.n
          raw += Math.abs(cell.raw)
          calibrated += Math.abs(cell.calibrated)
        }
      }
    }
  }
  const compared = [...pairs.values()].filter((p) => p.n > 0)
  const scale = 20000 / (paths.length * 24 * 2500)
  return {
    occasions,
    freshAlerts,
    held,
    sparse,
    reviewed,
    reviewMass,
    reviewCost: reviewCost * scale,
    targetCost: targetCost * scale,
    eligible,
    raw: eligible ? raw / eligible : null,
    calibrated: eligible ? calibrated / eligible : null,
    compared: compared.length,
    assessed: count(compared, (p) => p.assessed),
    won: count(compared, (p) => p.won),
    promoted: count(compared, (p) => p.promoted),
    extended: count(compared, (p) => p.extended),
  }
}

const affected = [
  ['首单新客', 'menu', '新品推送'],
  ['临近升级', 'gift', '赠品短信'],
  ['加购未付', 'gift', '赠品短信'],
] as const
function recoveryAudit(study: ResilienceStudy) {
  for (const side of [study.runs, study.prior]) {
    for (const [i, p] of side.rebound.entries()) {
      const other = side.shock[i]
      if (
        p.seed !== other.seed ||
        JSON.stringify(p.months.slice(0, 16)) !== JSON.stringify(other.months.slice(0, 16))
      )
        throw Error('渠道恢复前历史不同')
      for (const [name, g] of Object.entries(p.months[16].groups))
        if (JSON.stringify(g.monitor) !== JSON.stringify(other.months[16].groups[name].monitor))
          throw Error('提前感知恢复')
    }
  }
  return affected.map(([segment, id, action]) => {
    const series = (p: Trajectory) =>
      p.months.map((m) => {
        const g = m.groups[segment]
        const h = g.monitor?.actions?.[id]
        const a = g.guard!
        return {
          assigned: a.assigned[id] ?? 0,
          regular: a.checks?.[id]?.regular ?? 0,
          review: a.checks?.[id]?.reviewed ?? 0,
          phase: h?.phase,
          locked: locked(h),
        }
      })
    type Series = ReturnType<typeof series>
    const volume = (s: Series, start = 16, end = 24) => sum(s.slice(start, end), (x) => x.assigned)
    // A common volume threshold supports comparison with the previous
    // policy, which did not have an explicit staged release indicator.
    const restored = (s: Series) => {
      const threshold = Math.max(1, volume(s, 0, 8) / 16)
      const t = s.findIndex(
        (x, i) => i >= 16 && i < 23 && x.assigned >= threshold && s[i + 1].assigned >= threshold,
      )
      return t < 0 ? null : (t - 16) * 15
    }
    const records = study.runs.rebound.map((p, i) => {
      const back = series(p),
        flat = series(study.runs.shock[i]),
        before = series(study.prior.rebound[i]),
        low = series(study.prior.shock[i])
      const delay = (xs: Series, test: (x: Series[number]) => boolean) => {
        const j = xs.slice(16).findIndex(test)
        return j === -1 ? null : j * 15
      }
      const first = flat.findIndex((x, t) => t > 8 && t <= 16 && x.locked)
      return {
        seed: p.seed,
        eligible: back[16].locked,
        already: flat[8].locked,
        lockDays: first < 0 ? null : (first - 8) * 15,
        trial: delay(back, (x) => x.phase === 'trial'),
        ramp: delay(back, (x) => x.phase === 'ramp'),
        release: delay(back, (x) => x.phase === 'released'),
        regular: delay(back, (x) => x.regular > 0),
        falseRelease: delay(flat, (x) => x.phase === 'released'),
        held: restored(back),
        falseReturn: restored(flat),
        oldHeld: restored(before),
        oldFalse: restored(low),
        original: volume(back, 0, 8),
        middle: volume(back, 8, 16),
        back: volume(back),
        flat: volume(flat),
        oldBack: volume(before),
        oldFlat: volume(low),
        reviewBack: sum(back.slice(16), (x) => x.review),
        reviewFlat: sum(flat.slice(16), (x) => x.review),
      }
    })
    const clean = records.filter((p) => !p.already)
    const risk = records.filter((p) => p.eligible)
    const periods = Array.from({ length: 8 }, (_, index) => {
      const t = index + 16
      const stats = (ps: Trajectory[]) => {
        const xs = ps.map((p) => series(p)[t])
        return {
          assigned: sum(xs, (x) => x.assigned),
          reviewed: sum(xs, (x) => x.review),
          locked: count(xs, (x) => x.locked),
          released: count(xs, (x) => x.phase === 'released'),
        }
      }
      return {
        back: stats(study.runs.rebound),
        flat: stats(study.runs.shock),
        oldBack: stats(study.prior.rebound),
        oldFlat: stats(study.prior.shock),
      }
    })
    return {
      segment,
      id,
      action,
      records,
      periods,
      clean: clean.length,
      detected: count(clean, (p) => p.lockDays != null && p.lockDays <= 30),
      eligible: risk.length,
      wait: risk.length ? sum(risk, (p) => p.release ?? 105) / risk.length : null,
      by60: count(risk, (p) => p.release != null && p.release <= 60),
      by90: count(risk, (p) => p.release != null && p.release <= 90),
      released: count(risk, (p) => p.release !== null),
      regular: count(risk, (p) => p.regular !== null),
      sustained: count(risk, (p) => p.held !== null),
      falseRelease: count(risk, (p) => p.falseRelease !== null),
      allBack: count(records, (p) => p.held !== null),
      allFlat: count(records, (p) => p.falseReturn !== null),
      oldBack: count(records, (p) => p.oldHeld !== null),
      oldFlat: count(records, (p) => p.oldFalse !== null),
      backN: sum(records, (p) => p.back),
      flatN: sum(records, (p) => p.flat),
      oldBackN: sum(records, (p) => p.oldBack),
      oldFlatN: sum(records, (p) => p.oldFlat),
    }
  })
}

export function resilienceReport(
  study: ResilienceStudy,
  labels: Record<ResilienceScenario, string>,
  paired: typeof resiliencePairs,
) {
  const core = buildGuardReport(study, labels, paired, true)
  const cases = core.cases.map((s) => ({ ...s, diagnostics: diagnostics(study.runs[s.id]) }))
  const prior = core.prior.map((p) => ({ ...p, diagnostics: diagnostics(study.prior[p.id]) }))
  return { ...core, cases, prior, actions: recoveryAudit(study) }
}
export type ResilienceReport = ReturnType<typeof resilienceReport>
export function resilienceRows(r: ResilienceReport) {
  const rows = guardRows(r)
  rows[0].push(
    '新增预警次数(全年)',
    '持续保护分群动作期(全年)',
    '随机复查次数(全年)',
    '有分歧模型对(全年)',
    '样本达标模型对(全年)',
    '新模型获选模型对(全年)',
  )
  for (const row of rows.slice(1)) {
    const d = r.cases.find((s) => s.name === row[1])!.diagnostics
    row.push(d.freshAlerts, d.held, d.reviewed, d.compared, d.assessed, d.won)
  }
  return rows
}
