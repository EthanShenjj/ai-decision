import assert from 'node:assert/strict'
import { test } from 'node:test'
import { optimizedCoffeebarExperiment, learningCoffeebarExperiment } from '../lib/coffeebar-v310'
import { supplyPlan, probeDistribution } from '../lib/exploration'
import { learningSchedule, learningAuditCheck } from '../lib/value-routing'
import { champion, comparePolicies, type ContestRow } from '../lib/competition'
import { example, schema, hour } from '../lib/domain'
import { fitValueModel, type ValueSample, type ValueLayer } from '../lib/value-model'
import { runReleaseDemo, simulateDay } from '../lib/release-demo'
import { replay1772 } from '../lib/coffeebar-replay'
import { coverageBucket, releaseCommand, reviewReleases } from '../lib/rollout'
import { prepare, finish, pause } from '../lib/service'

test('1772 low-volume plan protects before exploration and never infers a zero price', () => {
  const p = optimizedCoffeebarExperiment(),
    e = p.experiment!
  assert.equal(p.run, 'CB0682_V37_R01')
  assert.equal(supplyPlan(e, 5), undefined)
  assert(!learningCoffeebarExperiment().experiment!.optimization)
  e.optimization!.users = 3171
  assert(!schema.safeParse(p).success)
  e.optimization!.ratePercent = (8 / 3171) * 100
  assert(schema.safeParse(p).success)
  const plan = supplyPlan(e, p.actions.length)!
  assert(plan.scarce)
  assert.equal(plan.minimum, 44045)
  assert.equal(plan.needed, 5946)
  assert(Math.abs(plan.events - 1.08) < 1e-8)
  assert.equal(learningSchedule(p).reason, 'no_price')
  e.economics = { aiCostCents: 0, sendCostCents: 0 }
  assert.equal(learningSchedule(p).reason, 'low_supply')
  assert.equal(learningSchedule(p).probeRate, 0)
  e.optimization!.users = 45000
  assert.equal(learningSchedule(p).probeRate, 0.3)
  e.optimization!.layers = 2
  assert.equal(learningSchedule(p).reason, 'low_supply')
  e.optimization!.ratePercent = 0
  assert.equal(supplyPlan(e, 4)!.minimum, null)
  assert.equal(learningSchedule(p, undefined, false).reason, 'no_profile')
  e.optimization!.coveragePercent = 0
  assert(!schema.safeParse(p).success)
})

test('1772 replay keeps outcomes out of exploration and never treats history as a campaign', () => {
  const replay = (hit: boolean) =>
    replay1772(
      Array.from({ length: 120 }, () => ({
        hit,
        features: { login_count_30d: 2, active_days_30d: 1, days_since_login: 11 },
      })),
      false,
      undefined,
      false,
      false,
      false,
      false,
      true,
    )
  const all = replay(true),
    none = replay(false)
  assert.deepEqual(all.arms, none.arms)
  assert.deepEqual(all.learning, none.learning)
  assert.equal(all.hits, 120)
  assert.equal(none.hits, 0)
  assert.equal(all.training, 0)
  assert.equal(all.learning?.protection.no_price, all.arms[0].assigned)
  assert.equal(all.uplift?.probe, 0)
  assert.equal(all.impact?.netCents, null)
  assert.equal(all.impact?.conversions, null)
  assert.equal(all.impact?.roi, null)
  assert.equal(all.confirmation?.status, 'blocked')
})

test('adaptive probes retain overlap, favor under-sampled actions and respect contextual scores', () => {
  const ids = ['cart', 'member', 'no_action']
  const layer = {
    byAction: { cart: { ess: 100 }, member: { ess: 1 } },
    heads: {},
  } as unknown as ValueLayer
  const cold = probeDistribution(ids, layer)
  assert(cold.no_action > cold.member && cold.member > cold.cart)
  const score = {
    recommended: 'cart',
    vsManual: 80,
    vsHoldout: 80,
    scores: ids.map((action, i) => ({ action, value: i ? 0 : 80, lift: 0 })),
  }
  const warm = probeDistribution(ids, layer, score)
  assert(warm.cart > warm.member)
  for (const q of [probeDistribution(ids), cold, warm]) {
    const weights = Object.values(q)
    assert(Math.abs(weights.reduce((x, y) => x + y, 0) - 1) < 1e-12)
    assert(weights.every((w) => w >= 0.4 / ids.length))
  }
})

