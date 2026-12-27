import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, verifyPlan } from '../lib/agent/rules'
import { v280Defaults, v295Defaults } from '../lib/domain'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'
const clocks = '短信从实际发送起算 6 小时，邮件从实际送达起算 48 小时，开启多触点回看 3 天'

test('V2.9.5 release and rollback preserve Hermes routes, clocks and opt-outs', () => {
  const prior = localPlan(request + '，开启 V2.8.0，关闭长期价值，探索比例 2%，' + clocks)
  assert.ok('plan' in prior)
  for (const command of ['从 V2.8.0 升级到 V2.9.5', '启用净收益保护与共享预算（V2.9.5）']) {
    const next = localPlan(command, prior.plan)
    assert.ok('plan' in next)
    assert.deepEqual(next.config.revenue, {
      ...prior.config.revenue,
      uplift: { ...prior.config.revenue!.uplift, v250: { ...v295Defaults, longTerm: false } },
    })
    assert.deepEqual(next.config.actions, prior.config.actions)
    for (const key of [
      'input',
      'output',
      'channels',
      'multiTouch',
      'features',
      'hours',
      'rules',
    ] as const)
      assert.deepEqual(next.plan[key], prior.plan[key])
    assert.equal(verifyPlan(next.plan, command, prior.plan), undefined)
    assert.ok(verifyPlan(prior.plan, command, prior.plan))
    for (const edit of ['关闭 V2.9.5', '从 V2.9.5 回退到 V2.8.0']) {
      const back = localPlan(edit, next.plan)
      assert.ok('plan' in back)
      assert.deepEqual(back.plan.revenue, prior.plan.revenue)
      assert.deepEqual(back.config.actions, prior.config.actions)
      assert.equal(verifyPlan(back.plan, edit, next.plan), undefined)
    }
    assert.ok('question' in localPlan('关闭 V2.8.0', next.plan))
  }
})

test('V2.9.5 keeps manual caps, opt-outs and donor settings, including zero budgets', () => {
  const common = { exploreBps: 225, minSamples: 85 }
  const manual = { donorId: 'manual', hierarchy: false }
  const prior = { ...common, v250: { ...v280Defaults, ...manual } }
  const next = { ...common, v250: { ...v295Defaults, ...manual } }
  assert.deepEqual(requestedUplift('开启净收益保护与共享预算', prior), next)
  assert.deepEqual(requestedUplift('启用 V2.9.5「净收益保护与共享预算」', prior), next)
  const edited = {
    ...next,
    v250: { ...next.v250, shortLossBps: 0, thirtyLossBps: 275, sharedDailyCents: 0 },
  }
  for (const command of ['开启 V2.9.5', '开启同价归因与智能迁移', '开启小时减发与小流量恢复'])
    assert.deepEqual(requestedUplift(command, edited), edited)
  assert.deepEqual(requestedUplift('探索比例改为 3%', edited), { ...edited, exploreBps: 300 })
  assert.deepEqual(requestedUplift('关闭 V2.9.5', edited), prior)
  assert.deepEqual(requestedUplift('切回 V2.8.0', edited), prior)
  for (const text of ['能否升级到 V2.9.5', '启用 V2.9.5，关闭快速恢复', '共享预算调整为 5 元'])
    assert.equal(typeof requestedUplift(text, edited), 'string')
})

test('V2.9.5 rejects silent changes to editor-only loss limits and shared budgets', () => {
  const prior = localPlan(request + '，开启 V2.9.5')
  assert.ok('plan' in prior)
  const settings = prior.plan.revenue!.uplift!.v250!
  settings.sharedDailyCents = 200
  for (const field of ['shortLossBps', 'thirtyLossBps', 'sharedDailyCents'] as const) {
    const altered = structuredClone(prior.plan)
    altered.revenue!.uplift!.v250![field] = 0
    assert.ok(verifyPlan(altered, '开启 V2.9.5', prior.plan))
  }
})
