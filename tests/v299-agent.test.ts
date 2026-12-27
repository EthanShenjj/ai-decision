import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPlan } from '../lib/agent/local'
import { requestedUplift, upliftConflict, verifyPlan } from '../lib/agent/rules'
import {
  v280Defaults,
  v295Defaults,
  v296Defaults,
  v297Defaults,
  v298Defaults,
  v299Defaults,
} from '../lib/domain'

const request = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分，付费率下限 12%'
const clocks = '短信从实际发送起算 6 小时，邮件从实际送达起算 48 小时，开启多触点回看 3 天'
const versions = [
  ['V2.9.6', '小流量恢复增强', v296Defaults, v295Defaults],
  ['V2.9.7', '长期价值动态平衡', v297Defaults, v296Defaults],
  ['V2.9.8', '同金额订单归因', v298Defaults, v297Defaults],
  ['V2.9.9', '首日付费率保护', v299Defaults, v298Defaults],
] as const
const exploration = { exploreBps: 200, minSamples: 100 }

test('V2.9.6–9 direct selection, named release and rollback preserve Hermes and payment settings', () => {
  const base = localPlan(request + '，开启 V2.8.0，关闭长期价值，探索比例 2%，' + clocks)
  assert.ok('plan' in base)
  for (const [version, title, next, prior] of versions) {
    for (const command of [
      '从 V2.8.0 升级到 ' + version,
      '开启' + title + '（' + version + '）',
      '启用 ' + version + '「' + title + '」',
    ]) {
      const selected = localPlan(command, base.plan)
      assert.ok('plan' in selected, command)
      assert.deepEqual(selected.config.revenue, {
        ...base.config.revenue,
        uplift: { ...base.config.revenue!.uplift, v250: { ...next, longTerm: false } },
      })
      assert.deepEqual(selected.config.actions, base.config.actions)
      for (const key of [
        'input',
        'output',
        'channels',
        'multiTouch',
        'features',
        'hours',
        'rules',
      ] as const)
        assert.deepEqual(selected.plan[key], base.plan[key])
      assert.equal(verifyPlan(selected.plan, command, base.plan), undefined)
      assert.ok(verifyPlan(base.plan, command, base.plan))
      const down = localPlan('关闭 ' + version, selected.plan)
      assert.ok('plan' in down)
      assert.deepEqual(down.plan.revenue!.uplift!.v250, { ...prior, longTerm: false })
      assert.equal(verifyPlan(down.plan, '关闭 ' + version, selected.plan), undefined)
      const original = localPlan('切回 V2.8.0', selected.plan)
      assert.ok('plan' in original)
      assert.deepEqual(original.plan.revenue, base.plan.revenue)
    }
  }
})

test('automatic horizon caps only apply when not supplied and channel budgets survive an upgrade', () => {
  for (const [version, , settings] of versions) {
    assert.deepEqual(requestedUplift('开启' + version, exploration), { ...exploration, v250: settings })
    for (const cap of [0, 1000, 1470]) {
      const manual = {
        donorId: 'prior',
        hierarchy: false,
        shortLossBps: cap,
        thirtyLossBps: 0,
        sharedDailyCents: 0,
      }
      const base = { ...exploration, v250: { ...v295Defaults, ...manual } }
      const selected = { ...exploration, v250: { ...settings, ...manual } }
      assert.deepEqual(requestedUplift('从 V2.9.5 升级到 ' + version, base), selected)
      assert.deepEqual(requestedUplift('从 ' + version + ' 降级到 V2.9.5', selected), base)
      assert.deepEqual(requestedUplift('开启净收益保护与共享预算', selected), selected)
      assert.deepEqual(requestedUplift('探索比例改为 3%', selected), { ...selected, exploreBps: 300 })
    }
  }
  const latest = { ...exploration, v250: v299Defaults }
  assert.deepEqual(requestedUplift('切回 V2.9.5', latest), { ...exploration, v250: v295Defaults })
  assert.deepEqual(requestedUplift('切回 V2.9.6', latest), { ...exploration, v250: v296Defaults })
  assert.deepEqual(requestedUplift('切回 V2.8.0', latest), { ...exploration, v250: v280Defaults })
  for (const [, title] of versions) assert.deepEqual(requestedUplift('开启' + title, latest), latest)
  for (const text of [
    '能否升级到 V2.9.9',
    '关闭 V2.9.8',
    '关闭 V2.9.5',
    '关闭长期价值动态平衡',
    '开启 V2.9.9，关闭快速恢复',
    '共享日预算调整为 5 元',
    '短期净收益损失上限改为 5%',
    '调整为自动档',
  ])
    assert.equal(typeof requestedUplift(text, latest), 'string', text)
})

test('V2.9.9 validation rejects missing prerequisites, injected caps, and unrequested version changes', () => {
  const created = localPlan(request + '，开启首日付费率保护')
  assert.ok('plan' in created)
  assert.deepEqual(created.plan.revenue!.uplift!.v250, v299Defaults)
  for (const key of ['balanced', 'sparseEvidence', 'horizonBalance', 'preciseCredit'] as const) {
    const plan = structuredClone(created.plan)
    delete plan.revenue!.uplift!.v250![key]
    assert.ok(upliftConflict(plan))
    assert.ok(verifyPlan(plan, '开启 V2.9.9', created.plan))
  }
  for (const key of ['shortLossBps', 'thirtyLossBps', 'sharedDailyCents'] as const) {
    const plan = structuredClone(created.plan)
    plan.revenue!.uplift!.v250![key] = 1000
    assert.ok(verifyPlan(plan, '开启 V2.9.9', created.plan))
  }
  const older = localPlan('关闭 V2.9.9', created.plan)
  assert.ok('plan' in older)
  assert.ok(verifyPlan(created.plan, '保留原策略', older.plan))
})
