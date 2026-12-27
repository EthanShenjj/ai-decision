import type { resilienceLabels, resiliencePairs, ResilienceStudy, Trajectory } from './coffee-learning'
import { resilienceReport, resilienceRows } from './resilience-report'
import { locked } from './resilience'
import type { coffeeVerification } from './coffee-verification'

function audit(paths: Trajectory[]) {
  let pending = 0,
    split = 0,
    later = 0,
    fast = 0,
    switches = 0,
    loss = 0,
    max = 0
  const reversed = new Set<string>(),
    disagree = new Set<string>()
  for (const p of paths) {
    for (const [t, m] of p.months.entries()) {
      for (const [segment, g] of Object.entries(m.groups)) {
        const prior = p.months[t - 1]?.groups[segment].monitor?.actions
        const v = g.monitor!.memory!,
          log = g.guard!
        switches += log.pendingSwitches ?? 0
        loss += log.pendingLoss ?? 0
        max = Math.max(max, log.maxPendingLoss ?? 0)
        if (v.saved) {
          const key = [p.seed, segment, v.version, v.saved].join('/')
          if (v.recentReversal) reversed.add(key)
          if (
            v.balancedMeanCents != null &&
            v.rawMeanCents != null &&
            v.balancedMeanCents * v.rawMeanCents < 0
          )
            disagree.add(key)
          if (
            v.selected === 'current' &&
            (v.recentReversal || (v.rawMeanCents ?? 0) <= 0 || (v.balancedMeanCents ?? 0) <= 0)
          )
            throw Error('替换模型缺少双重支持')
        }
        for (const [id, h] of Object.entries(g.monitor!.actions ?? {})) {
          const before = prior?.[id]
          if (h.confirmation === 'pending') {
            if (locked(h) || h.penaltyCents > h.lossLimitCents!) throw Error('复核越限')
            if (before?.confirmation !== 'pending') pending++
          }
          if (locked(h) && !locked(before)) {
            if (h.confirmation === 'split') split++
            else if (h.confirmation === 'later' && before?.confirmation === 'pending') later++
            else throw Error('保护前缺少复核证据')
          }
          if (h.fastRelease) {
            if (!locked(before) || h.phase !== 'released' || (h.recoveryScore ?? 0) < 3)
              throw Error('快速解除缺少证据')
            fast++
          }
        }
      }
    }
  }
  return {
    pending,
    split,
    later,
    fast,
    switches,
    loss,
    max,
    reversed: reversed.size,
    disagree: disagree.size,
  }
}

export function swiftReport(
  study: ResilienceStudy,
  labels: typeof resilienceLabels,
  pairs: typeof resiliencePairs,
  check: ReturnType<typeof coffeeVerification>,
) {
  const report = resilienceReport(study, labels, pairs)
  const verification = [...new Set(check.map((x) => x.label))].map((label) => {
    const paths = check.filter((x) => x.label === label)
    return {
      label,
      n: paths.length,
      lateGap: paths[0].lateGap,
      previous: paths.filter((x) => x.previous).length,
      current: paths.filter((x) => x.current).length,
      reversed: paths.filter((x) => x.reversed).length,
    }
  })
  const confirmation = report.cases.map(({ id, name }) => ({ id, name, ...audit(study.runs[id]) }))
  const timing = report.actions.flatMap(({ segment, id, action, records }) =>
    records.map((r, i) => {
      const observe = (p: Trajectory) => {
        const full = p.months.map((m) => m.groups[segment].monitor?.actions?.[id])
        const states = full.slice(16)
        const t = states.findIndex((h) => h?.phase === 'released')
        const firstLock = full.findIndex((h, j) => j >= 8 && locked(h))
        const openings = full.flatMap((h, j) =>
          h?.phase === 'released' && j > 8 && locked(full[j - 1]) ? [j] : [],
        )
        const regular = openings.reduce((sum, start) => {
          let n = 0
          for (let j = start; j < full.length && !locked(full[j]); j++)
            n += p.months[j].groups[segment].guard!.checks?.[id]?.regular ?? 0
          return sum + n
        }, 0)
        return {
          eligible: locked(states[0]),
          days: t < 0 ? null : 15 * t,
          fast: !!states[t]?.fastRelease,
          lockDays: firstLock < 0 ? null : (firstLock - 8) * 15,
          everReleased: openings.length > 0,
          openings: openings.length,
          early: openings.filter((j) => full[j]?.fastRelease).length,
          relocked: openings.filter((j) => locked(full[j + 1])).length,
          regular,
        }
      }
      const old = observe(study.prior.rebound[i]),
        current = observe(study.runs.rebound[i])
      const oldLow = observe(study.prior.shock[i]),
        currentLow = observe(study.runs.shock[i])
      return {
        seed: r.seed,
        segment,
        action,
        old,
        current,
        oldLow,
        currentLow,
        oldVolume: r.oldHeld,
        volume: r.held,
        common: old.eligible && current.eligible,
      }
    }),
  )
  const common = timing.filter((t) => t.common)
  const pathSavings = [...new Set(common.map((t) => t.seed))].map((seed) => {
    const pairs = common.filter((t) => t.seed === seed)
    return pairs.reduce((n, x) => n + (x.old.days ?? 105) - (x.current.days ?? 105), 0) / pairs.length
  })
  const stats = (version: 'old' | 'current') => {
    const records = common.map((t) => t[version])
    return {
      n: records.length,
      by30: records.filter((r) => r.days != null && r.days <= 30).length,
      released: records.filter((r) => r.days != null).length,
      fast: records.filter((r) => r.fast).length,
      wait: records.length ? records.reduce((n, r) => n + (r.days ?? 105), 0) / records.length : null,
      falseRelease: common.filter((t) => t[version === 'old' ? 'oldLow' : 'currentLow'].days != null)
        .length,
      sustained: common.filter((t) => t[version === 'old' ? 'oldVolume' : 'volume'] != null).length,
    }
  }
  return {
    ...report,
    confirmation,
    timing,
    verification,
    speed: {
      old: stats('old'),
      current: stats('current'),
      paths: pathSavings.length,
      faster: pathSavings.filter((d) => d > 0).length,
    },
  }
}
export type SwiftReport = ReturnType<typeof swiftReport>

export function swiftRows(r: SwiftReport) {
  const rows = resilienceRows(r)
  rows[0].push(
    '待复核事件',
    '分折确认',
    '后续确认',
    '强信号首次解除',
    '待复核常规改选数',
    '单次最高预计让渡(分)',
    '预计让渡总计(分)',
    '估计方向不一致模型对',
    '近期新模型显著落后的模型对',
  )
  for (const row of rows.slice(1)) {
    const d = r.confirmation.find((s) => s.name === row[1])!
    row.push(d.pending, d.split, d.later, d.fast, d.switches, d.max, d.loss, d.disagree, d.reversed)
  }
  return rows
}
