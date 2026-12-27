import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPlan } from '../lib/agent/local'
import { verifyPlan } from '../lib/agent/rules'
import { offlineTurn } from '../lib/agent/simulation-intent'
import { Store } from '../lib/store'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpliftDecision, UpliftEditor, upliftLabel } from '../app/uplift'

const prompt = '按用户分段优化 72 小时增量净收益，短信每条 5 分，邮件渠道费 2 分'

const autoName = '自动分群选择与低成本探索'
const recoverName = '个体化机会复核'
const continualName = '个体化持续学习'
const rapidName = '快速衰减识别与恢复'
const memoryName = '策略记忆与自动择优'
const actionGuardName = '动作衰减监测与止损'
const resilienceName = '持续止损与渐进恢复'
const swiftName = '快速恢复与止损复核'

test('swift recovery is opt-in and preserves resilience settings when switched off', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.ok('question' in localPlan('开启' + swiftName, base.plan))
  assert.ok('question' in localPlan('是否开启' + swiftName + '？', base.plan))
  const request = '开启「快速恢复与止损复核」，使用未登录天数，探索比例 6%，每组最小有效样本量 110'
  const active = localPlan(request, base.plan)
  const prior = localPlan(request.replace(swiftName, resilienceName), base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  assert.ok('plan' in prior && prior.config.revenue?.uplift?.resilience)
  assert.equal(prior.config.revenue.uplift.swift, undefined)
  assert.deepEqual(active.config.revenue.uplift, { ...prior.config.revenue.uplift, swift: true })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, request, base.plan), undefined)
  assert.ok(verifyPlan(prior.plan, request, base.plan))
  assert.ok(verifyPlan(active.plan, request.replace(swiftName, resilienceName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(swiftName))
  assert.ok(!upliftLabel(prior.config.revenue.uplift).includes(swiftName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /快速恢复与止损复核/)
  assert.match(editor, /二次确认/)
  assert.match(editor, /强恢复信号/)
  assert.match(editor, /替换历史策略/)
  const changed = localPlan('窗口改为 48 小时', active.plan)
  assert.ok('plan' in changed)
  assert.deepEqual(changed.plan.revenue, active.plan.revenue)
  for (const pct of [0, 100]) {
    const update = localPlan('探索比例改为 ' + pct + '%', active.plan)
    assert.ok('plan' in update && update.config.revenue?.uplift?.swift)
    assert.equal(update.config.revenue.uplift.exploreBps, pct * 100)
    assert.match(
      renderToStaticMarkup(createElement(UpliftEditor, { p: update.config, set: () => {} })),
      pct ? /全量均匀探索期间不执行常规止损和恢复放量/ : /探索已关闭/,
    )
  }
  const off = localPlan('关闭' + swiftName, active.plan)
  assert.ok('plan' in off)
  assert.deepEqual(off.plan.revenue, prior.plan.revenue)
  assert.ok(verifyPlan(off.plan, '窗口改为 48 小时', active.plan))
  const again = localPlan('启用快速恢复和止损复核', off.plan)
  assert.ok('plan' in again)
  assert.deepEqual(again.plan.revenue, active.plan.revenue)
  for (const name of [
    resilienceName,
    actionGuardName,
    memoryName,
    rapidName,
    continualName,
    recoverName,
    autoName,
    '自适应探索与触达保护',
    '分群内个体增量',
  ]) {
    const text = '关闭' + name
    const disabled = localPlan(text, active.plan)
    assert.ok('plan' in disabled)
    assert.equal(disabled.plan.revenue?.uplift?.swift, undefined)
    assert.equal(disabled.plan.revenue?.uplift?.resilience, undefined)
    assert.equal(verifyPlan(disabled.plan, text, active.plan), undefined)
    assert.ok('question' in localPlan('开启' + swiftName + '，' + text, active.plan))
  }
})

test('swift receipts distinguish pending alerts, confirmed stops, fast recovery and promotion vetoes', () => {
  const active = localPlan(prompt + '，开启' + swiftName + '，使用未登录天数')
  assert.ok('plan' in active && active.preview.uplift?.segmentGate)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.actualExploreRate = 0.04
  u.guard = {
    original: 'email',
    recommended: 'no_action',
    reason: 'decay',
    expensive: false,
    pendingLossCents: 25.5,
    lossLimitCents: 125,
    forecastCents: 128,
    edgeCents: null,
    targetRate: 0,
    targeted: false,
  }
  u.segmentGate!.monitor = {
    status: 'watch',
    n: 0,
    meanCents: null,
    upperCents: null,
    weight: 1,
    exploration: 0.04,
    responseN: 0,
    responseRatio: null,
    actions: {
      email: {
        n: 120,
        residualCents: -240,
        penaltyCents: 125,
        status: 'decay',
        confirmation: 'pending',
        lossLimitCents: 125,
      },
    },
    memory: {
      saved: 'Q1',
      version: 'Q2',
      selected: 'history',
      review: 'none',
      compared: 160,
      meanCents: 9.5,
      lowerCents: 0,
      rawMeanCents: -2,
      balancedMeanCents: 9.5,
      recentReversal: false,
    },
  }
  const pending = render()
  assert.match(pending, /止损信号待二次确认/)
  assert.match(pending, /本次常规改选的预计机会损失为 25.5 分，上限为 125 分/)
  assert.match(pending, /预计机会损失上限为 125 分。实际损失可能更高/)
  assert.doesNotMatch(pending, /原推荐仍受保护|触发止损|暂停常规分配/)
  assert.match(pending, /归一化后为 \+9.5 分。归一化前为 -2 分/)
  assert.match(pending, /归一化前的结果未支持当前模型领先/)
  const h = u.segmentGate!.monitor.actions!.email
  const memory = u.segmentGate!.monitor.memory!
  memory.rawMeanCents = 7
  memory.recentReversal = true
  delete u.guard.pendingLossCents
  delete u.guard.lossLimitCents
  delete h.lossLimitCents
  h.confirmation = 'split'
  h.phase = 'held'
  const held = render()
  assert.match(held, /分批样本已通过止损二次确认/)
  assert.match(held, /原推荐仍受保护/)
  assert.match(held, /近期验证显示当前模型落后，暂不替换历史策略/)
  assert.doesNotMatch(held, /预计机会损失上限|止损信号待二次确认/)
  h.confirmation = 'later'
  h.recoveryScore = 0
  assert.match(render(), /后续观察期的反馈已通过止损二次确认。标准化恢复信号评分 0/)
  delete h.confirmation
  h.phase = 'released'
  h.fastRelease = true
  h.recoveryScore = 2.5
  h.status = 'watch'
  h.penaltyCents = 0
  u.guard.reason = 'none'
  assert.match(render(), /恢复信号评分 2.5。复查发现强恢复信号，已提前解除保护/)
  u.actualExploreRate = 1
  assert.doesNotMatch(render(), /已提前解除保护|恢复信号评分/)
})

test('persistent protection requires explicit opt-in, numeric features and the complete action guard chain', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.equal(base.plan.revenue?.uplift?.resilience, undefined)
  assert.ok('question' in localPlan('开启' + resilienceName, base.plan))
  assert.ok('question' in localPlan('是否开启' + resilienceName + '？', base.plan))
  const request =
    '开启「持续止损与渐进恢复」，使用未登录天数和累计付费金额，探索比例 6%，每组最小有效样本量 110'
  const active = localPlan(request, base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  const expected = {
    exploreBps: 600,
    minSamples: 110,
    adaptive: true,
    individual: true,
    autoSegment: true,
    recover: true,
    continual: true,
    rapid: true,
    memory: true,
    actionGuard: true,
  }
  assert.deepEqual(active.config.revenue.uplift, { ...expected, resilience: true })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days', 'total_pay'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, request, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, request.replace(resilienceName, actionGuardName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(resilienceName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /持续止损与渐进恢复/)
  assert.match(editor, /减少平稳期误判/)
  assert.match(editor, /动态分配探索预算/)
  const changed = localPlan('窗口改为 48 小时', active.plan)
  assert.ok('plan' in changed)
  assert.deepEqual(changed.plan.revenue, active.plan.revenue)
  for (const pct of [0, 100]) {
    const update = localPlan('探索比例改为 ' + pct + '%', active.plan)
    assert.ok('plan' in update && update.config.revenue?.uplift?.resilience)
    assert.equal(update.config.revenue.uplift.exploreBps, pct * 100)
    assert.doesNotMatch(
      renderToStaticMarkup(createElement(UpliftEditor, { p: update.config, set: () => {} })),
      /动态分配探索预算/,
    )
  }
  const off = localPlan('关闭' + resilienceName, active.plan)
  assert.ok('plan' in off)
  assert.deepEqual(off.plan.revenue?.uplift, expected)
  assert.ok(verifyPlan(off.plan, '窗口改为 48 小时', active.plan))
  const again = localPlan('启用止损状态持续记忆与渐进恢复', off.plan)
  assert.ok('plan' in again)
  assert.deepEqual(again.plan.revenue, active.plan.revenue)
  for (const name of [
    actionGuardName,
    memoryName,
    rapidName,
    continualName,
    recoverName,
    autoName,
    '自适应探索与触达保护',
    '分群内个体增量',
  ]) {
    const text = '关闭' + name
    const disabled = localPlan(text, active.plan)
    assert.ok('plan' in disabled)
    assert.equal(disabled.plan.revenue?.uplift?.resilience, undefined)
    assert.equal(disabled.plan.revenue?.uplift?.actionGuard, undefined)
    assert.equal(verifyPlan(disabled.plan, text, active.plan), undefined)
    assert.ok('question' in localPlan('开启' + resilienceName + '，' + text, active.plan))
  }
})

test('action receipts distinguish a retained stop, staged review, prediction calibration and model ESS', () => {
  const active = localPlan(prompt + '，开启' + resilienceName + '，使用未登录天数')
  assert.ok('plan' in active && active.preview.uplift?.segmentGate)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.guard = {
    original: 'email',
    recommended: 'no_action',
    reason: 'stop',
    expensive: false,
    forecastCents: 128,
    edgeCents: null,
    targetRate: 0,
    targeted: false,
    reviewAction: 'email',
    reviewRate: 0.02,
    reviewed: false,
  }
  u.segmentGate!.monitor = {
    status: 'watch',
    n: 0,
    meanCents: null,
    upperCents: null,
    weight: 1,
    exploration: 0.04,
    responseN: 360,
    responseRatio: 0.8,
    actions: {
      email: {
        n: 0,
        residualCents: 0,
        penaltyCents: 0,
        status: 'stop',
        phase: 'held',
        reviewN: 0,
        calibrationCents: -9.5,
      },
    },
    memory: {
      saved: 'Q1',
      version: 'Q2',
      selected: 'history',
      review: 'none',
      compared: 58,
      meanCents: null,
      lowerCents: null,
      currentESS: 3.25,
      historyESS: 53,
    },
  }
  u.actualExploreRate = 0.04
  const stop = render()
  assert.match(stop, /原推荐仍受保护/)
  assert.match(stop, /近期暂无监测样本/)
  assert.match(stop, /预测校准量 -9.5 分/)
  assert.match(stop, /保留保护，等待复查证据。复查样本 0 条/)
  assert.match(stop, /当前模型有效样本量 3.25，历史策略有效样本量 53/)
  assert.match(stop, /恢复复查合计占本次分配的 2.00%/)
  assert.doesNotMatch(stop, /近期净收益触发止损|本次抽中恢复复查|实际净收益与预测的人均差额/)
  const h = u.segmentGate!.monitor.actions!.email
  h.phase = 'trial'
  h.reviewN = 25
  u.guard.reviewed = true
  u.exploring = true
  u.action = active.preview.action = 'email'
  assert.match(render(), /小流量试恢复。复查样本 25 条/)
  assert.match(render(), /本次抽中恢复复查/)
  h.phase = 'ramp'
  assert.match(render(), /逐步增加分配/)
  h.phase = 'released'
  h.status = 'watch'
  u.guard.reason = 'none'
  delete u.guard.reviewAction
  u.guard.reviewRate = 0
  u.guard.reviewed = false
  const restored = render()
  assert.match(restored, /解除保护/)
  assert.doesNotMatch(restored, /原推荐仍受保护|恢复复查合计占本次分配/)
})

test('action-level protection requires opt-in, retains costs, and follows the complete memory dependency chain', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.equal(base.plan.revenue?.uplift?.actionGuard, undefined)
  assert.ok('question' in localPlan('开启' + actionGuardName, base.plan))
  assert.ok('question' in localPlan('是否开启' + actionGuardName + '？', base.plan))
  const enable = '开启「动作衰减监测与止损」，使用未登录天数，探索比例 6%，每组最小有效样本量 110'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  const requirements = {
    exploreBps: 600,
    minSamples: 110,
    adaptive: true,
    individual: true,
    autoSegment: true,
    recover: true,
    continual: true,
    rapid: true,
    memory: true,
  }
  assert.deepEqual(active.config.revenue.uplift, { ...requirements, actionGuard: true })
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, enable.replace(actionGuardName, memoryName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(actionGuardName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /动作衰减监测与止损/)
  assert.match(editor, /高成本动作/)
  assert.match(editor, /在原探索比例上限内定向探索/)
  for (const pct of [0, 100]) {
    const change = localPlan('探索比例改为 ' + pct + '%', active.plan)
    assert.ok('plan' in change && change.config.revenue?.uplift?.actionGuard)
    assert.equal(change.config.revenue.uplift.exploreBps, pct * 100)
    assert.doesNotMatch(
      renderToStaticMarkup(createElement(UpliftEditor, { p: change.config, set: () => {} })),
      /在原探索比例上限内定向探索/,
    )
  }
  const off = localPlan('关闭' + actionGuardName, active.plan)
  assert.ok('plan' in off)
  assert.deepEqual(off.plan.revenue?.uplift, requirements)
  assert.ok(verifyPlan(off.plan, '窗口改为 48 小时', active.plan))
  const again = localPlan('开启分群级动作效果衰减监测和净收益止损', off.plan)
  assert.ok('plan' in again)
  assert.deepEqual(again.plan.revenue, active.plan.revenue)
  for (const name of [
    memoryName,
    rapidName,
    continualName,
    recoverName,
    autoName,
    '自适应探索与触达保护',
    '分群内个体增量',
  ]) {
    const text = '关闭' + name
    const disabled = localPlan(text, active.plan)
    assert.ok('plan' in disabled)
    assert.equal(disabled.plan.revenue?.uplift?.actionGuard, undefined)
    assert.equal(disabled.plan.revenue?.uplift?.memory, undefined)
    assert.equal(verifyPlan(disabled.plan, text, active.plan), undefined)
    assert.ok('question' in localPlan('开启' + actionGuardName + '，' + text, active.plan))
  }
})

test('decision distinguishes action switching, randomized disagreement probes and stopped actions', () => {
  const active = localPlan(prompt + '，开启' + actionGuardName + '，使用未登录天数')
  assert.ok('plan' in active && active.preview.uplift?.segmentGate)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.guard = {
    original: 'email',
    recommended: 'no_action',
    reason: 'stop',
    expensive: false,
    forecastCents: 128,
    edgeCents: null,
    targetRate: 0,
    targeted: false,
  }
  u.segmentGate!.monitor = {
    status: 'watch',
    n: 0,
    meanCents: null,
    upperCents: null,
    weight: 1,
    exploration: 0.04,
    responseN: 360,
    responseRatio: 0.8,
    actions: {
      email: { n: 210, residualCents: -12.5, penaltyCents: 6.25, status: 'stop' },
      sms: { n: 90, residualCents: 1.5, penaltyCents: 0, status: 'watch' },
    },
  }
  u.probability = 0.98
  u.actualExploreRate = 0.04
  u.exploring = false
  const stop = render()
  assert.match(stop, /原推荐「邮件」，保护后常规推荐「不触达」。近期净收益触发止损/)
  assert.match(stop, /动作监测 · 触发止损。近期 210 条，实际净收益与预测的人均差额 -12.5 分/)
  assert.match(stop, /风险扣减 6.25 分/)
  assert.match(stop, /暂停常规分配和定向验证。保留少量常规探索以复查/)
  assert.match(stop, /事前净收益预测为 \+128 分/)
  assert.doesNotMatch(stop, /近期 90 条|新旧模型分歧的定向探索|实际选中高成本动作/)
  u.guard.reason = 'margin'
  assert.match(render(), /高成本动作的预计净收益优势不足/)
  u.guard.reason = 'decay'
  u.segmentGate!.monitor.actions!.email.status = 'decay'
  u.guard.targetRate = 0.025
  u.guard.targeted = true
  u.guard.expensive = true
  u.guard.edgeCents = -5
  u.exploring = true
  u.action = active.preview.action = 'email'
  u.probability = 0.03
  const probe = render()
  assert.match(probe, /近期的动作效果出现衰减/)
  assert.match(probe, /定向探索占本次分配的 2.50%/)
  assert.match(probe, /本次进入新旧模型分歧的定向探索/)
  assert.match(probe, /实际选中高成本动作/)
  assert.match(probe, /所选动作的预计增量优势为 -5 分/)
  assert.match(probe, /所选路径的分配概率为 3.00%/)
  assert.match(probe, /实际随机分配至「邮件」/)
  assert.doesNotMatch(probe, /本次采用保护后的常规推荐|暂停常规分配和定向验证/)
  u.actualExploreRate = 1
  delete u.guard
  assert.match(render(), /全量均匀探索，不执行常规止损和定向探索/)
  assert.doesNotMatch(render(), /风险扣减|暂停常规分配和定向验证/)
  delete u.segmentGate!.monitor.actions
  assert.doesNotMatch(render(), /动作衰减监测与止损|动作监测 ·|定向探索占本次分配/)
})

test('policy memory and selection require opt-in, numeric features and rapid feedback', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.equal(base.plan.revenue?.uplift?.memory, undefined)
  assert.ok('question' in localPlan('开启' + memoryName, base.plan))
  assert.ok('question' in localPlan('是否开启' + memoryName + '？', base.plan))
  const enable = '开启「策略记忆与自动择优」，使用未登录天数，探索比例 6%，每组最小有效样本量 110'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  const rapid = {
    exploreBps: 600,
    minSamples: 110,
    adaptive: true,
    individual: true,
    autoSegment: true,
    recover: true,
    continual: true,
    rapid: true,
  }
  assert.deepEqual(active.config.revenue.uplift, { ...rapid, memory: true })
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, enable.replace(memoryName, rapidName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(memoryName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /策略记忆与自动择优/)
  assert.match(editor, /只用已结算的反馈比较新旧模型/)
  assert.match(editor, /降低定向验证预算/)
  for (const pct of [0, 100]) {
    const change = localPlan('探索比例改为 ' + pct + '%', active.plan)
    assert.ok('plan' in change && change.config.revenue?.uplift?.memory)
    assert.equal(change.config.revenue.uplift.exploreBps, pct * 100)
    assert.doesNotMatch(
      renderToStaticMarkup(createElement(UpliftEditor, { p: change.config, set: () => {} })),
      /降低定向验证预算/,
    )
  }
  const off = localPlan('关闭' + memoryName, active.plan)
  assert.ok('plan' in off)
  assert.deepEqual(off.plan.revenue?.uplift, rapid)
  assert.ok(verifyPlan(off.plan, '窗口改为 48 小时', active.plan))
  const again = localPlan('开启' + memoryName, off.plan)
  assert.ok('plan' in again)
  assert.deepEqual(again.plan.revenue, active.plan.revenue)
  for (const name of [
    rapidName,
    continualName,
    recoverName,
    autoName,
    '自适应探索与触达保护',
    '分群内个体增量',
  ]) {
    const text = '关闭' + name
    const disabled = localPlan(text, active.plan)
    assert.ok('plan' in disabled)
    assert.equal(disabled.plan.revenue?.uplift?.memory, undefined)
    assert.equal(disabled.plan.revenue?.uplift?.rapid, undefined)
    assert.equal(verifyPlan(disabled.plan, text, active.plan), undefined)
    assert.ok('question' in localPlan('开启' + memoryName + '，' + text, active.plan))
  }
})

test('memory receipts separate provisional re-entry from model comparison and preserve allocation odds', () => {
  const active = localPlan(prompt + '，开启' + memoryName + '，使用未登录天数')
  assert.ok('plan' in active && active.preview.uplift)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.actualExploreRate = 0.05
  u.probability = 0.96
  u.segmentGate = {
    enabled: false,
    reason: 'gain',
    n: 1300,
    changed: 240,
    gainCents: 3,
    lowerCents: 1,
    monitor: {
      status: 'fallback',
      trigger: 'hold',
      n: 120,
      meanCents: null,
      upperCents: null,
      weight: 0.35,
      exploration: 0.04,
      responseN: 400,
      responseRatio: 0.3,
      fast: { recentN: 270, recentWeight: 1.5, gainScale: 1, pooledRatio: 0.19, recovery: 'none' },
      memory: {
        version: 'third',
        selected: 'paused',
        review: 'quiet',
        compared: 0,
        meanCents: null,
        lowerCents: null,
      },
    },
  }
  const monitor = u.segmentGate.monitor!
  const memory = monitor.memory!
  assert.match(render(), /暂无已保存的历史策略/)
  assert.match(render(), /低成本复查/)
  assert.match(render(), /暂无足够证据估计新旧模型/)
  memory.review = 'verify'
  memory.saved = 'first'
  assert.match(render(), /正在加密复查/)
  assert.doesNotMatch(render(), /低成本复查/)
  memory.review = 'none'
  memory.selected = 'history'
  memory.meanCents = -2.5
  memory.lowerCents = -5
  memory.compared = 180
  monitor.status = 'restored'
  monitor.trigger = 'rebound'
  monitor.fast!.recovery = 'memory'
  u.segmentGate.enabled = true
  u.contest = {
    saved: 'first',
    version: 'third',
    current: 'sms',
    history: 'no_action',
    currentP: 0.03,
    historyP: 0.96,
    currentNet: 100,
    historyNet: 95,
  }
  const receipt = render()
  assert.match(receipt, /历史策略试恢复中/)
  assert.match(receipt, /尚未证实个体化带来额外净收益/)
  assert.match(receipt, /复用历史策略/)
  assert.match(receipt, /当前版本 third。已保存历史版本 first/)
  assert.match(receipt, /新旧模型对比样本 180 条/)
  assert.match(receipt, /当前模型相对历史策略的人均净收益差 -2.5 分/)
  assert.match(receipt, /保守下限 -5 分/)
  assert.match(receipt, /新旧模型推荐不一致。当前模型推荐「.*?」，分配概率 3\.00%/)
  assert.match(receipt, /所选路径的分配概率为 96\.00%/)
  assert.doesNotMatch(receipt, /加密复查|低成本复查|近期验证显示个体化带来正收益/)
  memory.selected = 'current'
  assert.match(render(), /使用当前模型/)
  delete monitor.memory
  delete monitor.fast
  delete u.contest
  assert.doesNotMatch(render(), /策略记忆与自动择优|新旧模型推荐不一致|历史策略试恢复/)
})

test('rapid feedback is opt-in, carries the full dependency chain and keeps unrelated edits intact', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.ok('question' in localPlan('开启' + rapidName, base.plan))
  assert.ok('question' in localPlan('是否开启' + rapidName + '？', base.plan))
  const enable = '开启「快速衰减识别与恢复」，使用未登录天数，探索比例 6%，每组最小有效样本量 110'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  const common = { exploreBps: 600, minSamples: 110 }
  const automatic = { ...common, adaptive: true, individual: true, autoSegment: true }
  const reviewed = { ...automatic, recover: true }
  const continual = { ...reviewed, continual: true }
  assert.deepEqual(active.config.revenue.uplift, { ...continual, rapid: true })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, enable.replace(rapidName, continualName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(rapidName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /快速衰减识别与恢复/)
  assert.match(editor, /仅凭行为响应回升，无法确认/)
  const changed = localPlan('探索比例改为 0%', active.plan)
  assert.ok('plan' in changed && changed.config.revenue?.uplift?.rapid)
  assert.equal(changed.config.revenue.uplift.exploreBps, 0)
  for (const [name, expected] of [
    [rapidName, continual],
    [continualName, reviewed],
    [recoverName, automatic],
    [autoName, { ...common, individual: true, adaptive: true }],
    ['自适应探索与触达保护', { ...common, individual: true }],
    ['分群内个体增量', { ...common, adaptive: true }],
  ] as const) {
    const off = '关闭' + name
    const disabled = localPlan(off, active.plan)
    assert.ok('plan' in disabled)
    assert.deepEqual(disabled.plan.revenue?.uplift, expected)
    assert.equal(verifyPlan(disabled.plan, off, active.plan), undefined)
    assert.ok(verifyPlan(disabled.plan, '窗口改为 48 小时', active.plan))
    if (name === rapidName) {
      const again = localPlan('开启' + rapidName, disabled.plan)
      assert.ok('plan' in again)
      assert.deepEqual(again.plan.revenue, active.plan.revenue)
      assert.deepEqual(again.plan.features, active.plan.features)
    } else {
      assert.ok('question' in localPlan('开启' + rapidName + '，' + off, active.plan))
    }
  }
})

test('rapid feedback explains calibration versus net recovery without changing actual odds or old receipts', () => {
  const original = localPlan(prompt + '，开启' + continualName + '，使用累计付费金额')
  assert.ok('plan' in original && original.config.revenue?.uplift)
  assert.equal(original.config.revenue.uplift.rapid, undefined)
  const active = localPlan('开启' + rapidName, original.plan)
  assert.ok('plan' in active && active.preview.uplift)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.actualExploreRate = 0.075
  u.probability = 0.94
  u.segmentGate = {
    enabled: false,
    reason: 'gain',
    n: 1500,
    changed: 250,
    gainCents: 3,
    lowerCents: 1,
    monitor: {
      status: 'fallback',
      trigger: 'shared',
      n: 160,
      meanCents: -4,
      upperCents: 0.5,
      weight: 0.4,
      exploration: 0.03,
      responseN: 450,
      responseRatio: 0.23,
      fast: { recentN: 320, recentWeight: 1.75, gainScale: 0.85, pooledRatio: 0.18, recovery: 'none' },
    },
  }
  const monitor = u.segmentGate.monitor!
  const fast = monitor.fast!
  const fallback = render()
  assert.match(fallback, /本分群与跨分群的近期响应均显示衰减/)
  assert.match(fallback, /近期有预测的样本 320 条/)
  assert.match(fallback, /跨分群响应校准比为 18\.00%/)
  assert.match(fallback, /新反馈学习系数 1\.75，个体修正倍数 0\.85/)
  assert.match(fallback, /本次实际探索比例 7\.50%/)
  assert.match(fallback, /所选路径的分配概率为 94\.00%/)
  assert.doesNotMatch(fallback, /恢复依据/)
  u.segmentGate.enabled = true
  monitor.status = 'restored'
  monitor.trigger = 'rebound'
  fast.recovery = 'calibration'
  fast.pooledRatio = 1.1
  assert.match(render(), /回退后行为响应回升/)
  assert.match(render(), /仍需验证个体化带来的净收益增量/)
  assert.doesNotMatch(render(), /近期验证显示个体化带来正收益/)
  monitor.trigger = 'positive'
  fast.recovery = 'net'
  fast.pooledRatio = null
  assert.match(render(), /跨分群响应校准比暂不可用/)
  assert.match(render(), /恢复依据为暂停后的净收益验证/)
  delete monitor.fast
  assert.doesNotMatch(render(), /快速衰减识别与恢复|跨分群响应校准比/)
})

test('continual learning is opt-in and follows review, segment and feature dependencies', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.ok('question' in localPlan('开启' + continualName, base.plan))
  assert.ok('question' in localPlan('是否开启' + continualName + '？', base.plan))
  const enable = '开启「个体化持续学习」，使用未登录天数，探索比例 8%，每组最小有效样本量 90'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift)
  const common = { exploreBps: 800, minSamples: 90 }
  const automatic = { ...common, adaptive: true, individual: true, autoSegment: true }
  const reviewed = { ...automatic, recover: true }
  assert.deepEqual(active.config.revenue.uplift, { ...reviewed, continual: true })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, enable.replace(continualName, recoverName), base.plan))
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(continualName))
  const changed = localPlan('探索比例改为 0%', active.plan)
  assert.ok('plan' in changed && changed.config.revenue?.uplift?.continual)
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: changed.config, set: () => {} }))
  assert.match(editor, /随机验证随探索一同关闭/)
  assert.match(editor, /每次重训时/)
  for (const [name, expected] of [
    [continualName, reviewed],
    [recoverName, automatic],
    [autoName, { ...common, individual: true, adaptive: true }],
    ['自适应探索与触达保护', { ...common, individual: true }],
    ['分群内个体增量', { ...common, adaptive: true }],
  ] as const) {
    const off = '关闭' + name
    const disabled = localPlan(off, active.plan)
    assert.ok('plan' in disabled)
    assert.deepEqual(disabled.plan.revenue?.uplift, expected)
    assert.equal(verifyPlan(disabled.plan, off, active.plan), undefined)
    assert.ok(verifyPlan(disabled.plan, '窗口改为 48 小时', active.plan))
    if (name === continualName) {
      const again = localPlan('开启' + continualName, disabled.plan)
      assert.ok('plan' in again)
      assert.deepEqual(again.plan.revenue, active.plan.revenue)
      assert.deepEqual(again.plan.features, active.plan.features)
    } else {
      assert.ok('question' in localPlan('开启' + continualName + '，' + off, active.plan))
    }
  }
})

