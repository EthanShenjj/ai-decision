'use client'

import { useState, type ComponentProps } from 'react'
import actions from '../docs/coffeebar-lifetime-actions.json'
import archive from '../docs/coffeebar-lifetime.json'
import runs from '../docs/coffeebar-lifetime-replications.json'
import audit from '../docs/coffeebar-lifetime-audit.json'
import { count, Table } from './ui'
import Lifetime from './evaluation-lifetime'
import Differences from './evaluation-differences'
import type { DifferenceArchive } from '../lib/decision-differences'
import { guardDifference } from '../lib/member-tracking'
import { type TrackingReport } from '../lib/member-contract'

export default function Decisions(props: Omit<ComponentProps<typeof Differences>, 'cohort'>) {
  return (
    <Differences {...props} cohort={actions as DifferenceArchive} cohortModel={audit.weeks[0].model} />
  )
}
export function LongValue({ jump }: { jump?: { stage: string } }) {
  const [local, change] = useState(false)
  return (
    <>
      <Lifetime jump={jump} onSourceChange={change} />
      {!local && <Diagnostics />}
    </>
  )
}
const money = (cents: number) =>
  (cents < 0 ? '−' : cents > 0 ? '+' : '') + '¥' + (Math.abs(cents) / 100).toFixed(2)
