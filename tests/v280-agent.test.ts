import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpliftEditor, upliftLabel } from '../app/uplift'
import { V250Diagnostics } from '../app/v250'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, verifyPlan } from '../lib/agent/rules'
import { offlineTurn } from '../lib/agent/simulation-intent'
import { v265Defaults, v270Defaults, v280Defaults } from '../lib/domain'
import { Store } from '../lib/store'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'
const clocks = '短信从实际发送起算 6 小时，邮件从实际送达起算 48 小时，开启多触点回看 3 天'

test('V2.7 and V2.8 retain the Hermes routing contract and explicit opt-outs on upgrade and rollback', () => {
  const old = localPlan(request + '，开启 V2.6.5，关闭长期价值，探索比例 2%，' + clocks)
  assert.ok('plan' in old)
  const middle = localPlan('从 V2.6.5 升级到 V2.7.0', old.plan)
  assert.ok('plan' in middle)
  assert.deepEqual(middle.plan.revenue!.uplift!.v250, { ...v270Defaults, longTerm: false })
  const rollbackCases: [string, Extract<ReturnType<typeof localPlan>, { plan: unknown }>][] = [
    ['关闭 V2.8.0', middle],
    ['从 V2.8.0 降级到 V2.7.0', middle],
    ['从 V2.8.0 回退到 V2.6.5', old],
  ]
  for (const [from, edit] of [
    [old.plan, '升级到 V2.8.0'],
    [middle.plan, '从 V2.7.0 升级到 V2.8.0'],
    [middle.plan, '启用同价归因与智能迁移（V2.8.0）'],
  ] as const) {
    const next = localPlan(edit, from)
    assert.ok('plan' in next)
    assert.deepEqual(next.config.revenue, {
      ...old.config.revenue,
      uplift: { ...old.config.revenue!.uplift, v250: { ...v280Defaults, longTerm: false } },
    })
    assert.deepEqual(next.config.actions, old.config.actions)
    for (const field of ['input', 'output', 'multiTouch', 'channels', 'features', 'hours'] as const)
      assert.deepEqual(next.plan[field], old.plan[field])
    assert.equal(verifyPlan(next.plan, edit, from), undefined)
    assert.ok(verifyPlan(from, edit, from))
    assert.ok(verifyPlan(next.plan, '保持探索比例 2%', from))
    for (const [command, reference] of rollbackCases) {
      const result = localPlan(command, next.plan)
      assert.ok('plan' in result)
      assert.deepEqual(result.plan.revenue, reference.plan.revenue)
      assert.deepEqual(result.config.actions, reference.config.actions)
      assert.equal(verifyPlan(result.plan, command, next.plan), undefined)
    }
    for (const text of ['关闭 V2.7.0', '关闭 V2.6.5', '切回 V2.5.1', '关闭快速恢复', '改为 TA 分群同步'])
      assert.ok('question' in localPlan(text, next.plan), text)
  }
})

test('V2.8 local planner retains manual source, flags, prerequisites, and sampling settings', () => {
  const common = { exploreBps: 225, minSamples: 85 }
  const options = { donorId: 'manual', hierarchy: false }
  const prior = { ...common, v250: { ...v265Defaults, ...options } }
  const middle = { ...common, v250: { ...v270Defaults, ...options } }
  const next = { ...common, v250: { ...v280Defaults, ...options } }
  assert.deepEqual(requestedUplift('开启小时减发与小流量恢复（V2.7.0）', prior), middle)
  assert.deepEqual(requestedUplift('关闭 V2.7.0', middle), prior)
  assert.deepEqual(requestedUplift('开启同价归因与智能迁移', prior), next)
  for (const text of ['启用放量保护与动态归因', '开启联合归因与分群恢复', '开启小时减发与小流量恢复'])
    assert.deepEqual(requestedUplift(text, next), next)
  assert.deepEqual(requestedUplift('探索比例改为 3%', next), { ...next, exploreBps: 300 })
  for (const text of [
    '能否升级到 V2.8.0',
    '升级到 V2.7.0，关闭持续学习与恢复',
    '启用 V2.8.0，关闭快速恢复',
    '开启 V2.8.0，开启自适应探索',
  ])
    assert.equal(typeof requestedUplift(text, prior), 'string', text)
})

test('V2.7 and V2.8 show the active release in previews and support a read-only comparison', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const prior = localPlan(request + '，开启 V2.6.5')
  assert.ok('plan' in prior)
  for (const [version, title] of [
    ['V2.7.0', '小时减发与小流量恢复'],
    ['V2.8.0', '同价归因与智能迁移'],
  ] as const) {
    const reply = offlineTurn('升级到 ' + version + '，试算对比', prior.plan, db, {
      kind: 'sample',
      size: 100,
      active: true,
    })
    assert.ok('plan' in reply && reply.simulation)
    assert.equal(reply.simulation.compare, 'previous')
    assert.ok(upliftLabel(reply.config.revenue!.uplift!).includes(version))
    const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: reply.config, set: () => {} }))
    assert.ok(editor.includes(title + '（' + version + '）'))
    const stats = renderToStaticMarkup(
      createElement(V250Diagnostics, { rows: [{ eval: reply.preview }] }),
    )
    assert.ok(stats.includes(version + ' ' + title + ' · 1 条决策'))
    assert.ok(!stats.includes('V2.6.5'))
  }
  assert.equal(db.all('draft').length, 0)
})
