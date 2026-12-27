import type {
  GuardScenario,
  GuardStudy,
  Period,
  Trajectory,
  ResilienceScenario,
} from './coffee-learning'
import { outcomes, paired } from './rapid-report'
import { stats, recovery } from './memory-report'

const sum = <T>(items: T[], value: (x: T) => number) => items.reduce((s, x) => s + value(x), 0)
type Group = Period['groups'][string]
const rows = (paths: Trajectory[], from = 0, to = 24) => paths.flatMap((p) => p.months.slice(from, to))
const cells = (items: Period[]) => items.flatMap((m) => Object.values(m.groups))
const total = (g: Group[]) =>
  sum(g, (x) => x.guard!.switched.margin + x.guard!.switched.decay + x.guard!.switched.stop)
const money = (value: number) => value / 100
const mean = (values: number[]) => (values.length ? sum(values, (x) => x) / values.length : null)
const idList = ['base', 'fade', 'return', 'shock'] as const

function validate(
  paths: Trajectory[],
  config: GuardStudy['config'],
  reference?: Trajectory[],
  revised = false,
) {
  if (paths?.length !== config.paths) throw Error('路径数量不符')
  for (const [i, p] of paths.entries()) {
    if (
      p.seed !== config.seed + 10007 * (i + 1) ||
      p.months.length !== config.periods ||
      p.months[0].ai !== p.months[0].fixedAI ||
      p.months[0].policyChanges
    )
      throw Error('路径或首期冻结模型不匹配')
    for (const [t, m] of p.months.entries()) {
      const g = Object.values(m.groups)
      if (
        !m.anchorN ||
        m.anchorN !== (t % 6 ? p.months[t - 1].anchorN : m.trained) ||
        (t && m.trained !== p.months[t - 1].trained + p.months[t - 1].feedback)
      )
        throw Error('结算时序有误')
      if (reference) {
        const other = reference[i].months[t]
        if (
          m.stage !== other.stage ||
          m.fixedStage !== other.fixedStage ||
          m.feedback !== other.feedback
        )
          throw Error('配对人群不符')
      }
      if (
        g.length !== 5 ||
        sum(g, (x) => x.eligible) !== m.feedback ||
        sum(g, (x) => x.guard!.delta) !== m.ai - m.stage ||
        sum(g, (x) => x.guard!.fixedDelta) !== m.ai - m.fixedAI ||
        sum(g, (x) => x.guard!.cost) !== m.marketing
      )
        throw Error('分群账目不平')
      for (const x of g) {
        const a = x.guard!,
          monitor = x.monitor!,
          v = monitor.memory!
        const quarter = 1 + Math.floor(t / 6)
        // The swift trial also replays the previous resilience engine. Only
        // that reference has staged review logs and supports an extra quarter.
        const extended =
          revised &&
          (!reference || !!a.checks) &&
          !!v.saved &&
          quarter > 2 &&
          v.version === 'Q' + (quarter - 1)
        if (
          sum(Object.values(a.assigned), (z) => z) !== x.eligible ||
          a.expensive !== (a.assigned.gift ?? 0) ||
          a.targeted > x.contests! ||
          a.targetMass > x.contests! * 0.1 + 1e-7 ||
          x.currentDraws! + x.historyDraws! > x.contests! ||
          total([x]) > x.eligible ||
          !Number.isFinite(a.expectedSwitch) ||
          (!extended && v.version !== 'Q' + quarter) ||
          (monitor.status === 'fallback' && (x.on || x.contests)) ||
          (!revised && reference && total([x]) !== 0)
        )
          throw Error('监测记录或探索配额有误')
      }
    }
  }
}

function detail(items: Period[], batch: number) {
  const g = cells(items)
  const health = g.flatMap((x) => Object.values(x.monitor?.actions ?? {}))
  const observed = health.filter((h) => h.n >= 100)
  const alerts = observed.filter((h) => h.status !== 'watch')
  const k = 20000 / (batch * items.length)
  const a = stats(items, batch)
  return {
    ...a,
    observed: observed.length,
    alerts: alerts.length,
    alarmRate: observed.length ? alerts.length / observed.length : null,
    stopPeriods: health.filter((h) => h.status === 'stop').length,
    adverse: sum(g, (x) => Number(x.guard!.expectedSwitch < -1e-6)),
    changedPeriods: sum(g, (x) => Number(total([x]) > 0)),
    switches: total(g),
    margin: sum(g, (x) => x.guard!.switched.margin),
    decay: sum(g, (x) => x.guard!.switched.decay),
    stop: sum(g, (x) => x.guard!.switched.stop),
    targeted: sum(g, (x) => x.guard!.targeted),
    targetMass: sum(g, (x) => x.guard!.targetMass),
    selectedNewRate: a.contests ? a.currentDraws / a.contests : null,
    gift: sum(g, (x) => x.guard!.expensive),
    spend: sum(items, (m) => m.marketing) * k,
    giftMismatch: sum(g, (x) => x.guard!.giftVsCheaper),
    mismatchDelta: sum(g, (x) => x.guard!.giftVsCheaperDelta) * k,
    expectedSwitch: sum(g, (x) => x.guard!.expectedSwitch) * k,
  }
}

