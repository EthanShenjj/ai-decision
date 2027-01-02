import test from 'node:test'
import assert from 'node:assert/strict'
import { autonomousCoffeebarExperiment, intelligentCoffeebarExperiment } from '../lib/coffeebar-v310'
import { example, hour, schema } from '../lib/domain'
import { learningCapacity } from '../lib/intelligent-plan'
import { compatibleKnowledge, knowledgeCatalog, knowledgeValid } from '../lib/knowledge'
import { budgetDemo, runIntelligenceDemo } from '../lib/intelligence-demo'
import { learningAuditCheck, learningSchedule } from '../lib/value-routing'
import { offlinePolicy, type ReplayPoint } from '../lib/offline-policy'
import { fitBandit, thompsonDistribution } from '../lib/contextual-sampling'
import { transform } from '../lib/engine'
import { routeExperiment } from '../lib/experiment'
import { scoreValue, type ValueLayer, type ValueSample } from '../lib/value-model'
import { refreshValueModel } from '../lib/value-learning'
import { refreshExposure, riskState, guardRisk } from '../lib/live-risk'
import { readFinance } from '../lib/experiment-finance'
import { buildExperimentReport } from '../lib/experiment-report'
import { checkExperimentConflict } from '../lib/confirmation'
import { digest } from '../lib/store'

