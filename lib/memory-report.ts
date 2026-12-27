import type { FastScenario, MemoryStudy, Period, Trajectory } from './coffee-learning'
import { auditRapid, outcomes, paired, recoveryEvents } from './rapid-report'

const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((v, r) => v + f(r), 0)
const data = (paths: Trajectory[], start = 0, end = 24) =>
  paths.flatMap((p) => p.months.slice(start, end))
const keys = ['stage', 'fixedAI', 'fixedStage', 'feedback'] as const
const isPaused = (g: Period['groups'][string]) => g.monitor!.status === 'fallback'

function validate(paths: Trajectory[], config: MemoryStudy['config'], paired?: Trajectory[]) {
  if (paths.length !== config.paths) throw Error('缺少路径')
  for (const [i, p] of paths.entries()) {
    if (
      p.seed !== config.seed + 10007 * (i + 1) ||
      p.months.length !== 24 ||
      p.months[0].ai !== p.months[0].fixedAI
    )
      throw Error('路径、冻结模型或种子有误')
    for (const [t, m] of p.months.entries()) {
      if (
        !m.anchorN ||
        m.anchorN !== (t % 6 ? p.months[t - 1].anchorN : m.trained) ||
        (t && m.trained !== p.months[t - 1].trained + p.months[t - 1].feedback)
      )
        throw Error('训练样本时间有误')
      if (paired && keys.some((k) => m[k] !== paired[i].months[t][k])) throw Error('同批对照不匹配')
      const groups = Object.values(m.groups)
      if (groups.length !== 5 || sum(groups, (g) => g.eligible) !== m.feedback)
        throw Error('分群计数不符')
      for (const g of groups) {
        const monitor = g.monitor
        const mem = monitor?.memory
        if (
          !monitor ||
          g.reviewDraws == null ||
          !Number.isFinite(g.reviewCost) ||
          g.contests == null ||
          g.currentDraws == null ||
          g.historyDraws == null ||
          g.currentDraws + g.historyDraws > g.contests ||
          !!paired === !!mem ||
          (isPaused(g) && g.on)
        )
          throw Error('缺少监测信息')
        if (
          mem &&
          (mem.version !== 'Q' + (1 + Math.floor(t / 6)) ||
            (!!mem.saved && Number(mem.saved.slice(1)) >= Number(mem.version.slice(1))) ||
            (mem.selected === 'history' && !mem.saved) ||
            (mem.selected === 'paused') !== isPaused(g) ||
            (mem.selected === 'current' && mem.saved && (mem.lowerCents ?? 0) <= 0) ||
            (isPaused(g) && (g.contests > 0 || monitor.exploration > 0.0650001)))
        )
          throw Error('模型选择或复查超出预设范围')
      }
    }
  }
}
export function stats(rows: Period[], batch: number) {
  const groups = rows.flatMap((m) => Object.values(m.groups))
  const held = groups.filter(isPaused)
  const eligible = sum(held, (g) => g.eligible)
  const reviewDraws = sum(held, (g) => g.reviewDraws!)
  const cost = sum(held, (g) => g.reviewCost!)
  const contests = sum(groups, (g) => g.contests!)
  const history = groups.filter((g) => g.monitor!.memory?.selected === 'history')
  const incumbent = groups.filter((g) => g.monitor!.memory?.saved && !isPaused(g))
  return {
    ...auditRapid(rows, batch),
    contestPeriods: incumbent.length,
    historyPeriods: history.length,
    currentPeriods: incumbent.length - history.length,
    supported: incumbent.filter((g) => g.monitor!.memory!.lowerCents != null).length,
    contests,
    currentDraws: sum(groups, (g) => g.currentDraws!),
    historyDraws: sum(groups, (g) => g.historyDraws!),
    reviewEligible: eligible,
    reviewDraws,
    reviewRate: eligible ? reviewDraws / eligible : null,
    reviewCost: (cost * 20000) / (batch * rows.length),
    perPausedCost: eligible ? (cost * 20000) / eligible : null,
    verify: held.filter((g) => g.monitor!.memory?.review === 'verify').length,
  }
}

// For both versions include every eligible pause, including those without a
// restart. Restrict the speed comparison to identical seed/segment pairs.
export function recovery(study: MemoryStudy) {
  const old = { config: study.config, runs: study.prior }
  const current = recoveryEvents(study, old)
  const previous = recoveryEvents(old, study)
  const rows = current.cases.map((c) => {
    const p = previous.cases.find((x) => x.seed === c.seed && x.segment === c.segment)!
    return { seed: c.seed, segment: c.segment, current: c, previous: p }
  })
  const both = rows.filter((r) => r.current.eligible && r.previous.eligible)
  function summarize(side: 'current' | 'previous') {
    const e = side === 'current' ? current : previous
    const wait = (x: (typeof both)[number]) => Math.min(x[side].back.days ?? 105, 105)
    return {
      atRisk: e.atRisk,
      stopped: e.stopped,
      early: e.early,
      eligible: e.eligible,
      eligiblePaths: e.eligiblePaths,
      restored: e.restored,
      held: e.held,
      profitable: e.profitable,
      falseReturn: e.falseReturn,
      broadEligible: e.broadEligible,
      broadRestored: e.broadRestored,
      broadFalse: e.broadFalse,
      net: e.direct,
      memory: e.cases.filter((c) => c.back.method === 'memory').length,
      meanWait: both.length ? sum(both, wait) / both.length : null,
      commonBack: both.filter((x) => x[side].back.days !== null).length,
      commonHeld: both.filter((x) => x[side].back.held).length,
      commonFalse: both.filter((x) => x[side].flat.days !== null).length,
      commonBy30: both.filter((r) => wait(r) <= 30).length,
      timed: e.timed.map((t) => ({
        day: t.day,
        restored: t.restored,
        stopped: t.matched,
        falseReturn: t.falseReturn,
      })),
    }
  }
  return {
    matched: current.matched,
    common: both.length,
    current: summarize('current'),
    previous: summarize('previous'),
    rows,
  }
}

