import { readFileSync, writeFileSync } from 'node:fs'
import {
  resilienceDesign,
  swiftDesign,
  resilienceScenarios,
  resiliencePairs,
  resilienceLabels,
  type ResilienceStudy,
  type ResilienceScenario,
  type Trajectory,
} from '../lib/coffee-learning'
import { actionIds } from '../lib/coffeebar-simulation'
import { resilienceReport, resilienceRows } from '../lib/resilience-report'
import { swiftReport, swiftRows } from '../lib/swift-report'
import { coffeeVerification } from '../lib/coffee-verification'
import { Resilience } from '../app/evaluation-resilience'
import { csv } from '../app/ui'
import { coffeeDocument } from './coffee-document'

const swift = process.argv.includes('--swift')
const base = swift ? 'docs/coffeebar-swift' : 'docs/coffeebar-resilience'
const study: ResilienceStudy = JSON.parse(readFileSync(base + '.json', 'utf8'))
if (JSON.stringify(study.config) !== JSON.stringify(swift ? swiftDesign : resilienceDesign))
  throw Error('模拟设计不一致')
const check = swift ? coffeeVerification() : undefined
const latest = check ? swiftReport(study, resilienceLabels, resiliencePairs, check) : undefined
const r = latest ?? resilienceReport(study, resilienceLabels, resiliencePairs)
function output(name: string, rows: unknown[][]) {
  if (rows.some((row) => row.length !== rows[0].length)) throw Error('表格列数不匹配 ' + name)
  writeFileSync(base + name + '.csv', '\uFEFF' + csv(rows) + '\n')
}
const header = ['版本', '场景', '路径种子', '月份', '半月']
const periods: unknown[][] = [
  [
    ...header,
    '已结算历史',
    '季度拟合样本',
    '本期可选决策',
    'AI净收益(分)',
    '滚动分群净收益(分)',
    '冻结AI净收益(分)',
    '营销支出(分)',
    '探索次数',
    '探索期望损失(分)',
    '与冻结AI不同的决策数',
  ],
]
const groups: unknown[][] = [
  [
    ...header,
    '分群',
    '可选决策数',
    'AI较分群净差(分)',
    'AI较冻结净差(分)',
    '营销支出(分)',
    '个体化状态',
    '采用模型',
    '当前版本',
    '历史版本',
    '新旧分歧',
    '实际执行当前推荐',
    '实际执行历史推荐',
    '定向探索',
    '定向探索预算期望次数',
    '定向探索期望损失(分)',
    '事前累计已比较',
    '当前有效样本量',
    '历史有效样本量',
    '新模型净差保守下限(分)',
    '恢复复查',
    '恢复复查预算期望次数',
    '恢复复查期望损失(分)',
    '余量改选',
    '衰减改选',
    '止损改选',
    '改选期望净差(分)',
    ...(swift
      ? [
          '原始净差(分)',
          '归一化净差(分)',
          '近期新模型显著落后',
          '待复核改选次数',
          '预计让渡总计(分)',
          '单次最高预计让渡(分)',
        ]
      : []),
    ...actionIds.flatMap((id) =>
      [
        '实际分配数',
        '监测状态',
        '保护阶段',
        '监测样本量',
        '监测残差(分)',
        '偏差校准(分)',
        '阶段复查样本量',
        '常规分配数',
        '复查数',
        '预测样本量',
        '原预测总残差(分)',
        '校准后总残差(分)',
        ...(swift ? ['确认方式', '预计让渡上限(分)', '恢复分数', '强信号解除'] : []),
      ].map((k) => id + ' ' + k),
    ),
  ],
]
function detail(label: string, id: ResilienceScenario, paths: Trajectory[]) {
  for (const p of paths)
    for (const [t, m] of p.months.entries()) {
      const prefix = [label, resilienceLabels[id], p.seed, 1 + Math.floor(t / 2), t % 2 ? '下' : '上']
      periods.push([
        ...prefix,
        m.trained,
        m.anchorN,
        m.feedback,
        m.ai,
        m.stage,
        m.fixedAI,
        m.marketing,
        m.explored,
        m.expectedExplorationCost,
        m.policyChanges,
      ])
      for (const [segment, g] of Object.entries(m.groups)) {
        const a = g.guard!,
          h = g.monitor!,
          v = h.memory!
        groups.push([
          ...prefix,
          segment,
          g.eligible,
          a.delta,
          a.fixedDelta,
          a.cost,
          h.status,
          v.selected,
          v.version,
          v.saved,
          g.contests,
          g.currentDraws,
          g.historyDraws,
          a.targeted,
          a.targetMass,
          a.targetCost,
          v.compared,
          v.currentESS,
          v.historyESS,
          v.lowerCents,
          a.reviewed,
          a.reviewMass,
          a.reviewCost,
          a.switched.margin,
          a.switched.decay,
          a.switched.stop,
          a.expectedSwitch,
          ...(swift
            ? [
                v.rawMeanCents,
                v.balancedMeanCents,
                v.recentReversal,
                a.pendingSwitches,
                a.pendingLoss,
                a.maxPendingLoss,
              ]
            : []),
          ...actionIds.flatMap((key) => {
            const state = h.actions?.[key],
              cell = a.checks?.[key]
            return [
              a.assigned[key] ?? 0,
              state?.status,
              state?.phase,
              state?.n,
              state?.residualCents,
              state?.calibrationCents,
              state?.reviewN,
              cell?.regular,
              cell?.reviewed,
              cell?.n,
              cell?.raw,
              cell?.calibrated,
              ...(swift
                ? [state?.confirmation, state?.lossLimitCents, state?.recoveryScore, state?.fastRelease]
                : []),
            ]
          }),
        ])
      }
    }
}
for (const id of resilienceScenarios) detail('新版', id, study.runs[id])
for (const id of resiliencePairs) detail('上版', id, study.prior[id])
output('-periods', periods)
output('-groups', groups)
output('-recovery', [
  [
    '分群',
    '动作',
    '路径种子',
    '突降时已受保护',
    '进入持续保护天数',
    '第9月初受保护',
    '试恢复天数',
    '进一步放量天数',
    '解除天数',
    '首次常规分配天数',
    '恢复后达原量一半并持续30天的起始天数',
    '低迷对照误解除天数',
    '低迷对照持续放量天数',
    '上版回升后持续放量天数',
    '上版低迷期持续放量天数',
    '第1–4月分配',
    '第5–8月分配',
    '恢复后分配',
    '低迷对照分配',
    '上版恢复后分配',
    '上版低迷对照分配',
    '回升组复查',
    '低迷组复查',
  ],
  ...r.actions.flatMap((a) =>
    a.records.map((p) => [
      a.segment,
      a.action,
      p.seed,
      p.already,
      p.lockDays,
      p.eligible,
      p.trial,
      p.ramp,
      p.release,
      p.regular,
      p.held,
      p.falseRelease,
      p.falseReturn,
      p.oldHeld,
      p.oldFalse,
      p.original,
      p.middle,
      p.back,
      p.flat,
      p.oldBack,
      p.oldFlat,
      p.reviewBack,
      p.reviewFlat,
    ]),
  ),
])
output('-diagnostics', [
  [
    '版本',
    '场景',
    '新预警次数',
    '预警动作期',
    '持续保护动作期',
    '保护中不足100条的动作期',
    '复查数',
    '复查预算期望次数',
    '复查期望损失(元/2万次)',
    '定向探索期望损失(元/2万次)',
    '预测核对人数',
    '原平均绝对偏差(元)',
    '校准后平均绝对偏差(元)',
    '有分歧模型对',
    '样本达标模型对',
    '新模型获选模型对',
    '新模型晋升留存模型对',
    '延期模型对',
  ],
  ...[...r.cases, ...r.prior].map((s) => {
    const d = s.diagnostics
    return [
      'stage' in s ? '新版' : '上版',
      s.name,
      d.freshAlerts,
      d.occasions,
      d.held,
      d.sparse,
      d.reviewed,
      d.reviewMass,
      d.reviewCost / 100,
      d.targetCost / 100,
      d.eligible,
      d.raw == null ? null : d.raw / 100,
      d.calibrated == null ? null : d.calibrated / 100,
      d.compared,
      d.assessed,
      d.won,
      d.promoted,
      d.extended,
    ]
  }),
])
if (check)
  output('-verification', [
    [
      '独立验证条件',
      '种子',
      '近期真实人均净差(分)',
      '上版通过门槛',
      '新版通过门槛',
      '上版决策下限(分)',
      '新版决策下限(分)',
      '近期新模型显著落后',
    ],
    ...check.map((c) => [
      c.label,
      c.seed,
      c.lateGap,
      c.previous,
      c.current,
      c.oldLower,
      c.newLower,
      c.reversed,
    ]),
  ])