test('decision explains decay, fallback, restored learning and the randomized comparison separately', () => {
  const original = localPlan(prompt + '，开启' + recoverName + '，使用累计付费金额')
  assert.ok('plan' in original && original.config.revenue?.uplift)
  assert.equal(original.config.revenue.uplift.continual, undefined)
  const active = localPlan('开启' + continualName, original.plan)
  assert.ok('plan' in active && active.preview.uplift)
  const u = active.preview.uplift
  const render = () =>
    renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result: active.preview }))
  u.segmentGate = {
    enabled: false,
    reason: 'no_gain',
    n: 1200,
    changed: 230,
    gainCents: 3,
    lowerCents: 1,
    monitor: {
      status: 'fallback',
      trigger: 'net',
      n: 180,
      meanCents: -12,
      upperCents: -2.5,
      weight: 0.25,
      exploration: 0.04,
      responseN: 300,
      responseRatio: 0.15,
    },
  }
  const monitor = u.segmentGate.monitor!
  u.audit = {
    personal: 'email',
    baseline: 'no_action',
    personalP: 0.06,
    baselineP: 0.91,
    personalNet: 250,
    baselineNet: 235,
    probe: true,
  }
  u.exploring = true
  u.actualExploreRate = 0.12
  active.preview.action = u.action = 'email'
  u.probability = 0.06
  const fallback = render()
  assert.match(fallback, /已暂停个体修正，回退到带保护的分群增量/)
  assert.match(fallback, /近期净收益触发预警/)
  assert.match(fallback, /人均净收益差 -12 分/)
  assert.match(fallback, /预警上界 -2\.5 分/)
  assert.match(fallback, /响应监测样本 300 条/)
  assert.match(fallback, /模型预估的 15\.00%，仅作预警/)
  assert.match(fallback, /历史样本权重保留 25\.00%/)
  assert.match(fallback, /建议探索比例 4\.00%/)
  assert.match(fallback, /本次实际探索比例 12\.00%/)
  assert.match(fallback, /进入随机对照验证/)
  assert.match(fallback, /分配概率 91\.00%/)
  assert.doesNotMatch(fallback, /通过验证，采用个体修正|常规触达保护不限制探索分配/)
  u.audit.probe = false
  monitor.trigger = 'response'
  assert.match(render(), /近期个体响应差异减弱/)
  assert.doesNotMatch(render(), /进入随机对照验证/)
  monitor.trigger = 'hold'
  monitor.meanCents = monitor.upperCents = null
  assert.match(render(), /暂无法估计两种推荐的人均净收益差/)
  assert.doesNotMatch(render(), /预警上界/)
  u.segmentGate.enabled = true
  monitor.status = 'restored'
  monitor.trigger = 'positive'
  monitor.meanCents = 6
  assert.match(render(), /已恢复个体修正/)
  assert.match(render(), /人均净收益差 \+6 分/)
})

