import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, v295Defaults, v297Defaults } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { policies } from '../scripts/value-trial'

const ids = ['sms', 'email', 'no_action']
const features = { allowed: true, member: false, intent: 50 }

function trial(
  options: {
    legacy?: boolean
    explain?: boolean
    repeat?: number
    early?: number
    monthMissing?: boolean
    smsMissing?: boolean
    override?: { shortLossBps?: number; thirtyLossBps?: number }
    floor?: number
    reliability?: number
  } = {},
) {
  const p = policies('stable').v250
  p.revenue!.uplift!.v250 = {
    ...(options.legacy ? v295Defaults : v297Defaults),
    ...options.override,
    explain: options.explain ?? true,
  }
  if (options.floor != null) p.revenue!.payGuard!.referenceBps = options.floor + 100
  const observations: Observation[] = ids.flatMap((action, i) =>
    [0, 1].map((paid) => {
      const count = [400, 220, 100][i]
      return {
        action,
        features,
        fold: false,
        at: 1,
        weight: paid ? count : 1000 - count,
        value: paid * 0.35,
        thirtyNetCents: options.monthMissing ? undefined : i === 1 ? (options.early ?? 100) : 100,
        futureNetCents:
          i === 0 && options.smsMissing ? undefined : i === 1 ? (options.repeat ?? 1400) : 400,
        uplift: { action, candidates: ids, probability: 1 / 3, exploring: true, actualExploreRate: 1 },
      }
    }),
  )
  const snapshot = {
    id: 'frozen',
    ...fitModel(schema.parse(p), observations),
    ...(options.reliability != null && { reliability: { email: options.reliability } }),
  }
  return (seed: number) => choose(p, features, snapshot, seed)
}

test('V2.9.7 keeps day 90 within its modeled budget including probes and respects a tighter pay floor', () => {
  const decide = trial()
  const plan = decide(10).payPlan!
  const guard = plan.valueGuard!
  assert.ok(guard.horizonBalance && guard.ninetyLimited)
  assert.ok(guard.longShare > 0 && guard.longShare < 1)
  assert.ok(guard.ninetyPlanned! >= guard.ninetyReference! * 0.95 - 1e-7)
  assert.ok(guard.shortPlanned < guard.shortReference)
  assert.ok(plan.planRate >= plan.floorRate)
  for (let i = 0; i < 128; i++) {
    const row = decide(i)
    assert.deepEqual(row.payPlan, plan)
    const u = row.uplift!
    const regular = plan.mix.find((m) => m.id === row.action)?.share ?? 0
    const mass = regular * (1 - plan.probeRate) + plan.probeRate * u.explorationShares![row.action]
    assert.ok(Math.abs(mass - u.probability) < 1e-10)
  }
  assert.deepEqual(trial({ explain: false })(10).payPlan, plan)
  const tighter = trial({ floor: 3000 })(10).payPlan!
  assert.ok(tighter.planRate >= 0.3 && !tighter.infeasible)
  assert.ok(tighter.planRate > plan.planRate)
})

test('V2.9.7 adapts to early and delayed repeat purchases and scales by actual delivery', () => {
  const strong = trial()(3).payPlan!.valueGuard!
  const weak = trial({ repeat: 800 })(3).payPlan!.valueGuard!
  assert.ok(strong.longShare > weak.longShare)
  // Near a day-90 tie, an earlier repeat advantage should change the plan.
  const late = trial({ repeat: 700 })(3).payPlan!.valueGuard!
  const early = trial({ repeat: 700, early: 650 })(3).payPlan!.valueGuard!
  assert.ok(early.longShare > late.longShare)
  const missingMonth = trial({ monthMissing: true })(3).payPlan!.valueGuard!
  assert.ok(missingMonth.horizonBalance && missingMonth.missingThirty)
  assert.equal(missingMonth.thirtyPlanned, undefined)
  const delivered = trial({ reliability: 0.9 })(3).scores.find((s) => s.id === 'email')!
  assert.ok(Math.abs(delivered.ninetyCents! - 1260) < 1e-7)
})

test('V2.9.7 preserves manual limits including zero and falls back on incomplete follow-up coverage', () => {
  const legacy = trial({ legacy: true })(8).payPlan!
  const override = trial({ override: { shortLossBps: 1000, thirtyLossBps: 1000 } })(8).payPlan!
  assert.deepEqual(override, legacy)
  for (const manual of [{ shortLossBps: 0 }, { thirtyLossBps: 0 }]) {
    const fixed = trial({ override: manual })(8).payPlan!.valueGuard!
    assert.equal(fixed.horizonBalance, undefined)
    assert.equal(fixed.longShare, 0)
  }
  const missing = trial({ smsMissing: true })(8).payPlan!.valueGuard!
  assert.equal(missing.ninetyReference, undefined)
  assert.ok(missing.shortPlanned >= missing.shortReference * 0.9 - 1e-8)
})
