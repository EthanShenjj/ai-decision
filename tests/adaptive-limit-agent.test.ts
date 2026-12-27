import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPlan } from '../lib/agent/local'
import { requestedGuard, verifyPlan } from '../lib/agent/rules'
import { offlineTurn } from '../lib/agent/simulation-intent'
import { Store } from '../lib/store'

const prompt = '优化净收益，基准付费率16%，付费率最多下降1个百分点，短信每条5分，邮件渠道费2分'
const guard = { referenceBps: 1600, maxDropBps: 100, autoCorrect: true }
const adaptive = (maxCorrectionLossBps: number) => ({
  ...guard,
  adaptiveCorrectionLimit: true,
  maxCorrectionLossBps,
})

test('adaptive ceiling opts in, defaults to 20% and respects even a zero prior ceiling', () => {
  const text = prompt + '，根据付费率偏离程度和渠道表现自动调整纠偏净收益损失上限'
  const a = localPlan(text)
  assert.ok('plan' in a)
  assert.deepEqual(a.config.revenue?.payGuard, adaptive(2000))
  assert.equal(verifyPlan(a.plan, text), undefined)
  assert.ok(verifyPlan(a.plan, prompt + '，纠偏净收益损失上限20%'))
  for (const maxCorrectionLossBps of [0, 750, 2500]) {
    const fixed = { ...guard, maxCorrectionLossBps }
    assert.deepEqual(requestedGuard('启用动态纠偏上限', fixed), adaptive(maxCorrectionLossBps))
    for (const text of ['改回固定上限', '关闭动态调整纠偏上限', '停用动态纠偏净收益损失上限']) {
      assert.deepEqual(requestedGuard(text, adaptive(maxCorrectionLossBps)), fixed)
    }
  }
})

test('limit edits preserve prices and rate constraints, including model-generated plans', () => {
  const prior = localPlan(prompt + '，纠偏净收益损失上限12.5%')
  assert.ok('plan' in prior)
  const text = '开启动态纠偏净收益损失上限，封顶 17.25％'
  const on = localPlan(text, prior.plan)
  assert.ok('plan' in on)
  assert.deepEqual(on.config.revenue?.payGuard, adaptive(1725))
  assert.deepEqual(on.config.revenue?.costs, prior.config.revenue?.costs)
  assert.equal(verifyPlan(on.plan, text, prior.plan), undefined)
  assert.ok(verifyPlan(prior.plan, '开启动态纠偏上限', prior.plan))
  const missingPrice = structuredClone(on.plan)
  missingPrice.revenue!.costs!.pop()
  assert.ok(verifyPlan(missingPrice, text, prior.plan))
  assert.deepEqual(requestedGuard('基准付费率改为17%', adaptive(1725)), {
    ...adaptive(1725),
    referenceBps: 1700,
  })
  const fixed = localPlan('纠偏净收益损失上限改回固定 8%', on.plan)
  assert.ok('plan' in fixed)
  assert.deepEqual(fixed.config.revenue?.payGuard, { ...guard, maxCorrectionLossBps: 800 })
  assert.deepEqual(fixed.config.revenue?.costs, prior.config.revenue?.costs)
  assert.deepEqual(requestedGuard('取消纠偏净收益损失上限', adaptive(1725)), guard)
  assert.deepEqual(requestedGuard('关闭自动纠偏', adaptive(1725)), { ...guard, autoCorrect: false })
})

test('invalid or conflicting requests cannot silently fall back to a default ceiling', () => {
  for (const amount of ['-1%', '100.01%', '5.678%', '10元', '3个百分点', '5'])
    assert.equal(typeof requestedGuard('动态纠偏上限' + amount, guard), 'string')
  assert.equal(typeof requestedGuard('关闭自动纠偏，开启动态纠偏上限', guard), 'string')
  assert.deepEqual(requestedGuard('改用动态基准，纠偏损失上限10%', guard), {
    maxDropBps: 100,
    autoCorrect: true,
    maxCorrectionLossBps: 1000,
  })
})

test('an adaptive edit in the same turn as a simulation applies before preview', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const prior = localPlan(prompt + '，纠偏净收益损失上限12%')
  assert.ok('plan' in prior)
  const context = { kind: 'sample', active: true, size: 100 } as const
  const on = offlineTurn('开启动态纠偏上限并试算', prior.plan, db, context)
  assert.ok('plan' in on && on.simulation)
  assert.deepEqual(on.config.revenue?.payGuard, adaptive(1200))
  assert.equal(db.all('draft').length, 0)
})