export function memoryReport(study: MemoryStudy, labels: Record<FastScenario, string>) {
  const { config: c } = study
  const ids = Object.keys(labels) as FastScenario[]
  if (ids.length !== 8 || c.periods !== 24 || c.paths !== 12 || c.warm !== 40000 || c.batch !== 2500)
    throw Error('非正式实验设计')
  const comparisons = ids.length * 4
  const cases = ids.map((id) => {
    const paths = study.runs[id]
    validate(paths, c)
    const score = (key: 'stage' | 'fixedAI') => {
      const full = outcomes(paths, key, 0, 24, c.batch, comparisons)
      const last = outcomes(paths, key, 16, 24, c.batch, comparisons)
      return { full, last, stable: full.stable && last.stable }
    }
    const stage = score('stage'),
      frozen = score('fixedAI')
    // A new version can be promoted on the very last half-month of a
    // comparison. Count it separately from interim serving choices.
    const promotions = sum(paths, (p) =>
      sum(
        [12, 18],
        (t) =>
          Object.entries(p.months[t].groups).filter(([name, g]) => {
            const old = p.months[t - 1].groups[name].monitor!.memory!
            return old.saved && g.monitor!.memory!.saved === old.version && old.version !== old.saved
          }).length,
      ),
    )
    return {
      id,
      name: labels[id],
      promotions,
      stage,
      frozen,
      both: stage.stable && frozen.stable,
      all: stats(data(paths), c.batch),
      phases: [0, 8, 16].map((start) => stats(data(paths, start, start + 8), c.batch)),
      months: Array.from({ length: 12 }, (_, j) => ({
        month: j + 1,
        ...stats(data(paths, j * 2, j * 2 + 2), c.batch),
      })),
    }
  })
  for (const id of ['fade', 'return'] as const) validate(study.prior[id], c, study.runs[id])
  for (const runs of [study.runs, study.prior]) {
    for (const [i, p] of runs.return.entries()) {
      if (JSON.stringify(p.months.slice(0, 16)) !== JSON.stringify(runs.fade[i].months.slice(0, 16)))
        throw Error('恢复场景切换前历史不一致')
    }
  }
  const windows = [
    ['fade', 8, 16, '差异消失期'],
    ['fade', 16, 24, '持续消失期'],
    ['return', 16, 24, '差异恢复期'],
    ['fade', 0, 24, '持续消失全年'],
    ['return', 0, 24, '差异恢复全年'],
  ] as const
  const prior = windows.map(([id, start, end, label]) => {
    const latest = study.runs[id],
      older = study.prior[id]
    const effect = paired(
      latest.map((p, i) => {
        const total = (r: Trajectory) => sum(r.months.slice(start, end), (m) => m.ai)
        return ((total(p) - total(older[i])) * 20000) / ((end - start) * c.batch)
      }),
      windows.length,
    )
    return {
      id,
      start,
      end,
      label,
      effect,
      current: stats(data(latest, start, end), c.batch),
      previous: stats(data(older, start, end), c.batch),
    }
  })
  return { config: c, cases, comparisons, prior, events: recovery(study) }
}
export type MemoryReport = ReturnType<typeof memoryReport>
export type MemoryCase = MemoryReport['cases'][number]

export function memoryRows(r: MemoryReport) {
  const rows: unknown[][] = [
    [
      '场景',
      '参照',
      '窗口',
      '净收益差(元/2万次)',
      '区间下限(元)',
      '区间上限(元)',
      '胜',
      '平',
      '负',
      '校正次数',
      '窗口通过',
      '有历史可选的分群期',
      '采用历史',
      '采用新模型',
      '推荐分歧决策',
      '暂停期可选决策',
      '暂停期探索决策',
      '暂停复查预期损失(元/2万次)',
      '全体探索预期损失(元/2万次)',
    ],
  ]
  function add(
    name: string,
    key: string,
    period: string,
    v: ReturnType<typeof paired>,
    n: number,
    a: ReturnType<typeof stats>,
  ) {
    rows.push([
      name,
      key,
      period,
      v.mean / 100,
      v.low === null ? null : v.low / 100,
      v.high === null ? null : v.high / 100,
      v.wins,
      v.ties,
      v.losses,
      n,
      v.stable ? '是' : '否',
      a.contestPeriods,
      a.historyPeriods,
      a.currentPeriods,
      a.contests,
      a.reviewEligible,
      a.reviewDraws,
      a.reviewCost / 100,
      a.cost / 100,
    ])
  }
  for (const s of r.cases)
    for (const [key, ref] of [
      ['滚动分群最优', s.stage],
      ['冻结首月 AI', s.frozen],
    ] as const) {
      add(s.name, key, '1–12 月', ref.full, r.comparisons, s.all)
      add(s.name, key, '9–12 月', ref.last, r.comparisons, s.phases[2])
    }
  for (const p of r.prior)
    add(
      p.label,
      '同批上版 AI',
      p.start / 2 + 1 + '–' + p.end / 2 + ' 月',
      p.effect,
      r.prior.length,
      p.current,
    )
  return rows
}