function priced() {
  const p = intelligentCoffeebarExperiment()
  p.experiment!.economics = { aiCostCents: 3, sendCostCents: 5 }
  return p
}
test('1772 capacity counts full reservations, final windows and explicit exploration separately', () => {
  const p = intelligentCoffeebarExperiment(),
    e = p.experiment!,
    o = e.optimization!
  assert(!autonomousCoffeebarExperiment().experiment!.optimization!.intelligence)
  assert.equal(p.run, 'CB0682_V39_R01')
  Object.assign(o, { users: 3171, ratePercent: 800 / 3171 })
  o.intelligence!.seedAccepted = true
  const plan = learningCapacity(p)
  assert.deepEqual(
    [plan.available, plan.enrolled, plan.mature, plan.wait, plan.probes, plan.activePercent],
    [100, 300, 200, 240, 6.75, 0],
  )
  assert.equal(learningSchedule(p).reason, 'no_price')
  e.economics = { aiCostCents: 3, sendCostCents: 5 }
  assert.equal(learningSchedule(p).probeRate, 0.05)
  assert.equal(learningSchedule(p, undefined, false).probeRate, 0)
  o.intelligence!.seedAccepted = false
  assert.equal(learningSchedule(p).probeRate, 0)
  assert.equal(learningSchedule(p, undefined, true, 4, true).probeRate, 0.1)
  o.users = 500000
  assert.equal(learningSchedule(p).probeRate, 0)
  Object.assign(o.autonomy!, { openUsers: 500000, openCents: 50000000 })
  assert.equal(learningSchedule(p).probeRate, 0.3)
  delete o.users
  delete o.ratePercent
  assert.equal(learningSchedule(p).probeRate, 0)
  assert.equal(learningSchedule(autonomousCoffeebarExperiment()).reason, 'no_price')
})
test('1772 planning on 300 synthetic profiles keeps the same arms as authorization changes', () => {
  function simulate(costs: boolean, authorized: boolean) {
    const p = costs ? priced() : intelligentCoffeebarExperiment()
    const o = p.experiment!.optimization!
    o.users = 3171
    o.ratePercent = 800 / 3171
    o.intelligence!.seedAccepted = authorized
    const row = { ...example(p), cart_allowed: true, member_allowed: true, menu_allowed: true }
    const probes: Record<string, number> = {}
    const arms = Array.from({ length: learningCapacity(p).enrolled }, (_, i) => {
      const id = 'profile' + i
      const d = routeExperiment(
        'B1772000000000001',
        id,
        p,
        { ...row, player_key: id },
        { id: 'M000', params: {} },
        1772 + i,
      )
      assert(d.arm)
      if (d.arm === 'ai') {
        assert.equal(d.adaptiveLearning!.probeRate, costs && authorized ? 0.05 : 0)
        assert.equal(d.adaptiveLearning!.releaseRate, 0)
      }
      if (d.adaptiveLearning?.probe) probes[d.action] = (probes[d.action] ?? 0) + 1
      else assert.equal(d.action, d.arm === 'holdout' ? 'no_action' : 'normal')
      return d.arm
    })
    return { arms, probes }
  }
  const initial = simulate(false, false)
  assert.equal(initial.arms.length, 300)
  assert.deepEqual(initial.probes, {})
  assert.deepEqual(simulate(true, false), initial)
  assert.deepEqual(simulate(false, true), initial)
  const enabled = simulate(true, true)
  assert.deepEqual(enabled.arms, initial.arms)
  assert.deepEqual(enabled.probes, { member: 3, no_action: 2 })
})
test('shadow probes cannot exceed the current authorization or borrow a rejected prior', () => {
  const p = priced()
  const cfg = p.experiment!.optimization!.intelligence!
  const layer = { ready: true, passed: false, candidates: ['normal', 'no_action'] } as ValueLayer
  assert.equal(learningSchedule(p, layer).probeRate, 0)
  assert.equal(learningSchedule(p, layer, true, 2, true).probeRate, 0.1)
  cfg.seedAccepted = true
  cfg.floorPercent = 2
  assert.equal(learningSchedule(p, layer).probeRate, 0.02)
  layer.passed = true
  assert.equal(learningSchedule(p, layer).probeRate, 0.02)
})
test('V3.9 rejects invalid bounds and incompatible transfer contracts', () => {
  const p = priced(),
    o = p.experiment!.optimization!
  for (const patch of [
    { floorPercent: 0 },
    { floorPercent: 11 },
    { refundReservePercent: 9 },
    { refundReservePercent: 101 },
    { loginCents: -1 },
    { payerCents: 1.2 },
    { family: 'another/source' },
  ]) {
    const d = structuredClone(p)
    Object.assign(d.experiment!.optimization!.intelligence!, patch)
    assert(!schema.safeParse(d).success)
  }
  const q = structuredClone(p)
  q.id = 'sibling'
  q.property = 'other'
  assert(compatibleKnowledge(q, p))
  for (const key of ['source', 'point', 'event', 'identity'] as const) {
    const d = structuredClone(q)
    d[key] = 'different'
    assert(!compatibleKnowledge(d, p))
  }
  q.experiment!.economics!.aiCostCents = 7
  assert(!compatibleKnowledge(q, p))
  q.experiment!.economics!.aiCostCents = 3
  o.intelligence!.family = ''
  assert(!compatibleKnowledge(q, p))
  delete o.autonomy
  assert(!schema.safeParse(p).success)
})
test('contextual posterior changes with features, preserves exploration and has repeatable probabilities', () => {
  const p = priced(),
    ids = ['cart', 'member', 'no_action']
  const records: ValueSample[] = Array.from({ length: 600 }, (_, i) => {
    const action = ids[i % 3],
      progress = i % 2 ? 85 : 15
    const hit = action === (progress === 85 ? 'member' : 'cart')
    return {
      batch: 1,
      features: { member_progress: progress },
      probeRate: 0.5,
      inclusion: 1 / 6,
      candidates: ids,
      action,
      baseline: 'cart',
      converted: hit,
      netCents: hit ? 500 : 0,
      grossCents: hit ? 500 : 0,
    }
  })
  const fit = fitBandit(p, ids, records)
  const dist = (v: number) => thompsonDistribution(ids, transform(p, { member_progress: v }).x, fit)
  assert(fit.columns.length > 0)
  assert.equal(fitBandit(p, ids, records.slice(0, 10)).columns.length, 0)
  assert.deepEqual(dist(85), dist(85))
  assert(dist(85).member > dist(85).cart)
  assert(dist(15).cart > dist(15).member)
  for (const d of [dist(85), dist(15)]) {
    assert(Math.abs(Object.values(d).reduce((a, b) => a + b, 0) - 1) < 1e-9)
    assert(Object.values(d).every((v) => v >= 0.4 / ids.length))
  }
})
const point = (i: number): ReplayPoint => {
  const actual = i % 4 ? 'normal' : 'no_action'
  return {
    actual,
    probe: 0.2,
    joint: 0.2 * (actual === 'normal' ? 0.75 : 0.25),
    baseline: 'no_action',
    target: 'normal',
    outcome: { net: actual === 'normal' ? 40 : 10, conversion: actual === 'normal' ? 1 : 0 },
    predictions: { normal: { net: 0, conversion: 0 }, no_action: { net: 0, conversion: 0 } },
  }
}
test('offline DR uses the actual conditional propensity once and charges the fixed fee once', () => {
  const rows = Array.from({ length: 400 }, (_, i) => point(i))
  const r = offlinePolicy(rows, 3, 0.2)!
  assert.equal(r.minProbability, 0.25)
  assert.equal(r.comparisons.length, 4)
  const [pure, , mixed] = r.comparisons
  assert(Math.abs(pure.metrics.net!.difference - 27) < 1e-8)
  assert(Math.abs(mixed.metrics.net!.difference - 24) < 1e-8)
  assert(Math.abs(pure.metrics.conversion!.difference - 1) < 1e-8)
  assert.equal(pure.metrics.payer, undefined)
  assert.equal(pure.metrics.conversion!.high, 1)
  assert.equal(offlinePolicy(rows, 0, NaN), undefined)
  assert.equal(
    offlinePolicy(
      rows.filter((r) => r.actual === 'normal'),
      0,
      0,
    ),
    undefined,
  )
  assert.equal(
    offlinePolicy(
      rows.map((r) => ({ ...r, joint: 0.01 })),
      0,
      0,
    ),
    undefined,
  )
  assert.equal(offlinePolicy(rows.slice(0, 10), 0, 0), undefined)
  for (const bad of [
    { probe: 0 },
    { joint: 0 },
    { joint: 0.21 },
    { joint: NaN },
    { target: 'unknown' },
  ]) {
    assert.equal(offlinePolicy([{ ...rows[0], ...bad }, ...rows.slice(1)], 0, 0), undefined)
  }
})
test('a valid model corrects wrong propensities, and a null effect does not manufacture a win', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({
    ...point(i),
    joint: 0.1,
    predictions: { normal: { net: 40, conversion: 1 }, no_action: { net: 10, conversion: 0 } },
  }))
  assert.equal(offlinePolicy(rows, 2, 0)!.comparisons[0].metrics.net!.difference, 28)
  const identical = rows.map((r) => ({ ...r, target: r.baseline }))
  assert.equal(offlinePolicy(identical, 3, 0)!.comparisons[0].metrics.net!.difference, -3)
})
test('interim ledger frees only the authorized fraction, preserves user cap and expires if the final ledger is late', () => {
  const result = budgetDemo((s, b) => {
    const rows = s.all('decision', b.id)
    assert.equal(readFinance(s, b, rows).users.size, 0)
    assert.equal(riskState(s, b).pendingRefund, 10)
    const tighter = structuredClone(b)
    tighter.config.experiment!.optimization!.autonomy!.openUsers = 10
    assert.throws(() => guardRisk(s, tighter, 'new', false), /RISK_CAPACITY/)
    const changed = structuredClone(rows)
    changed[0].ambiguous = true
    refreshExposure(s, b, changed)
    assert.equal(riskState(s, b).reserved, 1000)
    refreshExposure(s, b, rows)
    assert.equal(riskState(s, b).reserved, 250)
    s.put('clock', 'time', s.now() + 6 * hour)
    assert.equal(riskState(s, b).reserved, 1000)
    assert.throws(() => guardRisk(s, b, 'new', false), /RISK_CAPACITY/)
  })
  assert.deepEqual(
    [
      result.before.reserved,
      result.observed.reserved,
      result.interim.reserved,
      result.interim.remaining,
      result.final.reserved,
    ],
    [1000, 1000, 250, 7, 0],
  )
  assert.equal(result.final.settled, 10)
})
test(
  'verified across campaigns, no prior counted locally, reversible auxiliary labels, no simulated promotion',
  { timeout: 180000 },
  () => {
    const result = runIntelligenceDemo((s, source, b) => {
      assert(b.forecastSource === source.id)
      assert.equal(b.knowledge!.length, 1)
      assert(knowledgeValid(s, b))
      assert(knowledgeCatalog(s, b)[0].valid)
      const rows = s.all('decision', source.id)
      const decision = rows.find((d) => d.eval.adaptiveLearning?.sampler === 'contextual')!
      const audit = learningAuditCheck(s, source.config, source.id)
      assert(audit(decision))
      const modified = structuredClone(decision)
      modified.eval.x[0] = 99
      assert(!audit(modified))
      modified.eval.x = decision.eval.x
      modified.eval.adaptiveLearning!.inclusion = 0
      assert(!audit(modified))
      assert.throws(() => checkExperimentConflict(s, b, decision.player, s.now()), /EXPERIMENT_OVERLAP/)
      const model = s.model(source.id)
      const layer = Object.values(model.valueModel!.strata)[0]
      assert(layer.ready && layer.passed && layer.auxiliary)
      const response = scoreValue(
        source.config,
        layer,
        { ...example(source.config), member_progress: 85 },
        'normal',
      )
      for (const item of response.scores) {
        assert(
          Number.isFinite(item.login) && Number.isFinite(item.payer) && Number.isFinite(item.revenue),
        )
        assert(Math.abs(item.utility! - item.value - 5 * item.login! - 10 * item.payer!) < 1e-7)
      }
      const report = buildExperimentReport(s, source)
      assert(!report.autonomy!.commercial)
      assert(report.autonomy!.smart!.offline[0].results)
      assert.equal(digest(model), digest(s.model(source.id)))
      s.db.exec('SAVEPOINT ledger')
      try {
        s.db.prepare('DELETE FROM meta WHERE scope=?').run('experiment-finance:' + source.id)
        refreshValueModel(s, source, rows)
        const pending = s.model(source.id)
        assert.equal(pending.n, 0)
        assert.equal(pending.valueModel!.early!.samples, model.n)
        assert.equal(Object.keys(pending.valueModel!.strata).length, 0)
        assert(!knowledgeValid(s, b))
        assert.throws(() => checkExperimentConflict(s, b, 'new', s.now()), /KNOWLEDGE_STALE/)
      } finally {
        s.db.exec('ROLLBACK TO ledger; RELEASE ledger')
      }
      assert(knowledgeValid(s, b))
      assert.equal(s.model(b.id).n, buildExperimentReport(s, b).autonomy!.borrowed)
    })
    assert(result.offline && result.passed)
    assert.equal(result.source, 'synthetic')
    assert.equal(result.initial.probeRate, 0)
    assert.equal(result.authorized.probeRate, 0.05)
    assert.equal(result.borrowed.probeRate, 0.1)
    assert.equal(result.initialized, 0)
    assert(result.transferred > 0 && result.contextual > 0)
    assert.deepEqual(result.scores, ['cart', 'member'])
  },
)
