import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpliftDecision, UpliftEditor, upliftLabel } from '../app/uplift'
import { V250Diagnostics } from '../app/v250'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, verifyPlan } from '../lib/agent/rules'
import { v250Defaults, v251Defaults } from '../lib/domain'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'

test('V2.5.1 only changes recovery on explicit request and the agent can roll back', () => {
  const old = localPlan(request + '，开启 V2.5.0，关闭长期价值，探索比例 2%')
  assert.ok('plan' in old)
  const uplift = old.plan.revenue!.uplift!
  assert.deepEqual(uplift.v250, { ...v250Defaults, longTerm: false })
  const edit = '开启 V2.5.1'
  const active = localPlan(edit, old.plan)
  assert.ok('plan' in active)
  assert.deepEqual(active.plan.revenue, {
    ...old.plan.revenue,
    uplift: { ...uplift, v250: { ...v251Defaults, longTerm: false } },
  })
  assert.deepEqual(active.plan.channels, old.plan.channels)
  assert.deepEqual(active.plan.features, old.plan.features)
  assert.equal(verifyPlan(active.plan, edit, old.plan), undefined)
  assert.ok(verifyPlan(active.plan, '调整观察窗口', old.plan))
  assert.ok(verifyPlan(old.plan, edit, old.plan))
  for (const off of ['关闭快速恢复', '关闭 V2.5.1', '回到 V2.5.0']) {
    const restored = localPlan(off, active.plan)
    assert.ok('plan' in restored)
    assert.deepEqual(restored.plan.revenue, old.plan.revenue)
    assert.equal(verifyPlan(restored.plan, off, active.plan), undefined)
  }
  for (const conflict of [
    '是否开启 V2.5.1？',
    '能否升级到 V2.5.1',
    '开启 V2.5.1，关闭持续学习与恢复',
    '开启快速恢复与止损复核',
  ]) {
    assert.ok('question' in localPlan(conflict, old.plan))
  }
})

test('V2.5.1 supports a local-only review and keeps the donor and exploration ceiling', () => {
  const v250 = { ...v250Defaults, hierarchy: false, donorId: 'other', stability: false }
  const base = { v250, exploreBps: 125, minSamples: 86 }
  const enabled = { ...base, v250: { ...v250, stability: true, fastRecovery: true } }
  for (const text of ['开启快速恢复', '开启快速恢复（V2.5.1）', '开启 V2.5.1 快速恢复']) {
    assert.deepEqual(requestedUplift(text, base), enabled)
  }
  assert.deepEqual(requestedUplift('关闭持续学习与恢复', enabled), base)
  assert.deepEqual(requestedUplift('调整观察窗口', enabled), enabled)
})

test('V2.5.1 displays local review and shared evidence without counting them as successful ramp-ups', () => {
  const active = localPlan(request + '，开启 V2.5.1')
  assert.ok('plan' in active && active.preview.uplift)
  const { config, preview } = active
  assert.deepEqual(config.revenue!.uplift!.v250, v251Defaults)
  assert.match(upliftLabel(config.revenue!.uplift!), /V2\.5\.1/)
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: config, set: () => {} }))
  assert.match(editor, /快速恢复（V2\.5\.1）/)
  assert.match(editor, /保持已设探索上限/)
  preview.uplift!.v250 = {
    reason: 'value',
    best: 'email',
    recovered: ['email'],
    drift: ['sms'],
    transferred: false,
    longTerm: false,
    exploreLossCents: 0,
    fastRecovery: { reviewing: ['sms'], pooled: ['email'] },
  }
  const receipt = renderToStaticMarkup(createElement(UpliftDecision, { p: config, result: preview }))
  assert.match(receipt, /V2\.5\.1/)
  assert.match(receipt, /失效后复核中/)
  assert.match(receipt, /本分群与兼容分群/)
  const diagnostics = renderToStaticMarkup(createElement(V250Diagnostics, { rows: [{ eval: preview }] }))
  assert.match(diagnostics, /1 条决策涉及失效渠道复核/)
  assert.match(diagnostics, /1 条参考兼容分群证据/)
})
