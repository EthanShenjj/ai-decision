import { channels } from '../lib/member-contract'
import {
  strategies,
  type ObjectiveReport,
  type ObjectiveTotal,
  type ObjectiveView,
  type Reference,
  type Risk,
} from '../lib/objective-contract'
import { channelNames, sum } from './lifetime-results'
import policy from '../examples/coffeebar/policy.json'

export const names = { long: '优化后 AI', ai: '原 AI', rules: '运营规则', none: '不触达' }
export const references: Reference[] = ['ai', 'rules']
export const risks: Risk[] = ['late', ...channels]
export const riskLabel = (k: Risk) => (k === 'late' ? '第 61–90 天购买率' : channelNames[k] + '退订率')
export const guardRate = (g: ObjectiveTotal, k: Risk) =>
  k === 'late' ? g.late / g.n : g.allowed[k] ? g.out[k] / g.allowed[k] : null
export const meanNet = (g: ObjectiveTotal) => g.net / g.n
export const cash = (g: ObjectiveTotal) => (g.gross - g.refund) / g.n
export const fees = (g: ObjectiveTotal) => (g.channel + g.subsidy) / g.n
export const actionName = (id: string) => policy.actions.find((a) => a.id === id)?.name ?? id
export const objectiveVersion = (c: ObjectiveReport['config']) =>
  c.repeatCents === undefined ? '初版' : '复购保护版'

// One view per export. No individual examples or profile fields in aggregate CSVs.
export function objectiveRows(report: ObjectiveReport, view: ObjectiveView): unknown[][] {
  const c = report.config
  const rows: unknown[][] = [
    [
      '实验',
      '画像种子',
      '入组阶段',
      '会员数',
      '累计天数',
      '策略或差值方向',
      '指标',
      '单位',
      '值',
      '同时区间下限',
      '同时区间上限',
      '门槛',
      '护栏判读',
      '疲劳扣分(分/单位)',
      '疲劳每周保留比例',
      '退订成本(分/次)',
      '复购奖励(分/人)',
    ],
  ]
  for (const [i, p] of view.points.entries()) {
    const add = (
      group: string,
      label: string,
      unit: string,
      value: number | null,
      lo?: number,
      hi?: number,
      limit?: number,
      result?: string,
    ) => {
      rows.push([
        'CoffeeBar 同人模拟 · ' + objectiveVersion(c),
        c.seed,
        view.stage,
        p.groups.long.n,
        p.day,
        group,
        label,
        unit,
        value,
        lo,
        hi,
        limit,
        result,
        c.fatigueCents,
        c.decay,
        c.exitCents,
        c.repeatCents ?? 0,
      ])
    }
    for (const k of strategies) {
      const g = p.groups[k],
        name = names[k]
      for (const [label, value] of [
        ['支付', g.gross],
        ['退款', g.refund],
        ['渠道费', g.channel],
        ['赠品成本', g.subsidy],
        ['营销后净收益', g.net],
      ] as const)
        add(name, label, '分', value)
      add(name, '人均实收', '元/人', cash(g) / 100)
      add(name, '人均营销成本', '元/人', fees(g) / 100)
      add(name, '人均净收益', '元/人', meanNet(g) / 100)
      add(name, '有效订单', '单', g.orders)
      add(name, '无补贴订单', '单', g.organic)
      add(name, '复购率', '%', (100 * g.repeat) / g.n)
      add(name, '无补贴复购率', '%', (100 * g.organicRepeat) / g.n)
      add(name, '触达人数', '人', g.reached)
      add(name, '人均发送', '次/人', sum(g.sent) / g.n)
      add(name, '人均送达', '次/人', sum(g.delivered) / g.n)
      for (const ch of channels) {
        const label = channelNames[ch]
        add(name, label + '初始授权', '人', g.allowed[ch])
        add(name, label + '发送', '次', g.sent[ch])
        add(name, label + '送达', '次', g.delivered[ch])
        add(name, label + '新增退订', '人', g.out[ch])
      }
      for (const id of risks) {
        if (id === 'late' && p.day !== 90) continue
        const v = guardRate(g, id)
        add(name, riskLabel(id), '%', v === null ? null : 100 * v)
      }
      if (p.day === 90)
        for (const [id, n] of Object.entries(g.actions)) add(name, '选路 · ' + actionName(id), '次', n)
    }
    for (const k of references) {
      const v = p.vs[k],
        name = names.long + ' 减 ' + names[k]
      add(
        name,
        '累计人均净收益差',
        '元/人',
        v.delta / 100,
        v.low / 100,
        v.high / 100,
        p.day === 90 ? c.minGain / 100 : undefined,
      )
      add(name, '本段人均净收益差', '元/人', (v.delta - (view.points[i - 1]?.vs[k].delta ?? 0)) / 100)
      if (p.day === 90)
        for (const id of risks) {
          const g = view.guards[k][id]
          add(
            name,
            riskLabel(id) + '差',
            '百分点',
            100 * g.delta,
            100 * g.low,
            100 * g.high,
            100 * (id === 'late' ? c.minLate : c.maxOptout),
            g.state,
          )
        }
    }
  }
  return rows
}