const paired = (m: { net: number[]; n: number }, ref = 1) => money((m.net[0] - m.net[ref]) / m.n)
const report = archive as unknown as TrackingReport
const replay = audit.replay as Record<string, typeof audit.replay.全部会员>
const rows = report.stages.map((v) => {
  const p = v.points.at(-1)!
  const { ai: a, rules: b, none: c } = p.groups
  return {
    stage: v.stage,
    a: a.n,
    b: b.n,
    weight: (a.n + b.n + c.n) / report.meta.n,
    delta: p.vs.rules!.delta,
  }
})
const reps = runs.summary
const weighted = rows.reduce((n, r) => n + r.delta * r.weight, 0)
const { ai: a, rules: b } = report.overall.points.at(-1)!.groups
const afterRefund = (a.gross - a.refund) / a.n - (b.gross - b.refund) / b.n
const change = audit.weeks.reduce((n, w) => n + w.changed, 0)
const total = audit.weeks.reduce((n, w) => n + w.opportunities, 0)
const pp = (v: number) => (100 * v).toFixed(2)
function probeSafety(g: (typeof audit.probes)[number]['groups'], key: 'late' | 'quit') {
  const [x, y] = g
  const r = guardDifference(x[key], x.end.n, y[key], y.end.n)!
  const { minLate, maxOptout } = report.meta
  const status =
    key === 'late'
      ? r.low >= minLate
        ? '通过'
        : r.high < minLate
          ? '越界'
          : '证据不足'
      : r.high <= maxOptout
        ? '通过'
        : r.low > maxOptout
          ? '越界'
          : '证据不足'
  return pp(r.delta) + ' [' + pp(r.low) + ', ' + pp(r.high) + '] · ' + status
}
function Diagnostics() {
  return (
    <div className="ev-blocks lt-report lt-audit">
      <section>
        <h2>模拟复核 · 全体会员</h2>
        <p>
          90 天内，AI 相对人工规则的人均实收差为 {money(afterRefund)}，人均渠道费差为{' '}
          {money(a.channel / a.n - b.channel / b.n)}，人均赠品成本差为{' '}
          {money(a.subsidy / a.n - b.subsidy / b.n)}。多收的金额没有覆盖新增费用。
        </p>
        <Table
          heads={['每名入组会员', '推送次数', '邮件次数', '短信次数', '核销赠品次数', '无补贴订单']}
        >
          {[a, b].map((g, i) => (
            <tr key={i}>
              <td>{i ? '人工规则' : 'AI'}</td>
              {[g.sent.push, g.sent.email, g.sent.sms, audit.effects[i].gifts, g.organic].map((n, k) => (
                <td key={k}>{(n / g.n).toFixed(2)}</td>
              ))}
            </tr>
          ))}
        </Table>
        <details>
          <summary>为什么同人回放与随机分组的方向不同</summary>
          <p>
            人工组有更多高频熟客，AI
            组有更多首单新客。按全体的入组阶段占比统一加权后，组内人均差加权合计为 {money(weighted)}
            。另将每名会员的自然需求固定，用同一组周模型回放两种策略，90 天人均差为{' '}
            {paired(replay.全部会员)}。这两项用于检查人群构成和模拟机制，评审沿用原始随机分组。
          </p>
          <Table heads={['入组阶段', 'AI 人数', '规则人数', '统一权重', '组内人均差', '同人回放人均差']}>
            {rows.map((r) => (
              <tr key={r.stage}>
                <td>{r.stage}</td>
                <td>{count(r.a)}</td>
                <td>{count(r.b)}</td>
                <td>{(100 * r.weight).toFixed(2)}%</td>
                <td>{money(r.delta)}</td>
                <td>{paired(replay[r.stage])}</td>
              </tr>
            ))}
          </Table>
          <p>
            同人回放中，首轮的 72 小时人均净差为{' '}
            {money((replay.全部会员.early[0] - replay.全部会员.early[1]) / report.meta.n)}。有{' '}
            {count(replay.全部会员.reversals)} 人先领先、90 天后落后。后续状态会随策略改变，不能把 90
            天差额全部归给第一次动作。
          </p>
        </details>
        <details>
          <summary>另做 {runs.config.runs} 批独立模拟，退订差异是否稳定</summary>
          <p>
            每批另生成 {count(runs.config.n)}{' '}
            人，重新分组、训练和更新。每批权重相同，正向批次数仅按点估计统计。重复模拟可以检验随机波动，仍然依赖同一套行为假设。
          </p>
          <Table heads={['90 天人均净差', '平均', '最小', '最大', '正向批次']}>
            {[reps.vsRules, reps.weighted, reps.vsNone, reps.paired].map((s, i) => (
              <tr key={i}>
                <td>
                  {
                    [
                      'AI 相对规则',
                      'AI 相对规则 · 统一入组阶段权重',
                      'AI 相对不触达',
                      '同人回放 · AI 相对规则',
                    ][i]
                  }
                </td>
                <td>{money(s.mean)}</td>
                <td>{money(s.min)}</td>
                <td>{money(s.max)}</td>
                <td>
                  {s.positive} / {runs.config.runs}
                </td>
              </tr>
            ))}
          </Table>
          <p>
            邮件、短信退订率分别有 {reps.optout.email.positive} 批和 {reps.optout.sms.positive}{' '}
            批高于规则，平均高出 {(100 * reps.optout.email.mean).toFixed(2)} 和{' '}
            {(100 * reps.optout.sms.mean).toFixed(2)} 个百分点。
          </p>
        </details>
        <details>
          <summary>每周选路与模型更新</summary>
          <p>
            在同人回放的 {count(total)} 次 AI 决策中，{count(change)}{' '}
            次与同一时刻、同一输入下的固定规则不同。模型训练仅使用独立预热数据和随机 AI
            组此前已结算的有效记录。
          </p>
          <Table
            heads={[
              '周模型',
              '训练记录',
              '改选率',
              '加购提醒',
              '新品推送',
              '会员邮件',
              '赠品短信',
              '主动不发',
              '无资格',
            ]}
          >
            {audit.weeks.map((w) => (
              <tr key={w.model}>
                <td>{w.model}</td>
                <td>{count(w.n)}</td>
                <td>{((w.changed * 100) / w.opportunities).toFixed(1)}%</td>
                {[
                  w.choices[0].cart,
                  w.choices[0].menu,
                  w.choices[0].member,
                  w.choices[0].gift,
                  w.choices[0].no_action - w.forced,
                  w.forced,
                ].map((v, i) => (
                  <td key={i}>{count(v)}</td>
                ))}
              </tr>
            ))}
          </Table>
        </details>
        <details>
          <summary>如果会员不响应、提前购买或加倍疲劳</summary>
          <p>
            固定周模型，在前 20,000 人上重放不同假设。只收取费用时 AI
            应当亏损。若疲劳和赠品依赖加倍，两种营销策略都有可能比不发更差。
          </p>
          <Table heads={['模拟假设', 'AI 相对规则 · 人均', 'AI 相对不触达 · 人均']}>
            {audit.sensitivity.map((m) => (
              <tr key={m.label}>
                <td>{m.label}</td>
                <td>{paired(m)}</td>
                <td>{paired(m, 2)}</td>
              </tr>
            ))}
          </Table>
        </details>
      </section>
      <section>
        <h2>单独验证两种动作</h2>
        <p>
          沿用最初 2 万人回放提出的两个问题。每个实验另生成 20,000
          人，随机平分，只在首日干预一次。下表展示前一动作减后一动作的人均净差，90
          天区间已对两项比较做校正。
        </p>
        <Table heads={['实验前条件', '动作比较', '72 小时', '90 天', '90 天区间', '退订人数']}>
          {audit.probes.map((q, i) => (
            <tr key={q.stage}>
              <td>{i ? '高频熟客，有推送授权' : '加购未付，无推送、有短信授权'}</td>
              <td>{i ? '不触达 − 新品推送' : '赠品短信 − 不触达'}</td>
              <td>{money(q.short.delta)}</td>
              <td>{money(q.long.delta)}</td>
              <td>
                {money(q.long.low)} 至 {money(q.long.high)}
              </td>
              <td>
                {q.groups[0].quit} / {q.groups[1].quit}
              </td>
            </tr>
          ))}
        </Table>
        <details>
          <summary>核对单次触达的退订与后期购买风险</summary>
          <p>
            退订与第 61–90
            天购买率差均用百分点，沿用主实验的容忍值。两个小实验共四项，合并作区间校正。每个实验只统计试验渠道的新增退订。
          </p>
          <Table heads={['试验', '试验渠道退订差及区间', '后期购买率差及区间']}>
            {audit.probes.map((q, i) => (
              <tr key={q.stage}>
                <td>{i ? '高频停发推送' : '加购赠品短信'}</td>
                <td>{probeSafety(q.groups, 'quit')}</td>
                <td>{probeSafety(q.groups, 'late')}</td>
              </tr>
            ))}
          </Table>
        </details>
        <p>
          赠品短信有收益信号，但退订越界，下一轮应优先比较低补贴、低频方案。对高频熟客停发一次，长期区间仍跨零。两项均为独立模拟，不计入主实验的
          10 万人。
        </p>
      </section>
    </div>
  )
}