test('opportunity review opts in explicitly and follows all prerequisite switches', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.ok('question' in localPlan('开启' + recoverName, base.plan))
  assert.ok('question' in localPlan('是否开启' + recoverName + '？', base.plan))
  const enable = '开启「个体化机会复核」，使用未登录天数，探索比例 7%，每组最小有效样本量 80'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active)
  const common = { exploreBps: 700, minSamples: 80 }
  const automatic = { ...common, individual: true, adaptive: true, autoSegment: true }
  assert.deepEqual(active.config.revenue?.uplift, { ...automatic, recover: true })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, enable.replace(recoverName, autoName), base.plan))
  const edit = localPlan('探索比例改为 0%', active.plan)
  assert.ok('plan' in edit)
  assert.deepEqual(edit.plan.revenue?.uplift, { ...automatic, exploreBps: 0, recover: true })
  for (const [name, expected] of [
    [recoverName, automatic],
    [autoName, { ...common, individual: true, adaptive: true }],
    ['自适应探索与触达保护', { ...common, individual: true }],
    ['分群内个体增量', { ...common, adaptive: true }],
  ] as const) {
    const off = '关闭' + name
    const disabled = localPlan(off, active.plan)
    assert.ok('plan' in disabled)
    assert.deepEqual(disabled.plan.revenue?.uplift, expected)
    assert.deepEqual(disabled.plan.revenue?.costs, base.plan.revenue?.costs)
    assert.equal(verifyPlan(disabled.plan, off, active.plan), undefined)
    assert.ok(verifyPlan(disabled.plan, '窗口改为 48 小时', active.plan))
    if (name === recoverName) {
      const again = localPlan('开启' + recoverName, disabled.plan)
      assert.ok('plan' in again)
      assert.deepEqual(again.plan.revenue, active.plan.revenue)
      assert.deepEqual(again.plan.features, active.plan.features)
    } else {
      assert.ok('question' in localPlan('开启' + recoverName + '，' + off, active.plan))
    }
  }
})

