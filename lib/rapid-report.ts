import { pairedDifferences } from './evaluation-stats'
import type { FastScenario, FastStudy, Period, Study, Trajectory } from './coffee-learning'

type Group = Period['groups'][string]
type Key = 'stage' | 'fixedAI'
const total = <T>(rows: T[], fn: (x: T) => number) => rows.reduce((v, r) => v + fn(r), 0)
const positive = (g: Group) => g.benefit > 1e-6
const paused = (g: Group) => g.monitor?.status === 'fallback'
const deployed = (g: Group) => g.on && (g.auditN ?? 0) > 0
const delay = (rows: Group[], step: number, predicate: (g: Group) => boolean) => {
  const index = rows.findIndex(predicate)
  return index < 0 ? null : (1 + index) * step
}
const by = (days: number | null, limit: number) => days !== null && days <= limit

export function paired(deltas: number[], tests: number) {
  const ci = pairedDifferences(deltas, 0.95, tests)
  const wins = deltas.filter((x) => x > 0).length
  const ties = deltas.filter((x) => x === 0).length
  return {
    mean: total(deltas, (x) => x) / deltas.length,
    wins,
    ties,
    losses: deltas.length - wins - ties,
    low: ci?.low ?? null,
    high: ci?.high ?? null,
    stable: wins > deltas.length / 2 && ci != null && ci.low > 0,
  }
}

export function outcomes(
  paths: Trajectory[],
  key: Key,
  from: number,
  to: number,
  batch: number,
  tests: number,
) {
  return paired(
    paths.map(
      (p) => (total(p.months.slice(from, to), (r) => r.ai - r[key]) * 20000) / ((to - from) * batch),
    ),
    tests,
  )
}

// Only paths and segments actually using personalization as the shock
// begins are at risk. Compare v1 and v2 on their common risk set. At the
// first decision of month 9 neither arm has observed the return yet.
type PairedShock = Pick<FastStudy['runs'], 'fade' | 'return'>
export function recoveryEvents(
  study: { runs: PairedShock },
  prior: { runs: Pick<PairedShock, 'fade'>; config: { periods: number } },
) {
  const halfMonth = prior.config.periods === 24
  const cases = study.runs.fade.flatMap((path, i) => {
    const before = prior.runs.fade[i]
    const resumed = study.runs.return[i]
    return Object.keys(path.months[8].groups).map((segment) => {
      const old = before.months.map((r) => r.groups[segment])
      const flat = path.months.map((r) => r.groups[segment])
      const back = resumed.months.map((r) => r.groups[segment])
      const atRisk = deployed(flat[8]),
        matched = atRisk && deployed(old[halfMonth ? 8 : 4])
      const stopped = atRisk ? delay(flat.slice(9, 17), 15, paused) : null
      const oldStop = matched
        ? halfMonth
          ? delay(old.slice(9, 17), 15, paused)
          : delay(old.slice(5, 8), 30, paused)
        : null
      const broad = paused(flat[16])
      const eligible = stopped !== null && broad
      function outcome(series: Group[], candidate = eligible) {
        const later = series.slice(17)
        const start = candidate
          ? later.findIndex((g) => g.monitor?.status === 'restored' && deployed(g))
          : -1
        const pair = later.slice(start, start + 2)
        const held = start >= 0 && pair.length === 2 && pair.every(deployed)
        return {
          days: start < 0 ? null : 15 * (start + 1),
          held,
          profitable: held && total(pair, (g) => g.benefit) > 1e-6,
          method: start < 0 ? null : (later[start].monitor?.fast?.recovery ?? null),
        }
      }
      return {
        segment,
        seed: path.seed,
        atRisk,
        matched,
        stopped,
        oldStop,
        eligible,
        naturalOff: atRisk && stopped === null && flat.slice(9, 17).some((g) => !g.on),
        early: atRisk && flat.slice(9, 17).some((g) => g.monitor?.status === 'restored' && deployed(g)),
        back: outcome(back),
        flat: outcome(flat),
        broad,
        broadBack: outcome(back, broad),
        broadFlat: outcome(flat, broad),
      }
    })
  })
  const count = (p: (v: (typeof cases)[number]) => boolean) => cases.filter(p).length
  const matched = cases.filter((e) => e.matched)
  const cappedWait = (key: 'stopped' | 'oldStop') =>
    matched.length ? total(matched, (e) => Math.min(e[key] ?? 90, 90)) / matched.length : null
  const timed = [15, 30, 60, 90, 105].map((day) => ({
    day,
    stopped: count((e) => by(e.stopped, day)),
    matched: count((e) => e.matched && by(e.stopped, day)),
    previous: !halfMonth && day > 90 ? null : count((e) => by(e.oldStop, day)),
    restored: count((e) => by(e.back.days, day)),
    falseReturn: count((e) => by(e.flat.days, day)),
  }))
  return {
    cases,
    timed,
    atRisk: count((e) => e.atRisk),
    matched: matched.length,
    previousWait: cappedWait('oldStop'),
    currentWait: cappedWait('stopped'),
    stopped: count((e) => e.stopped !== null),
    naturalOff: count((e) => e.naturalOff),
    early: count((e) => e.early),
    eligible: count((e) => e.eligible),
    restored: count((e) => e.back.days !== null),
    held: count((e) => e.back.held),
    profitable: count((e) => e.back.profitable),
    direct: count((e) => e.back.method === 'net'),
    falseReturn: count((e) => e.flat.days !== null),
    broadEligible: count((e) => e.broad),
    broadRestored: count((e) => e.broadBack.days !== null),
    broadHeld: count((e) => e.broadBack.held),
    broadPositive: count((e) => e.broadBack.profitable),
    broadFalse: count((e) => e.broadFlat.days !== null),
    eligiblePaths: new Set(cases.filter((e) => e.eligible).map((e) => e.seed)).size,
    restoredPaths: new Set(cases.filter((e) => e.back.days !== null).map((e) => e.seed)).size,
  }
}

