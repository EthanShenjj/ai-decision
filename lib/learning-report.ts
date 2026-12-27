import type { Period, Study, Trajectory } from './coffee-learning'
import { pairedDifferences } from './evaluation-stats'

type Compare = 'stage' | 'fixedAI' | 'oldGate' | 'fixedStage' | 'shadow'
const total = <T>(rows: T[], metric: (r: T) => number) => rows.reduce((n, r) => n + metric(r), 0)
export function compare(
  paths: Trajectory[],
  key: Compare,
  from: number,
  batch: number,
  comparisons: number,
) {
  const differences = paths.map(({ months }) => {
    const part = months.slice(from)
    return (
      (total(part, (row) => {
        const reference = row[key]
        if (reference == null) throw Error('缺少对照结算')
        return row.ai - reference
      }) *
        20000) /
      (part.length * batch)
    )
  })
  const test = pairedDifferences(differences, 0.95, comparisons)
  const wins = differences.filter((d) => d > 0).length
  const ties = differences.filter((d) => d === 0).length
  return {
    mean: total(differences, (d) => d) / paths.length,
    wins,
    ties,
    losses: paths.length - wins - ties,
    low: test?.low ?? null,
    high: test?.high ?? null,
    stable: wins > paths.length / 2 && !!test && test.low > 0,
  }
}

type Group = Period['groups'][string]
function opportunities(groups: Group[]) {
  const positive = groups.filter((g) => g.benefit > 1e-6)
  const benefit = total(positive, (g) => g.benefit)
  function gate(key: 'on' | 'before') {
    const missed = positive.filter((g) => !g[key])
    const wrong = groups.filter((g) => g[key] && g.benefit <= 1e-6)
    return {
      missed: missed.length,
      missedValue: total(missed, (g) => g.benefit),
      wrong: wrong.length,
      cost: total(wrong, (g) => Math.max(0, -g.benefit)),
      active: groups.filter((g) => g[key]).length,
    }
  }
  return {
    count: groups.length,
    positive: positive.length,
    benefit,
    original: gate('before'),
    review: gate('on'),
  }
}

// Each path is one paired observation, even when it contains many monthly fits.
// Freeze each comparison family across scenarios and the two time windows.
export function summarize(study: Study, labels: Record<keyof Study['runs'], string>) {
  const { config, runs } = study
  const ids = Object.keys(labels) as (keyof typeof labels)[]
  const comparisons = ids.length * 2
  const late = config.periods / 2
  const cases = ids.map((id) => {
    const paths = runs[id]
    if (
      paths?.length !== config.paths ||
      new Set(paths.map((p) => p.seed)).size !== config.paths ||
      paths.some((p) => p.months.length !== config.periods)
    )
      throw Error('长期模拟归档不完整或种子重复 ' + id)
    const rows = paths.flatMap((p) => p.months)
    const groups = rows.flatMap((m) => Object.values(m.groups))
    const stats = (key: Compare, from = 0) => compare(paths, key, from, config.batch, comparisons)
    const full = stats('stage'),
      end = stats('stage', late)
    const feedback = total(rows, (m) => m.feedback)
    const norm = 20000 / (config.batch * config.paths)
    const byMonth = Array.from({ length: config.periods }, (_, i) => {
      const month = paths.map((p) => p.months[i])
      const mean = (f: (r: Period) => number) => total(month, f) * norm
      const eligible = total(month, (m) => m.feedback)
      return {
        period: i + 1,
        ai: mean((m) => m.ai),
        stage: mean((m) => m.stage),
        gain: mean((m) => m.ai - m.stage),
        learning: mean((m) => m.ai - m.fixedAI),
        expected: mean((m) => m.expectedAI - m.expectedStage),
        reviewGain: mean((m) => m.ai - m.oldGate),
        changes: total(month, (m) => m.policyChanges) / eligible,
        trained: total(month, (m) => m.trained) / config.paths,
        ...opportunities(month.flatMap((m) => Object.values(m.groups))),
      }
    })
    const names = [...new Set(rows.flatMap((m) => Object.keys(m.groups)))].sort()
    return {
      id,
      name: labels[id],
      full,
      end,
      stable: full.stable && end.stable,
      learning: stats('fixedAI'),
      learningEnd: stats('fixedAI', late),
      reviewEffect: stats('oldGate'),
      reviewEnd: stats('oldGate', late),
      fixedStage: stats('fixedStage'),
      fixedStageEnd: stats('fixedStage', late),
      feedback,
      explored: total(rows, (m) => m.explored),
      weight: total(rows, (m) => m.feedbackWeight) / feedback,
      opportunity: opportunities(groups),
      lateOpportunity: opportunities(
        paths.flatMap((p) => p.months.slice(late).flatMap((m) => Object.values(m.groups))),
      ),
      segments: names.map((name) => ({
        name,
        ...opportunities(rows.flatMap((m) => (m.groups[name] ? [m.groups[name]] : []))),
      })),
      byMonth,
    }
  })
  return { config, comparisons, cases }
}

export type LearningReport = ReturnType<typeof summarize>
export type LearningCase = LearningReport['cases'][number]
export function learningRows(report: LearningReport) {
  const rows: unknown[][] = [
    [
      '场景',
      '窗口',
      '对比项',
      '每2万次净收益差(元)',
      '同时区间下限(元)',
      '同时区间上限(元)',
      '胜',
      '平',
      '负',
      '通过该窗口',
      '正机会数',
      '复核前漏判',
      '复核后漏判',
      '复核前误启用',
      '复核后误启用',
      '复核前漏判金额(分)',
      '复核后漏判金额(分)',
    ],
  ]
  for (const s of report.cases) {
    for (const late of [false, true]) {
      const d = late ? s.lateOpportunity : s.opportunity
      for (const [name, e] of [
        ['滚动分群最优', late ? s.end : s.full],
        ['冻结首月 AI', late ? s.learningEnd : s.learning],
        ['同历史关闭复核', late ? s.reviewEnd : s.reviewEffect],
        ['冻结分群最优', late ? s.fixedStageEnd : s.fixedStage],
      ] as const) {
        rows.push([
          s.name,
          late ? '后半期' : '全期',
          name,
          e.mean / 100,
          e.low === null ? '' : e.low / 100,
          e.high === null ? '' : e.high / 100,
          e.wins,
          e.ties,
          e.losses,
          e.stable ? '是' : '否',
          d.positive,
          d.original.missed,
          d.review.missed,
          d.original.wrong,
          d.review.wrong,
          d.original.missedValue,
          d.review.missedValue,
        ])
      }
    }
  }
  return rows
}