if (latest)
  output('-timing', [
    [
      '路径种子',
      '分群',
      '动作',
      '两版均受保护',
      '上版受保护',
      '新版受保护',
      '上版解除天数',
      '新版解除天数',
      '新版强信号解除',
      '上版低迷误解除天数',
      '新版低迷误解除天数',
      '上版持续放量天数',
      '新版持续放量天数',
      '上版突降后至保护天数',
      '新版突降后至保护天数',
      '上版第5至12月低迷期曾误解除',
      '新版第5至12月低迷期曾误解除',
      '新版低迷误解除次数',
      '强信号误解除次数',
      '下期重新锁定次数',
      '新版误解除后常规分配',
      '上版误解除后常规分配',
    ],
    ...latest.timing.map((x) => [
      x.seed,
      x.segment,
      x.action,
      x.common,
      x.old.eligible,
      x.current.eligible,
      x.old.days,
      x.current.days,
      x.current.fast,
      x.oldLow.days,
      x.currentLow.days,
      x.oldVolume,
      x.volume,
      x.oldLow.lockDays,
      x.currentLow.lockDays,
      x.oldLow.everReleased,
      x.currentLow.everReleased,
      x.currentLow.openings,
      x.currentLow.early,
      x.currentLow.relocked,
      x.currentLow.regular,
      x.oldLow.regular,
    ]),
  ])
output('', latest ? swiftRows(latest) : resilienceRows(r))
writeFileSync(base + '-summary.json', JSON.stringify(r) + '\n')
writeFileSync(
  base + '.html',
  '<!doctype html>' +
    coffeeDocument(
      <>
        <h1 className="report-title">
          <span>Looptavi</span>
          {swift ? '快速恢复与止损复核验证' : '持续止损与渐进恢复验证'}
        </h1>
        <Resilience report={r} />
      </>,
    ),
)
console.log('已核对', periods.length - 1, '条半月记录，', groups.length - 1, '条分群账目')