export function auditRapid(rows: Period[], batch: number) {
  const groups = rows.flatMap((r) => Object.values(r.groups))
  const feedback = total(rows, (r) => r.feedback)
  const scale = 20000 / (batch * rows.length)
  return {
    feedback,
    active: groups.filter((g) => g.on).length,
    paused: groups.filter(paused).length,
    pausedPositive: groups.filter((g) => paused(g) && positive(g)).length,
    offLoss: total(groups, (g) => (paused(g) && positive(g) ? g.benefit : 0)) * scale,
    wrong: groups.filter((g) => g.on && !positive(g)).length,
    probes: total(groups, (g) => g.probes!),
    disagreements: total(groups, (g) => g.auditN!),
    restored: groups.filter((g) => g.monitor?.status === 'restored' && deployed(g)).length,
    exploration: total(rows, (r) => r.explored) / feedback,
    changed: total(rows, (r) => r.policyChanges) / feedback,
    cost: total(rows, (r) => r.expectedExplorationCost!) * scale,
    gain: total(rows, (r) => r.ai - r.stage) * scale,
    learning: total(rows, (r) => r.ai - r.fixedAI) * scale,
    expected: total(rows, (r) => r.expectedAI - r.expectedStage) * scale,
    relative: total(rows, (r) => r.ai - r.stage) / total(rows, (r) => r.stage),
  }
}