test('opportunity review explains the selected action and feature while keeping historical evidence', () => {
  const original = localPlan(prompt + '，开启' + autoName + '，使用累计付费金额')
  assert.ok('plan' in original && original.config.revenue?.uplift)
  assert.equal(original.config.revenue.uplift.recover, undefined)
  const active = localPlan('开启' + recoverName, original.plan)
  assert.ok('plan' in active && active.config.revenue?.uplift?.recover && active.preview.uplift)
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(recoverName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /共同覆盖/)
  assert.match(editor, /样本门槛和损失保护/)
  const u = active.preview.uplift
  const signal = { action: 'email', feature: 'total_pay' }
  u.segmentGate = {
    n: 2000,
    changed: 160,
    enabled: true,
    reason: 'gain',
    gainCents: 2.5,
    lowerCents: -0.3,
    recovered: signal,
  }
  const render = (p = active.config) =>
    renderToStaticMarkup(createElement(UpliftDecision, { p, result: active.preview }))
  const view = render(active.config)
  assert.match(view, /个体化机会复核通过/)
  assert.match(view, /total_pay.*email/)
  assert.match(view, /响应差异方向一致/)
  assert.match(view, /保守下限 -0\.3 分/)
  u.segmentGate = { ...u.segmentGate, recovered: undefined, replicated: signal }
  const historic = render(original.config)
  assert.match(historic, /本次通过补充判断启用/)
  assert.doesNotMatch(historic, /个体化机会复核通过/)
})

