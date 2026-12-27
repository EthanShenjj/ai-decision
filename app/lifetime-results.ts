import {
  arms,
  channels,
  cuts,
  type Arm,
  type Guard,
  type Reading,
  type TrackingReport,
  type TrackingSlice,
  type TrackingView,
} from '@/lib/member-contract'

export const groupNames = { ai: 'A · AI', rules: 'B · 人工规则', none: 'C · 本场景不触达' }
export const sources = { simulation: '模拟分组', workbench: '工作台分组', external: '外部分组' }
export const channelNames = { push: '推送', email: '邮件', sms: '短信' }
export const dayName = (day: number) => (day === 3 ? '72 小时' : day + ' 天')
export const segment = (i: number) => (i === 0 ? '1' : String(cuts[i - 1] + 1)) + '–' + cuts[i] + ' 天'
export const sum = (r: Reading['sent']) => channels.reduce((s, k) => s + r[k], 0)
export const available = (p: TrackingSlice, g: Arm) =>
  p.status === '完整' && p.groups[g].enrolled > 0 && p.groups[g].n === p.groups[g].enrolled
export function mean(p: TrackingSlice, g: Arm) {
  return available(p, g) ? p.groups[g].net / p.groups[g].enrolled : null
}
export function diff(p: TrackingSlice, a: Arm = 'ai', b: Arm = 'rules') {
  const x = mean(p, a),
    y = mean(p, b)
  return x == null || y == null ? null : x - y
}
export function guardDelta(p: TrackingSlice, id: Guard['id']) {
  if (p.day !== 90 || !available(p, 'ai') || !available(p, 'rules')) return null
  const { ai, rules } = p.groups
  if (id === 'late') return ai.late / ai.n - rules.late / rules.n
  if (ai.authMissing[id] || rules.authMissing[id] || !ai.allowed[id] || !rules.allowed[id]) return null
  return ai.out[id] / ai.allowed[id] - rules.out[id] / rules.allowed[id]
}
export function gains(view: TrackingView) {
  return view.points.map((p, i) => {
    const total = diff(p)
    const before = i === 0 ? 0 : diff(view.points[i - 1])
    const same =
      i === 0 || arms.every((g) => p.groups[g].enrolled === view.points[i - 1].groups[g].enrolled)
    return { total, step: total == null || before == null || !same ? null : total - before, same }
  })
}

// Keep IDs, assignment details and individual records out of aggregate exports.
export function lifetimeRows(report: TrackingReport, view: TrackingView) {
  const { meta: m } = report
  const rows: unknown[][] = []
  const base = [
    m.id,
    m.revision,
    sources[m.source],
    m.version,
    m.scope,
    m.asOf,
    report.readyAt,
    m.graceDays,
    report.verified ? '是' : '否',
    m.safe ? '未触发' : '已触发',
    report.verdict,
    report.reasons.join(' / '),
    report.issues.join(' / '),
  ]
  rows.push([
    '实验',
    '修订号',
    '分组来源',
    '指标版本',
    '费用范围',
    '截止时间 UTC',
    '最早评审 UTC',
    '退款宽限天数',
    '分组可核验',
    '安全红线',
    '全体判读',
    '全体依据',
    '数据问题',
    '入组阶段',
    '累计天数',
    '完整性',
    '组别或比较',
    '指标',
    '单位',
    '值',
    '区间下限',
    '区间上限',
    '门槛',
    '判读',
  ])
  const series = gains(view)
  for (const [i, p] of view.points.entries()) {
    const row = (
      name: string,
      metric: string,
      unit: string,
      value?: number | null,
      low?: number,
      high?: number,
      limit?: number,
      state?: string,
    ) =>
      rows.push([
        ...base,
        view === report.overall ? '全部会员' : view.stage,
        p.day,
        p.status,
        name,
        metric,
        unit,
        value,
        low,
        high,
        limit,
        state,
      ])
    for (const g of arms) {
      const r = p.groups[g],
        name = groupNames[g]
      row(name, '入组', '人', r.enrolled)
      row(name, '到期', '人', r.due)
      row(name, '完整', '人', r.n)
      row(name, '待补', '人', r.due - r.n)
      row(name, '覆盖率', '比例', r.enrolled ? r.n / r.enrolled : null)
      for (const k of channels)
        row(
          name,
          channelNames[k] + '授权缺失率',
          '比例',
          r.enrolled ? r.authMissing[k] / r.enrolled : null,
        )
      if (!available(p, g)) continue
      const stat = (metric: string, unit: string, value: number | null) => row(name, metric, unit, value)
      stat('实付', '分', r.gross)
      stat('退款', '分', r.refund)
      stat('渠道费', '分', r.channel)
      stat('补贴与赠品', '分', r.subsidy)
      stat('营销后净收益', '分', r.net)
      stat('人均营销后净收益', '分/人', mean(p, g))
      stat('人均营销成本', '分/人', (r.channel + r.subsidy) / r.enrolled)
      stat('有效订单', '单', r.orders)
      stat('无补贴订单', '单', r.organic)
      stat('付费率', '比例', r.payers / r.enrolled)
      stat('实际触达率', '比例', r.reached / r.enrolled)
      stat('入组前已购', '人', r.prior)
      stat('复购率', '比例', r.prior ? r.repeat / r.prior : null)
      stat('无补贴复购率', '比例', r.prior ? r.organicRepeat / r.prior : null)
      if (p.day === 90) stat('第 61–90 天购买率', '比例', r.late / r.enrolled)
      stat('人均送达', '次/人', sum(r.delivered) / r.enrolled)
      stat('送达次数 P90', '次', r.p90)
      for (const k of channels) {
        const c = channelNames[k]
        stat(c + '发送', '次', r.sent[k])
        stat(c + '送达', '次', r.delivered[k])
        stat(c + '入组已授权', '人', r.allowed[k])
        stat(c + '新增退订', '人', r.out[k])
        stat(
          c + '新增退订率',
          '比例',
          r.allowed[k] && !r.authMissing[k] ? r.out[k] / r.allowed[k] : null,
        )
      }
    }
    const { total, step } = series[i]
    const b = mean(p, 'rules')
    const ab = p.vs.rules,
      ac = p.vs.none
    row('A−B', '人均累计净差', '分/人', total, ab?.low, ab?.high, p.day === 90 ? m.minGain : undefined)
    row('A−B', segment(i) + '新增净差', '分/人', step)
    row('A−B', '相对人均差', '比例', total != null && b != null && b > 0 ? total / b : null)
    row('A−B', '按 AI 组规模折算', '分', total == null ? null : total * p.groups.ai.enrolled)
    row('A−C', '人均累计净差', '分/人', diff(p, 'ai', 'none'), ac?.low, ac?.high)
    row('B−C', '人均累计净差', '分/人', diff(p, 'rules', 'none'))
    if (p.day === 90)
      for (const g of view.guards) {
        const late = g.id === 'late'
        row(
          'A−B',
          g.id === 'late' ? '后期购买率下限' : channelNames[g.id] + '退订率上限',
          '比例差',
          guardDelta(p, g.id),
          g.interval?.low,
          g.interval?.high,
          late ? m.minLate : m.maxOptout,
          view !== report.overall ? '分群探索' : report.verified ? g.state : '仅描述',
        )
      }
  }
  return rows
}
