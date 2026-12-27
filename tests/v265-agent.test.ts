import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CreditAudit } from '../app/operations'
import { UpliftDecision, UpliftEditor, upliftLabel } from '../app/uplift'
import { V250Diagnostics } from '../app/v250'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, verifyPlan } from '../lib/agent/rules'
import { offlineTurn } from '../lib/agent/simulation-intent'
import { v251Defaults, v262Defaults, v265Defaults } from '../lib/domain'
import { Store } from '../lib/store'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'
const clocks = '短信从实际发送起算 6 小时，邮件从实际送达起算 48 小时，开启多触点回看 3 天'

test('V2.6.5 upgrades and rolls back the decision policy without rewriting the channel contracts', () => {
  const old = localPlan(request + '，开启 V2.6.2，关闭长期价值，探索比例 2%，' + clocks)
  assert.ok('plan' in old)
  assert.deepEqual(old.plan.revenue?.uplift?.v250, { ...v262Defaults, longTerm: false })
  for (const text of ['升级到 V2.6.5', '从 V2.6.2 升级到 V2.6.5', '开启放量保护与动态归因（V2.6.5）']) {
    const next = localPlan(text, old.plan)
    assert.ok('plan' in next)
    assert.deepEqual(next.plan.revenue, {
      ...old.plan.revenue,
      uplift: { ...old.plan.revenue!.uplift, v250: { ...v265Defaults, longTerm: false } },
    })
    assert.deepEqual(next.config.actions, old.config.actions)
    assert.deepEqual(next.config.multiTouch, old.config.multiTouch)
    assert.equal(next.plan.input, old.plan.input)
    assert.equal(next.plan.output, old.plan.output)
    assert.equal(verifyPlan(next.plan, text, old.plan), undefined)
    assert.ok(verifyPlan({ ...next.plan, input: 'csv' }, text, old.plan))
    assert.ok(verifyPlan({ ...next.plan, channels: [...next.plan.channels].reverse() }, text, old.plan))
    assert.ok(verifyPlan(old.plan, text, old.plan))
    assert.ok(verifyPlan(next.plan, '维持探索比例 2%', old.plan))
    assert.ok(verifyPlan(old.plan, '维持探索比例 2%', next.plan))
    for (const off of ['关闭 V2.6.5', '切回 V2.6.2', '从 V2.6.5 回退到 V2.6.2']) {
      const back = localPlan(off, next.plan)
      assert.ok('plan' in back)
      assert.deepEqual(back.plan.revenue, old.plan.revenue)
      assert.deepEqual(back.config.actions, old.config.actions)
      assert.deepEqual(back.config.multiTouch, old.config.multiTouch)
      assert.equal(verifyPlan(back.plan, off, next.plan), undefined)
    }
    for (const conflict of ['关闭 V2.6.2', '回到 V2.5.1', '关闭快速恢复', '关闭持续学习与恢复'])
      assert.ok('question' in localPlan(conflict, next.plan), conflict)
  }
})

test('V2.6.5 retains the donor, other learning flags and budget on ordinary edits', () => {
  const base = {
    exploreBps: 250,
    minSamples: 77,
    v250: { ...v251Defaults, donorId: 'source', hierarchy: false },
  }
  const expected = { ...base, v250: { ...base.v250, integrated: true, adaptive: true } }
  assert.deepEqual(requestedUplift('启用 V2.6.5', base), expected)
  assert.deepEqual(requestedUplift('关闭 V2.6.5', base), base)
  assert.deepEqual(requestedUplift('开启联合归因与分群恢复', expected), expected)
  assert.deepEqual(requestedUplift('切回 V2.5.1', expected), base)
  assert.deepEqual(requestedUplift('探索比例改为 3%', expected), { ...expected, exploreBps: 300 })
  for (const conflict of [
    '能否升级到 V2.6.5',
    '开启 V2.6.5，关闭快速恢复',
    '开启 V2.6.5，开启自适应探索',
  ])
    assert.equal(typeof requestedUplift(conflict, base), 'string', conflict)
})

test('V2.6.5 previews render the active version and separate payment from channel credit', () => {
  const on = localPlan(request + '，开启 V2.6.5，' + clocks)
  assert.ok('plan' in on && on.preview.uplift?.v250?.adaptive)
  assert.deepEqual(on.config.revenue!.uplift!.v250, v265Defaults)
  assert.match(upliftLabel(on.config.revenue!.uplift!), /V2\.6\.5/)
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: on.config, set: () => {} }))
  assert.match(editor, /放量保护与动态归因（V2\.6\.5）/)
  assert.match(editor, /关闭此项回到 V2\.6\.2/)
  const receipt = renderToStaticMarkup(
    createElement(UpliftDecision, { p: on.config, result: on.preview }),
  )
  assert.match(receipt, /V2\.6\.5/)
  assert.match(receipt, /结算窗口/)
  const stats = renderToStaticMarkup(createElement(V250Diagnostics, { rows: [{ eval: on.preview }] }))
  assert.match(stats, /V2\.6\.5 放量保护与动态归因 · 1 条决策/)
  assert.doesNotMatch(stats, /V2\.6\.2/)
  const audit = renderToStaticMarkup(
    createElement(CreditAudit, {
      audit: {
        windowHours: 12,
        linked: 80,
        controls: 120,
        withheld: [
          { event: 'order1', reason: 'organic' },
          { event: 'order2', reason: 'late' },
        ],
      },
    }),
  )
  assert.match(audit, /渠道归因窗口 12 小时/)
  assert.match(audit, /2 笔实际支付保留在财务记录中/)
  assert.match(audit, /order1 · 疑似自然付费/)
  assert.match(audit, /order2 · 超过动态归因窗口/)
})

test('V2.6.5 can be compared from a V2.6.2 plan without publishing the simulation', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const old = localPlan(request + '，开启 V2.6.2')
  assert.ok('plan' in old)
  const next = offlineTurn('升级到 V2.6.5，试算对比', old.plan, db, {
    kind: 'sample',
    size: 100,
    active: true,
  })
  assert.ok('plan' in next && next.simulation)
  assert.deepEqual(next.plan.revenue?.uplift?.v250, v265Defaults)
  assert.equal(next.simulation.compare, 'previous')
  assert.equal(db.all('draft').length, 0)
})