test('automatic selection requires explicit consent and both prerequisites, and preserves prior choices', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.ok('question' in localPlan('开启' + autoName, base.plan))
  const enable = '开启' + autoName + '，使用未登录天数和累计付费金额，探索比例 8.25%，每组最小样本量 50'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active)
  const common = { exploreBps: 825, minSamples: 50 }
  assert.deepEqual(active.config.revenue?.uplift, {
    ...common,
    individual: true,
    adaptive: true,
    autoSegment: true,
  })
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days', 'total_pay'])
  assert.deepEqual(active.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(active.plan.audience, base.plan.audience)
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(
    verifyPlan(active.plan, enable.replace(autoName, '分群内个体增量，开启自适应探索'), base.plan),
  )
  assert.ok('question' in localPlan(autoName + '是什么意思？', active.plan))
  assert.ok('question' in localPlan('是否开启' + autoName + '？', base.plan))
  assert.ok('question' in localPlan('开启' + autoName + '，关闭触达保护', active.plan))
  assert.ok('question' in localPlan('开启' + autoName + '，关闭分群内个体增量', active.plan))
  const edited = localPlan('窗口改为 48 小时', active.plan)
  assert.ok('plan' in edited)
  assert.deepEqual(edited.plan.revenue, active.plan.revenue)
  assert.deepEqual(edited.plan.features, active.plan.features)
  for (const [name, expected] of [
    [autoName, { ...common, individual: true, adaptive: true }],
    ['自适应探索与触达保护', { ...common, individual: true }],
    ['分群内个体增量', { ...common, adaptive: true }],
  ] as const) {
    const off = '关闭' + name
    const disabled = localPlan(off, active.plan)
    assert.ok('plan' in disabled)
    assert.deepEqual(disabled.plan.revenue?.uplift, expected)
    assert.deepEqual(disabled.plan.revenue?.costs, base.plan.revenue?.costs)
    assert.deepEqual(
      disabled.plan.features,
      name === '分群内个体增量' ? ['segment'] : active.plan.features,
    )
    assert.equal(verifyPlan(disabled.plan, off, active.plan), undefined)
    assert.ok(verifyPlan(disabled.plan, '窗口改为 48 小时', active.plan))
    if (name === autoName) {
      const restored = localPlan('开启「' + name + '」并把探索比例改为 10%', disabled.plan)
      assert.ok('plan' in restored && restored.plan.revenue?.uplift?.autoSegment)
      assert.equal(restored.plan.revenue.uplift.exploreBps, 1000)
      assert.deepEqual(restored.plan.features, active.plan.features)
    }
  }
})

