import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpliftDecision, UpliftEditor, upliftLabel } from '../app/uplift'
import { V250Diagnostics } from '../app/v250'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, verifyPlan } from '../lib/agent/rules'
import { offlineTurn } from '../lib/agent/simulation-intent'
import { example, v250Defaults, v251Defaults, v262Defaults } from '../lib/domain'
import { choose } from '../lib/engine'
import { Store } from '../lib/store'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'
const windows = '短信从实际发送起算 6 小时，邮件从实际送达起算 48 小时，开启多触点回看 3 天'

test('V2.6.2 is opt-in and preserves the existing Hermes and learning configuration', () => {
  const old = localPlan(request + '，开启 V2.5.1，关闭长期价值，探索比例 2%')
  assert.ok('plan' in old)
  const next = localPlan('升级到 V2.6.2', old.plan)
  assert.ok('plan' in next)
  const uplift = old.plan.revenue!.uplift!
  assert.deepEqual(next.plan.revenue, {
    ...old.plan.revenue,
    uplift: { ...uplift, v250: { ...v262Defaults, longTerm: false } },
  })
  for (const key of ['input', 'output', 'channels', 'features', 'hours', 'multiTouch'] as const)
    assert.deepEqual(next.plan[key], old.plan[key])
  assert.deepEqual(next.config.actions, old.config.actions)
  assert.equal(verifyPlan(next.plan, '升级到 V2.6.2', old.plan), undefined)
  assert.ok(verifyPlan(next.plan, '维持探索比例 2%', old.plan))
  assert.ok(verifyPlan(old.plan, '开启 V2.6.2', old.plan))
  for (const text of ['关闭 V2.6.2', '回到 V2.5.1']) {
    const rollback = localPlan(text, next.plan)
    assert.ok('plan' in rollback)
    assert.deepEqual(rollback.plan.revenue, old.plan.revenue)
    assert.equal(verifyPlan(rollback.plan, text, next.plan), undefined)
  }
  const base = { ...uplift, v250: { ...v250Defaults, stability: false, donorId: 'source' } }
  const on = { ...base, v250: { ...v262Defaults, donorId: 'source' } }
  assert.deepEqual(requestedUplift('开启联合归因与分群恢复（V2.6.2）', base), on)
  assert.deepEqual(requestedUplift('回到 V2.5.0', on), {
    ...base,
    v250: { ...v250Defaults, donorId: 'source' },
  })
  for (const text of [
    '是否开启 V2.6.2？',
    '开启 V2.6.2，关闭快速恢复',
    '开启 V2.6.2，关闭持续学习与恢复',
    '关闭快速恢复',
    '改为 TA 分群同步',
  ])
    assert.ok('question' in localPlan(text, next.plan), text)
})

test('V2.6.2 keeps per-channel clocks and touch history until an explicit compatible rollback', () => {
  const old = localPlan(request + '，开启 V2.5.1')
  assert.ok('plan' in old)
  assert.ok('question' in localPlan(windows, old.plan))
  const edit = '开启 V2.6.2，' + windows
  const current = localPlan(edit, old.plan)
  assert.ok('plan' in current)
  assert.equal(verifyPlan(current.plan, edit, old.plan), undefined)
  assert.equal(current.plan.hours, 72)
  assert.deepEqual(current.plan.attributionHours, { sms: 6, email: 48 })
  assert.deepEqual(current.plan.attributionFrom, { sms: 'sent', email: 'delivered' })
  assert.deepEqual(current.plan.multiTouch, { lookbackHours: 72 })
  assert.equal(current.config.actions.find((a) => a.id === 'no_action')?.attributionFrom, undefined)
  const unchanged = localPlan('探索比例 3%', current.plan)
  assert.ok('plan' in unchanged)
  assert.deepEqual(unchanged.config.actions, current.config.actions)
  assert.deepEqual(unchanged.config.multiTouch, current.config.multiTouch)
  assert.deepEqual(unchanged.plan.revenue?.uplift?.v250, v262Defaults)
  for (const text of [
    '关闭 V2.6.2',
    '回到 V2.5.0',
    '回到 V2.5.1',
    '邮件窗口 90 天',
    '短信从决策生效起算',
  ])
    assert.ok('question' in localPlan(text, current.plan), text)
  assert.ok(verifyPlan(old.plan, '回到 V2.5.1', current.plan))
  const text = '回到 V2.5.1，关闭多触点，统一窗口 72 小时，统一从决策生效起算'
  const rollback = localPlan(text, current.plan)
  assert.ok('plan' in rollback)
  assert.equal(verifyPlan(rollback.plan, text, current.plan), undefined)
  assert.deepEqual(rollback.plan.revenue?.uplift?.v250, v251Defaults)
  assert.equal(rollback.plan.attributionHours, undefined)
  assert.equal(rollback.plan.multiTouch, undefined)
  assert.ok(rollback.config.actions.every((a) => (a.attributionFrom ?? 'decision') === 'decision'))
})

test('V2.6.2 surfaces its rollback requirements, decision clocks and execution evidence locally', () => {
  const result = localPlan(request + '，开启 V2.6.2，' + windows)
  assert.ok('plan' in result && result.preview.uplift?.v250)
  const { config } = result
  // The default sample has opted out of SMS. Use an eligible user for the two-clock display.
  const preview = choose(
    config,
    { ...example(config), sms_allowed: true },
    { id: 'M000', params: {} },
    42,
  )
  assert.match(upliftLabel(config.revenue!.uplift!), /V2\.6\.2/)
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: config, set: () => {} }))
  assert.match(editor, /联合归因与分群恢复（V2\.6\.2）/)
  assert.match(editor, /回退前/)
  assert.equal(preview.uplift!.v250!.integrated, true)
  assert.deepEqual(preview.uplift!.v250!.touchMatched, [])
  preview.uplift!.v250!.touchMatched = ['sms']
  const score = preview.scores.find((s) => s.id === 'sms')
  assert.ok(score)
  score.reliability = 0.73
  const receipt = renderToStaticMarkup(createElement(UpliftDecision, { p: config, result: preview }))
  assert.match(receipt, /V2\.6\.2/)
  assert.match(receipt, /实际发送起算 6 小时/)
  assert.match(receipt, /实际送达起算 48 小时/)
  assert.match(receipt, /预计执行成功率 73.00%/)
  assert.match(receipt, /匹配历史触达上下文的路径/)
  const analytics = renderToStaticMarkup(createElement(V250Diagnostics, { rows: [{ eval: preview }] }))
  assert.match(analytics, /V2\.6\.2 联合归因与分群恢复 · 1 条决策/)
  assert.match(analytics, /1 条至少有一条路径匹配历史触达上下文/)
})

test('V2.6.2 applies requested attribution edits to a read-only simulation', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const old = localPlan(request + '，开启 V2.6.2')
  assert.ok('plan' in old)
  const reply = offlineTurn(windows + '，试算', old.plan, db, {
    kind: 'sample',
    size: 100,
    active: true,
  })
  assert.ok('plan' in reply && reply.simulation)
  assert.deepEqual(reply.plan.attributionHours, { sms: 6, email: 48 })
  assert.deepEqual(reply.plan.multiTouch, { lookbackHours: 72 })
  assert.equal(db.all('draft').length, 0)
})
