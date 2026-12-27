import type { ArmResult, EvaluationRun, Simulation } from './evaluation'
import { compareMeans, pairedDifferences, planSamples, standardDeviation } from './evaluation-stats'

export const meanNet = (arm: ArmResult) => arm.sum / arm.n
export const comparisonCount = (count: number) => (count * (count - 1)) / 2

// Protect all possible pairs, including comparisons chosen after switching
// the primary or reference in the UI. Only randomized arms enter this code.
export function analyze(run: EvaluationRun, primary: number, reference: number, confidence: number) {
  const { arms } = run
  if (!arms[primary] || !arms[reference] || primary === reference)
    throw new RangeError('请选择两个不同的策略')
  const pairs = comparisonCount(arms.length)
  const a = arms[primary]
  function compare(b: ArmResult) {
    const delta = meanNet(a) - meanNet(b)
    const test = compareMeans(a, b, confidence, pairs)
    const relative = b.sum > 0 ? delta / meanNet(b) : null
    const verdict = !test
      ? '无法检验'
      : !test.significant
        ? '差异不显著'
        : delta > 0
          ? '显著更高'
          : '显著更低'
    return { b, delta, test, relative, verdict }
  }
  const vs = [arms[reference], ...arms.filter((_, i) => i !== reference && i !== primary)].map(compare)
  return {
    a,
    vs,
    main: vs[0],
    pairs,
    confidence,
    primary,
    reference,
    total: arms.reduce((s, arm) => s + arm.n, 0),
    sd: standardDeviation(arms[reference]),
  }
}
export type Analysis = ReturnType<typeof analyze>

// One paired observation per independently trained model. Do not treat the
// simulated alternatives for one user as independent experimental subjects.
export function pairedReplay(sim: Simulation, i: number, j: number, confidence: number) {
  const deltas = (sim.roundNet ?? []).map((row) => row[i] - row[j])
  const wins = deltas.filter((d) => d > 0).length
  const losses = deltas.filter((d) => d < 0).length
  const ties = deltas.length - wins - losses
  const test = pairedDifferences(deltas, confidence, comparisonCount(sim.replay.length))
  const mean = (sim.replay[i].sum - sim.replay[j].sum) / sim.rounds
  const stable = wins > sim.rounds / 2 && !!test && test.low > 0
  const verdict = stable
    ? '稳定领先'
    : test && test.high < 0
      ? '平均收益较低'
      : test && test.low > 0
        ? '平均领先，胜场未过半'
        : '未证实领先'
  return { wins, losses, ties, deltas, test, mean, stable, verdict }
}

export function samplePlan(sd: number, mde: number, confidence: number, power: number, groups: number) {
  if (
    ![sd, mde].every((x) => Number.isFinite(x) && x > 0) ||
    !Number.isInteger(groups) ||
    groups < 2 ||
    groups > 6
  )
    return null
  try {
    const perArm = planSamples(sd, mde, confidence, power, comparisonCount(groups))
    if (Number.isSafeInteger(groups * perArm)) return { perArm, total: groups * perArm }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
  }
  return null
}

