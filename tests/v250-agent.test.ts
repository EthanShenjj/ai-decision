import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpliftDecision, UpliftEditor, upliftLabel } from '../app/uplift'
import { V250Diagnostics } from '../app/v250'
import { localPlan } from '../lib/agent/local'
import { verifyPlan } from '../lib/agent/rules'
import { v250Defaults } from '../lib/domain'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'

test('V2.5.0 is explicit and preserves the KPI, costs, and existing experiments on edits', () => {
  const old = localPlan(request + '，开启分群内个体增量，使用累计付费金额，探索比例 6%')
  assert.ok('plan' in old)
  assert.equal(old.config.revenue?.uplift?.v250, undefined)
  const text = '开启 V2.5.0'
  const active = localPlan(text, old.plan)
  assert.ok('plan' in active)
  assert.deepEqual(active.config.revenue?.uplift, {
    exploreBps: 600,
    minSamples: 100,
    v250: v250Defaults,
  })
  assert.deepEqual(active.plan.features, ['segment', 'total_pay'])
  assert.deepEqual(active.plan.revenue?.payGuard, old.plan.revenue?.payGuard)
  assert.deepEqual(active.plan.revenue?.costs, old.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, text, old.plan), undefined)
  assert.ok(verifyPlan(active.plan, '只改窗口', old.plan))
  assert.ok(verifyPlan(old.plan, text, old.plan))
  const edit = '关闭 90 天长期价值，关闭动态探索，探索比例改为 5%'
  const changed = localPlan(edit, active.plan)
  assert.ok('plan' in changed)
  assert.equal(changed.plan.hours, 72)
  assert.deepEqual(changed.plan.revenue?.uplift, {
    exploreBps: 500,
    minSamples: 100,
    v250: { ...v250Defaults, longTerm: false, exploration: false },
  })
  assert.equal(verifyPlan(changed.plan, edit, active.plan), undefined)
  const smuggled = structuredClone(changed.plan)
  smuggled.revenue!.uplift!.v250!.donorId = 'someOtherStrategy'
  assert.ok(verifyPlan(smuggled, edit, active.plan))
  for (const unsupported of [
    '是否开启 V2.5.0？',
    '关闭付费率约束',
    '探索比例改为 0%',
    '开启快速恢复与止损复核',
  ])
    assert.ok('question' in localPlan(unsupported, active.plan))
  const basic = localPlan('关闭 V2.5.0', active.plan)
  assert.ok('plan' in basic)
  assert.deepEqual(basic.plan.revenue?.uplift, { exploreBps: 600, minSamples: 100 })
  assert.deepEqual(basic.plan.features, ['segment'])
})

test('V2.5.0 settings, decision receipt and analytics disclose long-term fallback and evidence', () => {
  const active = localPlan(request + '，开启 V2.5.0')
  assert.ok('plan' in active && active.config.revenue?.uplift?.v250 && active.preview.uplift)
  const { config, preview } = active
  assert.match(upliftLabel(config.revenue!.uplift!), /V2\.5\.0/)
  const editor = renderToStaticMarkup(
    createElement(UpliftEditor, {
      p: config,
      set: () => {},
      sources: [{ id: 'source', name: '来源画布' }],
    }),
  )
  assert.match(editor, /来源画布/)
  assert.match(editor, /成熟数据不足/)
  assert.doesNotMatch(editor, /快速恢复与止损复核/)
  preview.uplift!.v250 = {
    reason: 'pay_guard',
    best: 'email',
    recovered: ['email'],
    drift: [],
    transferred: true,
    longTerm: true,
    exploreLossCents: 2,
  }
  const score = preview.scores.find((s) => s.id !== 'no_action')
  assert.ok(score?.uplift)
  score.uplift.v250 = {
    shortCents: 9,
    futureCents: -2,
    combinedCents: 7,
    donorWeight: 0.05,
    priorWeight: 0.12,
    contributions: [{ feature: 'total_pay', cents: 1 }],
  }
  const receipt = renderToStaticMarkup(createElement(UpliftDecision, { p: config, result: preview }))
  assert.match(receipt, /付费率约束调整/)
  assert.match(receipt, /历史迁移权重 5.00%/)
  assert.match(receipt, /窗口后至第 90 天 -2 分/)
  assert.match(receipt, /total_pay/)
  const diagnostics = renderToStaticMarkup(createElement(V250Diagnostics, { rows: [{ eval: preview }] }))
  assert.match(diagnostics, /决策解释覆盖 1 \/ 1 条/)
  assert.match(diagnostics, /1 条计入长期价值/)
})
