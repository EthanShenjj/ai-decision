import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, v280Defaults, v295Defaults } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { policies } from '../scripts/value-trial'

const features = { member: true, allowed: true, intent: 50 }
const ids = ['sms', 'email', 'no_action']
function evaluate(short: number, mid: number, missing = false, explain = true, rate = 200) {
  const p = policies('stable').v250
  p.revenue!.uplift!.exploreBps = rate
  p.revenue!.uplift!.v250 = { ...v295Defaults, shortLossBps: short, thirtyLossBps: mid, explain }
  const rows: Observation[] = ids.flatMap((action, i) =>
    [1, 0].map((paid) => {
      const count = [400, 220, 100][i]
      return {
        action,
        features,
        weight: paid ? count : 1000 - count,
        fold: false,
        at: 1,
        value: paid * 0.35,
        thirtyNetCents: missing ? undefined : i === 0 ? 400 : 100,
        futureNetCents: i === 1 ? 1400 : 400,
        uplift: { action, candidates: ids, probability: 1 / 3, exploring: true, actualExploreRate: 1 },
      }
    }),
  )
  const model = { id: 'v295', ...fitModel(schema.parse(p), rows) }
  return (seed: number) => choose(p, features, model, seed)
}

test('protects expected short-window and day-30 value while preserving the exact draw probability', () => {
  const decide = evaluate(1000, 1000)
  const initial = decide(1)
  const guard = initial.payPlan!.valueGuard!
  assert.ok(guard.longShare > 0 && guard.longShare < 1)
  assert.ok(guard.shortPlanned >= guard.shortReference * 0.9 - 1e-8)
  assert.ok(guard.thirtyPlanned! >= guard.thirtyReference! * 0.9 - 1e-8)
  const seen = new Set<string>()
  for (let i = 0; i < 512; i++) {
    const e = decide(i),
      plan = e.payPlan!,
      u = e.uplift!
    const regular = plan.mix.find((v) => v.id === e.action)?.share ?? 0
    const probability = (1 - plan.probeRate) * regular + plan.probeRate * u.explorationShares![e.action]
    assert.ok(Math.abs(u.probability - probability) < 1e-12)
    assert.deepEqual(plan, initial.payPlan)
    assert.ok(plan.planRate >= plan.floorRate)
    if (!u.exploring) seen.add(e.action)
  }
  assert.deepEqual(seen, new Set(['sms', 'email']))
  assert.deepEqual(evaluate(1000, 1000, false, false)(1).payPlan, initial.payPlan)
})
test('only mature labels authorize a 30-day constraint and zero is a valid limit', () => {
  assert.equal(evaluate(0, 10000)(3).payPlan!.valueGuard!.longShare, 0)
  assert.equal(evaluate(10000, 0)(3).payPlan!.valueGuard!.longShare, 0)
  const missing = evaluate(1000, 0, true)(3).payPlan!.valueGuard!
  assert.equal(missing.missingThirty, true)
  assert.equal(missing.thirtyPlanned, undefined)
  assert.ok(missing.longShare > 0 && missing.shortPlanned >= 0.9 * missing.shortReference - 1e-8)
  assert.equal(evaluate(0, 0, false, true, 10000)(2).payPlan!.valueGuard, undefined)
  const old = policies('stable').v250
  old.revenue!.uplift!.v250 = { ...v280Defaults, shortLossBps: 100 }
  assert.throws(() => schema.parse(old))
  assert.throws(() => evaluate(-1, 0))
})