export function evaluationRows(run: EvaluationRun, report: Analysis) {
  const { a, vs, confidence, pairs } = report
  const rows: (string | number | null | undefined)[][] = [
    [
      '实验',
      run.name,
      '种子',
      run.seed,
      '轮数',
      run.simulation?.rounds,
      '置信度',
      confidence,
      '比较数',
      pairs,
    ],
    [
      '策略',
      '随机分组人数',
      '付费人数',
      '付费率',
      '支付收入（分）',
      '营销成本（分）',
      '净收益（分）',
      '人均净收益（元）',
    ],
    ...run.arms.map((b) => [
      b.name,
      b.n,
      b.paid,
      b.paid / b.n,
      b.gross,
      b.cost,
      b.sum,
      meanNet(b) / 100,
    ]),
    [],
    [
      '评估策略',
      '参照策略',
      '人均净差（元）',
      '相对差',
      '区间下限（元）',
      '区间上限（元）',
      '原始 p',
      'Bonferroni 校正 p',
      '结论',
    ],
    ...vs.map(({ b, delta, test, relative, verdict }) => [
      a.name,
      b.name,
      delta / 100,
      relative,
      test && test.low / 100,
      test && test.high / 100,
      test?.p,
      test?.adjustedP,
      verdict,
    ]),
  ]
  const sim = run.simulation
  if (sim) {
    rows.push(
      [],
      [
        '模拟回放',
        '策略',
        '人数',
        '有选择人数',
        '最优命中人数',
        '最优动作率',
        '人均 Regret（分，仅有选择者）',
        '净收益（分）',
        '期望净收益（分）',
        '触达人数',
        '随机探索人数',
        '探索分配的营销费用（分）',
      ],
    )
    for (const [name, arms] of Object.entries({ 全体: sim.replay, ...sim.segments })) {
      for (const arm of arms)
        rows.push([
          name,
          arm.name,
          arm.n,
          arm.eligible,
          arm.hits,
          arm.eligible ? arm.hits / arm.eligible : null,
          arm.eligible ? arm.regret / arm.eligible : null,
          arm.sum,
          arm.expected,
          arm.contacts,
          arm.explorations,
          arm.explorationCost,
        ])
    }
    if (sim.auto) {
      rows.push(
        [],
        [
          '自动选择',
          '启用轮数',
          '其中通过响应一致性检查启用轮数',
          '样本不足轮数',
          '有选择人数',
          '启用个体化人数',
          '改变动作人数',
          '对分群最优净差（分）',
          '对全量个体化净差（分，均关闭探索）',
          '对全量个体化期望净差（分，均关闭探索）',
          '本版探索净损失（分）',
          '上版探索净损失（分）',
        ],
      )
      for (const [name, r] of Object.entries(sim.auto.segments)) {
        rows.push([
          name,
          r.enabledRounds,
          r.replicatedRounds,
          r.insufficientRounds,
          r.eligible,
          r.active,
          r.changed,
          r.stageNet,
          r.gateNet,
          r.gateExpected,
          r.exploreLoss,
          r.priorLoss,
        ])
      }
      rows.push(
        [],
        ['轮次', '启用个体化的分群'],
        ...sim.auto.enabledByRound.map((names, i) => [i + 1, names.join('、') || '无']),
      )
    }
    if (sim.individual) {
      rows.push(
        [],
        [
          '个体增量与原优化 AI（均关闭探索）',
          '可选人数',
          '动作改变人数',
          '累计净差（分）',
          '累计期望净差（分）',
        ],
      )
      for (const [name, stats] of Object.entries(sim.individual.segments)) {
        rows.push([name, stats.n, stats.changed, stats.net, stats.expected])
      }
    }
    if (sim.roundNet) {
      rows.push(
        [],
        [
          '同人回放策略',
          '参照策略',
          '胜',
          '平',
          '负',
          '每轮平均净差（元）',
          '下限（元）',
          '上限（元）',
          '校正 p 值',
          '结论',
        ],
      )
      sim.replay.forEach((arm, i) => {
        if (i === report.reference) return
        const s = pairedReplay(sim, i, report.reference, confidence)
        rows.push([
          arm.name,
          report.main.b.name,
          s.wins,
          s.ties,
          s.losses,
          s.mean / 100,
          s.test && s.test.low / 100,
          s.test && s.test.high / 100,
          s.test?.adjustedP,
          s.verdict,
        ])
      })
      rows.push([], ['轮次', '种子', ...sim.replay.map((arm) => arm.name + '净收益（分）')])
      sim.roundNet.forEach((row, i) => rows.push([i + 1, (run.seed + 10007 * (i + 1)) >>> 0, ...row]))
    }
  }
  // Bundled JSON and worker floats can differ in their last bit. Preserve
  // integer money totals exactly and suppress binary noise in derived cells.
  return rows.map((row) =>
    row.map((value) =>
      typeof value === 'number' && !Number.isInteger(value) ? Number(value.toPrecision(12)) : value,
    ),
  )
}