test('automatic selection shows validation evidence separately from conditional exploration shares', () => {
  const active = localPlan(prompt + '，开启' + autoName + '，使用累计付费金额')
  assert.ok('plan' in active && active.config.revenue?.uplift?.autoSegment && active.preview.uplift)
  assert.ok(upliftLabel(active.config.revenue.uplift).includes(autoName))
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(editor, /最低为 0\.2%/)
  assert.match(editor, /初始值的 2%/)
  const result = active.preview
  const u = active.preview.uplift
  const render = () => renderToStaticMarkup(createElement(UpliftDecision, { p: active.config, result }))
  assert.match(render(), /验证样本不足/)
  assert.doesNotMatch(render(), /人均净收益差 0 分/)
  assert.equal(u.actualExploreRate, 0.1)
  assert.ok(u.candidates.every((id) => u.explorationShares?.[id] === 1 / u.candidates.length))
  u.segmentGate = {
    n: 1200,
    changed: 100,
    enabled: false,
    reason: 'no_gain',
    gainCents: 3,
    lowerCents: -1,
  }
  const path = result.scores.find((s) => s.id !== 'no_action')!
  u.explorationShares = { no_action: 0.8, [path.id]: 0.2 }
  u.actualExploreRate = 0.02
  u.probability = 0.996
  path.uplift = { treatedN: 400, controlN: 400, controlNetCents: 301, effectCents: -2 }
  const fallback = render()
  assert.match(fallback, /未显示足够的净收益提升/)
  assert.match(fallback, /两折交叉验证共 1,200 条/)
  assert.match(fallback, /人均净收益差 \+3 分/)
  assert.match(fallback, /保守下限 -1 分/)
  assert.match(fallback, /实际探索比例 2\.00%/)
  assert.match(fallback, /探索内份额 20\.00%/)
  assert.match(fallback, /分配概率为 99\.60%/)
  assert.doesNotMatch(fallback, /个体修正 0 分|特征贡献/)
  u.segmentGate = { ...u.segmentGate, enabled: true, reason: 'gain', lowerCents: 1.5 }
  assert.match(render(), /本分群通过验证，采用个体修正/)
  assert.match(render(), /保守下限 \+1\.5 分/)
  for (const pct of [0, 100]) {
    const changed = localPlan('探索比例改为 ' + pct + '%', active.plan)
    assert.ok('plan' in changed && changed.preview.uplift)
    assert.equal(changed.preview.uplift.actualExploreRate, pct / 100)
    const view = renderToStaticMarkup(createElement(UpliftEditor, { p: changed.config, set: () => {} }))
    assert.match(view, /0% 或 100% 时保持不变/)
    assert.doesNotMatch(view, /初始值的 2%/)
  }
})