// The three affected segment/action combinations are specified by the generator,
// not selected by their eventual losses. Include combinations with no alarm.
function stress(study: GuardStudy) {
  const paths = study.runs.shock,
    prior = study.prior.shock
  return (
    [
      ['首单新客', 'menu', '新品推送'],
      ['临近升级', 'gift', '赠品短信'],
      ['加购未付', 'gift', '赠品短信'],
    ] as const
  ).map(([segment, id, action]) => {
    const cases = paths.map((p, i) => {
      const series = p.months.map((m) => m.groups[segment])
      const state = (g: Group) => g.monitor?.actions?.[id]?.status ?? 'watch'
      const delay = (predicate: (g: Group) => boolean) => {
        const start = series.findIndex((g, t) => t > 8 && predicate(g))
        return start === -1 ? null : (start - 8) * 15
      }
      const counts = (s: Group[], start: number, end: number) =>
        sum(s.slice(start, end), (g) => g.guard!.assigned[id] ?? 0)
      const before = prior[i].months.map((m) => m.groups[segment])
      return {
        seed: p.seed,
        already: state(series[8]) !== 'watch',
        first: delay((g) => state(g) !== 'watch'),
        hard: delay((g) => state(g) === 'stop'),
        firstBatch: counts(series, 8, 9),
        nextBatch: counts(series, 9, 10),
        before: counts(series, 0, 8),
        after: counts(series, 8, 16),
        last: counts(series, 16, 24),
        oldBefore: counts(before, 0, 8),
        oldAfter: counts(before, 8, 16),
        oldLast: counts(before, 16, 24),
        delta: sum(series.slice(8), (g) => g.guard!.delta) - sum(before.slice(8), (g) => g.guard!.delta),
      }
    })
    const clean = cases.filter((v) => !v.already)
    // Retain the time course after the first alert. A quiet arm can lose
    // the support required by both rolling windows while the shock persists.
    const periods = Array.from({ length: study.config.periods - 8 }, (_, i) => {
      const group = paths.map((p) => p.months[i + 8].groups[segment])
      return {
        assigned: sum(group, (g) => g.guard!.assigned[id] ?? 0),
        underMinimum: sum(group, (g) => Number((g.monitor!.actions?.[id]?.n ?? 0) < 100)),
        stopped: sum(group, (g) => Number(g.monitor!.actions?.[id]?.status === 'stop')),
      }
    })
    return {
      segment,
      id,
      action,
      cases,
      periods,
      atRisk: clean.length,
      alarm30: clean.filter((v) => v.first !== null && v.first <= 30).length,
      alarm60: clean.filter((v) => v.first !== null && v.first <= 60).length,
      detected: clean.filter((v) => v.first !== null).length,
      halted: clean.filter((v) => v.hard !== null).length,
      wait: mean(clean.map((v) => v.first ?? 225)),
      before: sum(cases, (v) => v.before),
      after: sum(cases, (v) => v.after),
      last: sum(cases, (v) => v.last),
      oldBefore: sum(cases, (v) => v.oldBefore),
      oldAfter: sum(cases, (v) => v.oldAfter),
      oldLast: sum(cases, (v) => v.oldLast),
      contribution: (sum(cases, (v) => v.delta) * 20000) / (16 * study.config.batch * cases.length),
    }
  })
}

export function guardReport(study: GuardStudy, labels: Record<GuardScenario, string>) {
  return buildGuardReport(study, labels, idList, false)
}