test('training discounts nonuniform probes with their actual joint inclusion probabilities', () => {
  const p = optimizedCoffeebarExperiment(),
    candidates = ['cart', 'no_action']
  const sample: ValueSample = {
    batch: 1,
    candidates,
    action: 'cart',
    baseline: 'cart',
    features: {},
    probeRate: 0.2,
    converted: false,
    netCents: 0,
  }
  const key = JSON.stringify(candidates)
  const layer = fitValueModel(p, [
    { ...sample, inclusion: 0.05 },
    { ...sample, action: 'no_action', inclusion: 0.15 },
  ]).strata[key]
  assert.equal(layer.weights.max, 20)
  assert(Math.abs(layer.weights.min - 1 / 0.15) < 1e-7)
  assert(Math.abs(layer.ess - 1.6) < 1e-7)
  assert.equal(fitValueModel(p, [sample, sample]).strata[key].weights.max, 10)
})

test('head-to-head needs improvement over the incumbent AND both external controls', () => {
  const plan = {
    minimum: { ai: 100, manual: 100, holdout: 100 },
    manualMarginCents: 0,
    holdoutMarginCents: 0,
  }
  const cohort = (arm: ContestRow['arm'], value: number, incumbent = false, n = 120): ContestRow[] =>
    Array.from({ length: n }, (_, i) => ({
      arm,
      incumbent,
      stratum: 's',
      revenueCents: value + (i % 7),
      costCents: 1,
    }))
  function run(a: number, m = 50, h = 50, n = 120) {
    return comparePolicies(
      [
        ...cohort('ai', 100, true),
        ...cohort('ai', a, false, n),
        ...cohort('manual', m),
        ...cohort('holdout', h),
      ],
      plan,
    )
  }
  const win = run(150)
  assert.equal(win.status, 'positive')
  assert.equal(win.againstBaselines.confidence, 1 - 0.05 / 6)
  assert.equal(win.headToHead.netCents, 50)
  assert.equal(run(80).status, 'negative')
  assert.equal(run(100).status, 'inconclusive')
  assert.equal(run(150, 160).status, 'negative')
  assert.equal(run(150, 50, 160).status, 'negative')
  assert.equal(run(150, 50, 50, 94).status, 'insufficient')
  assert.equal(run(150, 50, 50, 15).status, 'blocked')
})