export function rapidReport(study: FastStudy, previous: Study, labels: Record<FastScenario, string>) {
  const c = study.config
  const ids = Object.keys(labels) as FastScenario[]
  const comparisons = ids.length * 2 * 2
  const pairedTests = (ids.length - 1) * 2
  if (
    c.periods !== 24 ||
    c.batch * 2 !== previous.config.batch ||
    previous.config.periods !== 8 ||
    previous.config.warm !== c.warm ||
    c.paths !== previous.config.paths ||
    c.seed !== previous.config.seed
  )
    throw Error('历史对照设计不匹配')
  const cases = ids.map((id) => {
    const paths = study.runs[id]
    const prior = previous.runs[id === 'return' ? 'fade' : id]
    if (paths?.length !== c.paths) throw Error('路径不完整')
    for (const [i, p] of paths.entries()) {
      if (p.seed !== c.seed + 10007 * (i + 1) || p.seed !== prior[i].seed || p.months.length !== 24)
        throw Error('独立路径不匹配')
      for (const [j, r] of p.months.entries()) {
        if (
          !r.anchorN ||
          r.anchorN > r.trained ||
          (j && r.trained !== p.months[j - 1].trained + p.months[j - 1].feedback)
        )
          throw Error('结算时序错误')
        if (
          Object.values(r.groups).some(
            (g) => !g.monitor || g.probes == null || g.auditN == null || (g.on && paused(g)),
          )
        )
          throw Error('异常分群记录')
        if (j < 16 && j % 2 === 1) {
          const old = prior[i].months[Math.floor(j / 2)]
          for (const k of ['stage', 'fixedAI', 'fixedStage'] as const)
            if (r[k] + p.months[j - 1][k] !== old[k]) throw Error('历史基准不一致')
        }
      }
    }
    const result = (key: Key) => {
      const full = outcomes(paths, key, 0, 24, c.batch, comparisons)
      const last = outcomes(paths, key, 16, 24, c.batch, comparisons)
      return { full, last, stable: full.stable && last.stable }
    }
    const againstPrevious = (start: number) =>
      paired(
        paths.map((p, i) => {
          const gain =
            total(p.months.slice(start * 2, 16), (m) => m.ai) -
            total(prior[i].months.slice(start), (m) => m.ai)
          return (gain * 20000) / ((8 - start) * 2 * c.batch)
        }),
        pairedTests,
      )
    const stage = result('stage'),
      frozen = result('fixedAI')
    return {
      id,
      name: labels[id],
      stage,
      frozen,
      both: stage.stable && frozen.stable,
      prior: againstPrevious(0),
      priorShock: againstPrevious(4),
      previousShockCost: auditRapid(
        prior.flatMap((p) => p.months.slice(4)),
        previous.config.batch,
      ).cost,
      all: auditRapid(
        paths.flatMap((p) => p.months),
        c.batch,
      ),
      phases: [0, 8, 16].map((t) =>
        auditRapid(
          paths.flatMap((p) => p.months.slice(t, t + 8)),
          c.batch,
        ),
      ),
      months: Array.from({ length: 12 }, (_, j) => ({
        month: j + 1,
        ...auditRapid(
          paths.flatMap((p) => p.months.slice(2 * j, 2 * j + 2)),
          c.batch,
        ),
      })),
    }
  })
  return { config: c, comparisons, pairedTests, cases, events: recoveryEvents(study, previous) }
}
export type RapidReport = ReturnType<typeof rapidReport>
export type RapidCase = RapidReport['cases'][number]

export function rapidRows(r: RapidReport) {
  const rows: unknown[][] = [
    [
      '场景',
      '参照策略',
      '窗口',
      '每2万次净收益差(元)',
      '区间下限(元)',
      '区间上限(元)',
      '胜',
      '平',
      '负',
      '校正比较数',
      '窗口通过',
      '全期探索率',
      '全期动作改变率',
      '全期探索预期损失(元/2万次)',
    ],
  ]
  for (const c of r.cases) {
    for (const [title, window, v, n] of [
      ['滚动分群最优', '1–12 月', c.stage.full, r.comparisons],
      ['滚动分群最优', '9–12 月', c.stage.last, r.comparisons],
      ['冻结首月 AI', '1–12 月', c.frozen.full, r.comparisons],
      ['冻结首月 AI', '9–12 月', c.frozen.last, r.comparisons],
      ['上版持续学习', '1–8 月', c.prior, r.pairedTests],
      ['上版持续学习', '5–8 月', c.priorShock, r.pairedTests],
    ] as const) {
      if (c.id === 'return' && title === '上版持续学习') continue
      rows.push([
        c.name,
        title,
        window,
        v.mean / 100,
        v.low == null ? null : v.low / 100,
        v.high == null ? null : v.high / 100,
        v.wins,
        v.ties,
        v.losses,
        n,
        v.stable ? '是' : '否',
        c.all.exploration,
        c.all.changed,
        c.all.cost / 100,
      ])
    }
  }
  return rows
}