export function buildGuardReport<S extends ResilienceScenario, P extends S>(
  study: GuardStudy & { runs: Record<S, Trajectory[]>; prior: Record<P, Trajectory[]> },
  labels: Record<S, string>,
  pairedIds: readonly P[],
  revised: boolean,
) {
  const c = study.config
  const ids = Object.keys(labels) as S[]
  if (
    ids.length !== (revised ? 10 : 9) ||
    c.paths !== 12 ||
    c.periods !== 24 ||
    c.batch !== 2500 ||
    c.warm !== 40000
  )
    throw Error('实验设计不符')
  const primary = 32,
    stressTests = revised ? 8 : 4,
    pairedTests = pairedIds.length * 2
  const cases = ids.map((id) => {
    const paths = study.runs[id]
    validate(paths, c, undefined, revised)
    const tests = id === 'shock' || id === 'rebound' ? stressTests : primary
    function score(key: 'stage' | 'fixedAI') {
      const full = outcomes(paths, key, 0, 24, c.batch, tests)
      const last = outcomes(paths, key, 16, 24, c.batch, tests)
      return { full, last, stable: full.stable && last.stable }
    }
    const stage = score('stage'),
      frozen = score('fixedAI')
    const groups = Object.keys(paths[0].months[0].groups).map((name) => {
      const g = rows(paths).map((m) => m.groups[name])
      const k = 20000 / (c.batch * 24 * c.paths)
      return {
        name,
        switches: total(g),
        gift: sum(g, (x) => x.guard!.expensive),
        stage: sum(g, (x) => x.guard!.delta) * k,
        frozen: sum(g, (x) => x.guard!.fixedDelta) * k,
        mismatch: sum(g, (x) => x.guard!.giftVsCheaper),
        mismatchDelta: sum(g, (x) => x.guard!.giftVsCheaperDelta) * k,
      }
    })
    return {
      id,
      name: labels[id],
      stage,
      frozen,
      both: stage.stable && frozen.stable,
      tests,
      groups,
      all: detail(rows(paths), c.batch),
      phases: [0, 8, 16].map((t) => detail(rows(paths, t, t + 8), c.batch)),
      months: Array.from({ length: 12 }, (_, j) => ({
        month: j + 1,
        ...detail(rows(paths, 2 * j, 2 * j + 2), c.batch),
      })),
    }
  })
  for (const side of [study.runs, study.prior]) {
    for (const [i, p] of side.return.entries())
      if (JSON.stringify(p.months.slice(0, 16)) !== JSON.stringify(side.fade[i].months.slice(0, 16)))
        throw Error('差异恢复前的历史发生变化')
  }
  const prior = pairedIds.map((id) => {
    const paths = study.runs[id],
      old = study.prior[id]
    validate(old, c, paths, revised)
    function compare(start: number) {
      const cash = (p: Trajectory) => sum(p.months.slice(start), (m) => m.ai)
      return paired(
        paths.map((p, i) => ((cash(p) - cash(old[i])) * 20000) / ((24 - start) * c.batch)),
        pairedTests,
      )
    }
    // Both versions face the exact same rolling segment control. Subtract
    // the two paired contributions to recover the realized version delta.
    const now = rows(paths),
      before = rows(old)
    const scale = 20000 / (c.batch * now.length)
    const contributions = Object.keys(now[0].groups).map((segment) => {
      const change = (key: 'delta' | 'cost' | 'expensive') =>
        sum(now, (m) => m.groups[segment].guard![key]) -
        sum(before, (m) => m.groups[segment].guard![key])
      const net = change('delta') * scale
      const spend = change('cost') * scale
      return { segment, gift: change('expensive'), net, spend, gross: net + spend }
    })
    return {
      id,
      name: labels[id],
      contributions,
      full: compare(0),
      last: compare(16),
      previous: detail(rows(old), c.batch),
      previousLast: detail(rows(old, 16), c.batch),
    }
  })
  return {
    config: c,
    primary,
    stressTests,
    pairedTests,
    cases,
    prior,
    stress: stress(study),
    recovery: recovery(study),
  }
}
export type GuardReport = ReturnType<typeof guardReport>
export type GuardCase = Omit<GuardReport['cases'][number], 'id'> & { id: ResilienceScenario }

export function guardRows(r: ReturnType<typeof buildGuardReport>) {
  const data: unknown[][] = [
    [
      '实验',
      '场景',
      '参照',
      '窗口',
      '每2万次净收益差(元)',
      '校正下限(元)',
      '校正上限(元)',
      '胜',
      '平',
      '负',
      '校正次数',
      '窗口通过',
      '风险余量切换数',
      '衰减切换数',
      '止损切换数',
      '赠品短信数',
      '营销成本(元/2万次)',
      '总探索率',
      '新旧推荐分歧数',
      '定向抽中数',
      '执行新推荐数',
      '新模型获选分群期',
    ],
  ]
  for (const s of r.cases) {
    const previous = r.prior.find((p) => p.id === s.id)
    const refs = [
      { title: '滚动分群最优', v: s.stage, tests: s.tests },
      { title: '冻结首月 AI', v: s.frozen, tests: s.tests },
      ...(previous ? [{ title: '上版持续学习 AI', v: previous, tests: r.pairedTests }] : []),
    ]
    for (const { title, v, tests } of refs)
      for (const [window, x, d] of [
        ['全年', v.full, s.all],
        ['第9–12月', v.last, s.phases[2]],
      ] as const)
        data.push([
          s.id === 'shock' || s.id === 'rebound' ? '压力测试' : '主实验',
          s.name,
          title,
          window,
          money(x.mean),
          x.low == null ? null : money(x.low),
          x.high == null ? null : money(x.high),
          x.wins,
          x.ties,
          x.losses,
          tests,
          x.stable ? '是' : '否',
          d.margin,
          d.decay,
          d.stop,
          d.gift,
          money(d.spend),
          d.exploration,
          d.contests,
          d.targeted,
          d.currentDraws,
          d.currentPeriods,
        ])
  }
  return data
}