test('adaptive exploration and protection require opt-in and preserve rate, sample size and prior costs', () => {
  const base = localPlan(prompt)
  assert.ok('plan' in base)
  assert.equal(base.plan.revenue?.uplift?.adaptive, undefined)
  const enable = '开启自适应探索与触达保护，随机探索比例改为 8.25%，每组最小有效样本量设为 50'
  const active = localPlan(enable, base.plan)
  assert.ok('plan' in active)
  assert.deepEqual(active.config.revenue?.uplift, { exploreBps: 825, minSamples: 50, adaptive: true })
  assert.equal(verifyPlan(active.plan, enable, base.plan), undefined)
  assert.ok(verifyPlan(active.plan, '探索比例 8.25%，每组最小样本量 50', base.plan))
  assert.equal(active.preview.uplift?.actualExploreRate, 0.0825)
  const plainEdit = localPlan('观察窗口改为 48 小时', active.plan)
  assert.ok('plan' in plainEdit)
  assert.deepEqual(plainEdit.plan.revenue, active.plan.revenue)
  const disable = '关闭自适应探索与触达保护'
  const off = localPlan(disable, active.plan)
  assert.ok('plan' in off)
  assert.deepEqual(off.plan.revenue?.uplift, { exploreBps: 825, minSamples: 50 })
  assert.deepEqual(off.plan.revenue?.costs, base.plan.revenue?.costs)
  assert.equal(verifyPlan(off.plan, disable, active.plan), undefined)
  assert.ok(verifyPlan(off.plan, '观察窗口改为 48 小时', active.plan))
  assert.ok('question' in localPlan('开启自适应探索，关闭触达保护', active.plan))
  assert.ok('question' in localPlan('自适应探索与触达保护是什么？', base.plan))
})

test('the decision explanation distinguishes a protected path from exploration', () => {
  const a = localPlan(prompt + '，开启自适应探索与触达保护，随机探索比例 100%')
  assert.ok('plan' in a && a.plan.revenue?.uplift)
  assert.match(upliftLabel(a.plan.revenue.uplift), /自适应探索与触达保护/)
  const editor = renderToStaticMarkup(createElement(UpliftEditor, { p: a.config, set: () => {} }))
  assert.match(editor, /1.645/)
  assert.match(editor, /随机探索仍可能/)
  const result = a.preview
  const path = result.scores.find((s) => s.id !== 'no_action')!
  result.action = path.id
  result.uplift!.action = path.id
  path.uplift = {
    treatedN: 120,
    controlN: 150,
    effectCents: 13,
    controlNetCents: 420,
    controlRate: 0.35,
    guarded: true,
    marginCents: 15,
  }
  const render = () => renderToStaticMarkup(createElement(UpliftDecision, { p: a.config, result }))
  const view = render()
  assert.match(view, /随机探索，常规触达保护不限制探索/)
  assert.match(view, /35\.00%/)
  assert.match(view, /¥0\.15/)
  assert.match(view, /暂停常规分配/)
  path.uplift.marginCents = null
  result.action = result.uplift!.action = 'no_action'
  result.uplift!.actualExploreRate = 0.01
  result.uplift!.exploring = false
  assert.match(render(), /无法估计标准误/)
  assert.match(render(), /没有通过触达保护/)
  assert.match(render(), /1\.00%/)
})

test('incremental net revenue opts in explicitly, maintains the target across edits and supports opt-out', () => {
  const ordinary = localPlan(prompt.replace('增量', ''))
  assert.ok('plan' in ordinary && !ordinary.plan.revenue?.uplift)
  const initial = localPlan(prompt)
  assert.ok('plan' in initial)
  assert.deepEqual(initial.plan.revenue?.uplift, { exploreBps: 1000, minSamples: 100 })
  assert.equal(initial.config.event, 'purchase')
  assert.equal(initial.config.hours, 72)
  assert.equal(initial.preview.action, 'no_action')
  assert.equal(verifyPlan(initial.plan, prompt), undefined)
  assert.ok(verifyPlan(ordinary.plan, prompt))
  assert.ok(verifyPlan(initial.plan, prompt.replace('增量', '')))

  const edit = '随机探索比例改为 5.25％，每组最小有效样本量设为 80'
  const changed = localPlan(edit, initial.plan)
  assert.ok('plan' in changed)
  assert.deepEqual(changed.config.revenue?.uplift, { exploreBps: 525, minSamples: 80 })
  assert.equal(verifyPlan(changed.plan, edit, initial.plan), undefined)
  assert.ok(verifyPlan(changed.plan, edit.replace('80', '90'), initial.plan))
  const next = localPlan('窗口改为 48 小时', changed.plan)
  assert.ok('plan' in next)
  assert.deepEqual(next.config.revenue, changed.config.revenue)
  assert.ok(verifyPlan(ordinary.plan, '窗口改为 48 小时', changed.plan))
  const frozen = localPlan('探索比例 0%', next.plan)
  assert.ok('plan' in frozen)
  assert.deepEqual(frozen.plan.revenue?.uplift, { exploreBps: 0, minSamples: 80 })
  const disabled = localPlan('关闭因果增量决策', frozen.plan)
  assert.ok('plan' in disabled)
  assert.deepEqual(disabled.config.revenue, ordinary.config.revenue)
  assert.equal(verifyPlan(disabled.plan, '关闭因果增量决策', frozen.plan), undefined)
})