test(
  'real decision and settlement pipeline: frozen race, approvals, reservation, rollback and expiry',
  { timeout: 180000 },
  () => {
    const demo = runReleaseDemo((s, b) => {
      const r = b.rollout!,
        p = b.config
      const live = () => s.get('binding', b.id)!
      const state = () => live().rollout!
      const source = s.get('binding', r.source.binding)!
      const donor = source.config.experiment!.confirmation!.candidateBinding!
      const draws = s.all('decision', donor)
      const probe = draws.find(
        (d) => d.eval.adaptiveLearning?.probe && d.eval.adaptiveLearning.stage === 'shadow',
      )!
      const audit = learningAuditCheck(s, s.get('binding', donor)!.config, donor)
      assert(audit(probe))
      const a = probe.eval.adaptiveLearning!
      assert.equal(a.inclusion, a.probeRate * a.distribution![probe.eval.action])
      a.inclusion *= 0.8
      assert(!audit(probe))
      const frozen = s.all('decision', source.id).filter((d) => d.eval.arm === 'ai')
      assert(
        frozen.every(
          (d) => d.eval.adaptiveLearning?.stage === 'confirmed' && !d.eval.adaptiveLearning.distribution,
        ),
      )
      assert.equal(new Set(frozen.map((d) => d.eval.model)).size, 2)
      assert.equal(releaseCommand(s, source.id, r.terms).id, b.id)
      assert.throws(() => releaseCommand(s, donor, r.terms), /RELEASE_NOT_ELIGIBLE/)
      assert.throws(() => releaseCommand(s, source.id, { ...r.terms, cap: 5 }), /RELEASE_CONFLICT/)
      assert.throws(() => releaseCommand(s, b.id, { op: 'rollback', operator: '', reason: '' }))
      const inspect = (fn: () => void) => {
        s.db.exec('SAVEPOINT isolated')
        try {
          fn()
        } finally {
          s.db.exec('ROLLBACK TO isolated; RELEASE isolated')
        }
      }
      const user = (inside: boolean) => {
        let i = 0
        while (coverageBucket(b.id, 'testuser' + i) < 5 !== inside) i++
        return 'testuser' + i
      }
      const request = (player_key: string, preview = false) =>
        prepare(
          s,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: {
              ...example(p),
              player_key,
              member_progress: 85,
              login_count_30d: 1,
              cart_allowed: true,
              member_allowed: true,
              menu_allowed: true,
            },
          },
          1,
          'retry',
          preview,
        )
      inspect(() => {
        const skipped = user(false)
        assert.equal(request(skipped).item.error, 'OUTSIDE_COVERAGE')
        const next = live()
        next.rollout!.percent = 100
        s.put('binding', b.id, next)
        assert.equal(request(skipped).item.error, 'OUTSIDE_COVERAGE')
        assert.equal(request(frozen[0].player).item.error, 'EXPERIMENT_OVERLAP')
        assert.equal(s.all('decision', b.id).length, 0)
      })
      inspect(() => {
        const key = user(true)
        assert(!request(key, true).item.error)
        assert.equal(state().reserved, 0)
        const job = request(key)
        assert.equal(job.d?.eval.releaseStage, 5)
        finish(s, job, 'accepted')
        const reserved = state().reserved
        assert.equal(request(key).d!.id, job.d!.id)
        assert.equal(state().reserved, reserved)
        assert.equal(s.all('decision', b.id).length, 1)
        reviewReleases(s)
        assert.equal(state().percent, 5)
      })
      inspect(() => {
        // Waiting a whole day with complete, positive receipts is insufficient if any arm is too small.
        simulateDay(s, live(), 'few', 25, 2)
        assert.equal(state().percent, 5)
        assert.equal(
          state().mature.reduce((a, b) => a + b, 0),
          25,
        )
        assert.equal(state().status, 'active')
      })
      inspect(() => {
        const atLimit = live()
        atLimit.rollout!.stepReserved = r.terms.stepBudgetCents - 1
        s.put('binding', b.id, atLimit)
        assert.equal(request(user(true)).item.error, 'RELEASE_BUDGET')
        assert.equal(state().status, 'rolled_back')
        assert.equal(s.all('decision', b.id).length, 0)
        assert.throws(() => pause(s, live(), false, 'resume'), /RELEASE_STOPPED/)
      })
      inspect(() => {
        s.put('clock', 'version', r.source.ledger + 1, 'experiment-finance:' + r.source.binding)
        assert.equal(request(user(true)).item.error, 'RELEASE_STALE')
        assert.equal(champion(s, p)?.binding, r.previous!.binding)
      })
      inspect(() => {
        const job = request(user(true))
        finish(s, job, 'unknown')
        assert.equal(state().status, 'rolled_back')
      })
      inspect(() => {
        const stale = live()
        stale.rollout!.terms.budgetCents++
        s.put('binding', b.id, stale)
        reviewReleases(s)
        assert.equal(state().status, 'rolled_back')
      })
      inspect(() => {
        s.put('clock', 'version', r.previous!.ledger + 1, 'experiment-finance:' + r.previous!.binding)
        const rollback = { op: 'rollback', operator: 'qa', reason: 'emergency' }
        releaseCommand(s, b.id, rollback)
        releaseCommand(s, b.id, rollback)
        assert.equal(champion(s, p), undefined)
        assert.equal(state().history.length, 2)
        assert.equal(request(user(true)).item.error, 'PAUSED')
        s.put('clock', 'time', s.now() + hour)
        assert.equal(releaseCommand(s, source.id, r.terms).rollout!.status, 'rolled_back')
      })
    })
    assert(demo.restored)
    assert.equal(demo.rounds[0].release.status, 'expired')
    const { contest, release } = demo.rounds[1]
    assert.equal(contest?.status, 'positive')
    assert.deepEqual(
      release.history.map((item) => item.percent),
      [5, 20, 50, 100, 0],
    )
    assert(release.loss >= release.terms.lossCents)
    assert.equal(release.status, 'rolled_back')
  },
)
