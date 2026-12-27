import type { Period, Study } from './coffee-learning'
import { compare, summarize } from './learning-report'

type Group = Period['groups'][string]
function audit(groups: Group[]) {
  const count = (test: (g: Group) => boolean) => groups.filter(test).length
  const paused = groups.filter((g) => g.monitor?.status === 'fallback')
  const sum = (key: 'probes' | 'auditN' | 'fallbackChanges') =>
    groups.reduce((s, g) => s + (g[key] ?? 0), 0)
  return {
    total: groups.length,
    active: count((g) => g.on),
    alarms: count((g) => g.monitor?.trigger === 'net' || g.monitor?.trigger === 'response'),
    net: count((g) => g.monitor?.trigger === 'net'),
    response: count((g) => g.monitor?.trigger === 'response'),
    paused: paused.length,
    pausedPositive: paused.filter((g) => g.benefit > 1e-6).length,
    restored: count((g) => g.monitor?.status === 'restored'),
    discounted: count((g) => (g.monitor?.weight ?? 1) < 1),
    disagreements: sum('auditN'),
    probes: sum('probes'),
    switched: sum('fallbackChanges'),
    falseStarts: count((g) => g.on && g.benefit <= 1e-6),
  }
}
export function continualReport(study: Study, labels: Record<keyof Study['runs'], string>) {
  const report = summarize(study, labels)
  const { batch, periods, paths, seed } = study.config
  const half = periods / 2
  const cases = report.cases.map((s) => {
    const trials = study.runs[s.id]
    for (const [i, p] of trials.entries()) {
      if (p.seed !== seed + 10007 * (i + 1)) throw Error('路径种子不匹配')
      for (const [j, m] of p.months.entries()) {
        if (
          m.shadow == null ||
          m.expectedExplorationCost == null ||
          m.greedy == null ||
          Object.values(m.groups).some(
            (g) => !g.monitor || g.auditN == null || g.probes == null || g.fallbackChanges == null,
          )
        )
          throw Error('缺少持续学习审计')
        if (j && m.trained !== p.months[j - 1].trained + p.months[j - 1].feedback)
          throw Error('结算时序错误')
      }
    }
    function window(rows: Period[]) {
      const total = (f: (m: Period) => number) => rows.reduce((v, m) => v + f(m), 0)
      const scale = 20000 / (batch * rows.length)
      return {
        ...audit(rows.flatMap((m) => Object.values(m.groups))),
        exploration: total((m) => m.explored) / total((m) => m.feedback),
        exploreLoss: total((m) => m.expectedExplorationCost!) * scale,
        realizedLoss: total((m) => m.greedy! - m.ai) * scale,
        shadowGain: total((m) => m.ai - m.shadow!) * scale,
        relative: total((m) => m.ai - m.stage) / total((m) => m.stage),
        expectedGain: total((m) => m.expectedAI - m.expectedStage) * scale,
      }
    }
    const rows = trials.flatMap((p) => p.months)
    const all = window(rows),
      late = window(trials.flatMap((p) => p.months.slice(half)))
    return {
      ...s,
      all,
      late,
      shadow: compare(trials, 'shadow', 0, batch, report.comparisons),
      shadowEnd: compare(trials, 'shadow', half, batch, report.comparisons),
      trend: s.byMonth.map((m, i) => ({ ...m, ...window(trials.map((p) => p.months[i])) })),
      breakdown: s.segments.map((g) => ({ name: g.name, ...audit(rows.map((m) => m.groups[g.name])) })),
      pathsPaused: trials.filter((p) =>
        p.months
          .slice(half)
          .some((m) => Object.values(m.groups).some((g) => g.monitor?.status === 'fallback')),
      ).length,
      paths,
    }
  })
  return { ...report, cases }
}

export type ContinualReport = ReturnType<typeof continualReport>
export type ContinualCase = ContinualReport['cases'][number]

export function continualRows(report: ContinualReport) {
  const rows: unknown[][] = [
    [
      '场景',
      '窗口',
      '参照策略',
      '每2万次净收益差(元)',
      '校正区间下限(元)',
      '校正区间上限(元)',
      '胜',
      '平',
      '负',
      '窗口通过',
      '分群月数',
      '净收益预警',
      '响应预警',
      '暂停分群月数',
      '恢复分群月数',
      '降权分群月数',
      '推荐分歧次数',
      '定向验证次数',
      '暂停时相对同模型改变动作次数',
      '误启用分群月数',
      '实际探索比例',
      '每2万次探索预期损失(元)',
      '每2万次探索结算损失(元)',
    ],
  ]
  for (const s of report.cases)
    for (const late of [false, true]) {
      const d = late ? s.late : s.all
      for (const [label, r] of [
        ['滚动分群最优', late ? s.end : s.full],
        ['冻结首月 AI', late ? s.learningEnd : s.learning],
        ['冻结分群最优', late ? s.fixedStageEnd : s.fixedStage],
        ['同一模型关闭动态回退和定向验证', late ? s.shadowEnd : s.shadow],
      ] as const)
        rows.push([
          s.name,
          late ? '后半期' : '全期',
          label,
          r.mean / 100,
          r.low == null ? null : r.low / 100,
          r.high == null ? null : r.high / 100,
          r.wins,
          r.ties,
          r.losses,
          r.stable ? '是' : '否',
          d.total,
          d.net,
          d.response,
          d.paused,
          d.restored,
          d.discounted,
          d.disagreements,
          d.probes,
          d.switched,
          d.falseStarts,
          d.exploration,
          d.exploreLoss / 100,
          d.realizedLoss / 100,
        ])
    }
  return rows
}