test('joint incremental profit and payment floor retain prices, correction and exploration independently', () => {
  const floor = '整体付费率下限 15%，开启动态纠偏净收益损失上限，封顶 17%'
  const request = prompt + '，' + floor + '，探索比例 6%，每组最小样本量 80'
  const active = localPlan(request)
  assert.ok('plan' in active)
  const guard = {
    referenceBps: 1500,
    maxDropBps: 0,
    autoCorrect: true,
    adaptiveCorrectionLimit: true,
    maxCorrectionLossBps: 1700,
  }
  const uplift = { exploreBps: 600, minSamples: 80 }
  assert.deepEqual(active.config.revenue?.payGuard, guard)
  assert.deepEqual(active.config.revenue?.uplift, uplift)
  assert.equal(active.config.algorithm, 'contextual')
  assert.equal(verifyPlan(active.plan, request), undefined)
  for (const [disable, enable, retained] of [
    ['关闭因果增量决策', '开启因果增量决策，探索比例 6%，每组最小样本量 80', 'payGuard'],
    ['关闭付费率约束', floor, 'uplift'],
  ] as const) {
    const off = localPlan(disable, active.plan)
    assert.ok('plan' in off)
    assert.deepEqual(off.config.revenue?.[retained], active.config.revenue?.[retained])
    assert.equal(verifyPlan(off.plan, disable, active.plan), undefined)
    const on = localPlan(enable, off.plan)
    assert.ok('plan' in on)
    assert.deepEqual(on.config.revenue, active.config.revenue)
    assert.equal(verifyPlan(on.plan, enable, off.plan), undefined)
    assert.ok(verifyPlan(off.plan, enable, off.plan))
    const missingPrice = structuredClone(on.plan)
    missingPrice.revenue!.costs!.pop()
    assert.ok(verifyPlan(missingPrice, enable, off.plan))
  }
})

test('adding a payment floor during an uplift simulation cannot reuse the unconstrained policy', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const context = { kind: 'sample', active: true, size: 100 } as const
  const a = localPlan(prompt)
  assert.ok('plan' in a)
  const edit = '付费率下限 12% 并试算'
  const b = offlineTurn(edit, a.plan, db, context)
  assert.ok('plan' in b && b.simulation)
  assert.deepEqual(b.config.revenue?.payGuard, { referenceBps: 1200, maxDropBps: 0 })
  assert.deepEqual(b.config.revenue?.uplift, a.config.revenue?.uplift)
  assert.equal(verifyPlan(b.plan, edit, a.plan), undefined)
  assert.ok(verifyPlan(a.plan, edit, a.plan))
  const c = offlineTurn('关闭付费率约束并试算', b.plan, db, context)
  assert.ok('plan' in c && c.simulation)
  assert.deepEqual(c.config.revenue, a.config.revenue)
  assert.equal(db.all('draft').length, 0)
})

test('incompatible changes and invalid uplift parameters require clarification', () => {
  const a = localPlan(prompt)
  assert.ok('plan' in a)
  for (const message of [
    '探索比例 101%',
    '探索比例 3',
    '探索比例 -1%',
    '探索比例 0.123%',
    '每组最小样本量 0',
    '样本门槛 1.5',
    '每组至少 100001 条',
    '改回按收入优化',
    '改为转化率',
    '付费率下限 120%',
    '短信从送达起算',
    '改为全局分配',
    '短信窗口 24 小时',
    'TA 分群同步',
    '开启多触点',
    '改为按累计付费金额个性化',
  ])
    assert.ok('question' in localPlan(message, a.plan), message)
  assert.ok('question' in localPlan('开启因果增量决策'))
  const inactive = localPlan('按净收益选路，短信每条5分，不要开启因果增量决策')
  assert.ok('plan' in inactive && !inactive.plan.revenue?.uplift)
  const login = localPlan('按用户分段召回沉默用户，目标为登录')
  assert.ok('plan' in login)
  assert.ok('question' in localPlan('开启因果增量决策，短信每条 5 分', login.plan))
  const plain = localPlan(prompt.replace('增量', ''))
  assert.ok('plan' in plain)
  assert.ok('question' in localPlan('探索比例改为 20%', plain.plan))
  assert.ok(verifyPlan({ ...a.plan, features: ['total_pay'] }, prompt))
})

test('turning on or off uplift together with simulation does not reuse the old plan', (t) => {
  const db = new Store('simulation', ':memory:')
  t.after(() => db.db.close())
  const context = { kind: 'sample', active: true, size: 100 } as const
  const plain = localPlan(prompt.replace('增量', ''))
  assert.ok('plan' in plain)
  const on = offlineTurn('开启因果增量决策，探索比例 100%，并试算', plain.plan, db, context)
  assert.ok('plan' in on && on.simulation && on.preview.uplift?.exploring)
  const off = offlineTurn('关闭因果增量决策并试算', on.plan, db, context)
  assert.ok('plan' in off && off.simulation && !off.plan.revenue?.uplift)
  assert.equal(db.all('draft').length, 0)
})

test('individual uplift requires explicit numeric inputs and survives unrelated edits', () => {
  const initial = localPlan(prompt)
  assert.ok('plan' in initial)
  const on = '开启分群内个体增量，使用未登录天数和累计付费金额'
  assert.ok('question' in localPlan('开启分群内个体增量', initial.plan))
  const active = localPlan(on, initial.plan)
  assert.ok('plan' in active)
  assert.deepEqual(active.plan.features, ['segment', 'inactive_days', 'total_pay'])
  assert.equal(active.config.revenue?.uplift?.individual, true)
  assert.equal(verifyPlan(active.plan, on, initial.plan), undefined)
  assert.ok(verifyPlan(active.plan, '开启分群内个体增量，使用未登录天数', initial.plan))
  assert.ok(verifyPlan(active.plan, prompt))
  assert.match(upliftLabel(active.config.revenue!.uplift!), /分群内个体增量/)
  const edit = '开启自适应探索与触达保护，随机探索比例改为 5%'
  const change = localPlan(edit, active.plan)
  assert.ok('plan' in change)
  assert.deepEqual(change.plan.revenue?.uplift, {
    individual: true,
    adaptive: true,
    exploreBps: 500,
    minSamples: 100,
  })
  assert.deepEqual(change.plan.features, active.plan.features)
  assert.equal(verifyPlan(change.plan, edit, active.plan), undefined)
  const off = '关闭分群内个体增量'
  const disabled = localPlan(off, change.plan)
  assert.ok('plan' in disabled)
  assert.deepEqual(disabled.plan.features, ['segment'])
  assert.deepEqual(disabled.plan.revenue?.uplift, { adaptive: true, exploreBps: 500, minSamples: 100 })
  assert.equal(verifyPlan(disabled.plan, off, change.plan), undefined)
  const view = renderToStaticMarkup(createElement(UpliftEditor, { p: active.config, set: () => {} }))
  assert.match(view, /inactive_days、total_pay/)
  const path = active.preview.scores.find((s) => s.id !== 'no_action')!
  path.uplift = {
    treatedN: 200,
    controlN: 200,
    controlNetCents: 300,
    effectCents: 12,
    individual: {
      baseCents: 5,
      adjustmentCents: 7,
      contributions: [{ feature: 'total_pay', cents: 7 }],
    },
  }
  const rendered = renderToStaticMarkup(
    createElement(UpliftDecision, { p: active.config, result: active.preview }),
  )
  assert.match(rendered, /分群基线 \+5 分/)
  assert.match(rendered, /个体修正 \+7 分/)
  assert.match(rendered, /total_pay \+7 分/)
})
