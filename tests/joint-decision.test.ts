import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, schema, type PayCorrection, type Policy, type Score } from '../lib/domain'
import { choose, fitModel, reserveProbes, type Observation } from '../lib/engine'
import { journeyPolicy } from '../lib/paths'
import { selectUplift, validAssignment } from '../lib/uplift'

const ids = ['webhook', 'email', 'no_action']
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, x + ' ≠ ' + y)
function policy(exploreBps = 1500, floor = 1500) {
  const base = journeyPolicy('contextual')
  return schema.parse({
    ...base,
    actions: base.actions.filter((a) => ids.includes(a.id)),
    features: base.features.filter((f) => f.name !== 'in_app_allowed'),
    revenue: {
      capCents: 10000,
      costs: [
        { action: 'webhook', channelCents: 10, couponCents: 400, giftCents: 5, giftOn: 'contact' },
      ],
      payGuard: {
        referenceBps: floor,
        maxDropBps: 0,
        autoCorrect: true,
        maxCorrectionLossBps: 2000,
        adaptiveCorrectionLimit: true,
      },
      uplift: { minSamples: 50, exploreBps },
    },
  })
}
const p = policy()
const input = example(p)
function arm(action: string, pay: number, amount: number, n = 10000, candidates = ids): Observation[] {
  const features = {
    ...input,
    webhook_allowed: candidates.includes('webhook'),
    email_allowed: candidates.includes('email'),
  }
  return [0, 1].map((paid) => ({
    action,
    features,
    fold: false,
    weight: Math.round(n * (paid ? pay : 1 - pay)),
    value: (paid * amount) / 10000,
    ...(action === 'webhook' && { paidCosts: { couponCents: 200 } }),
    uplift: { action, candidates, probability: 1 / candidates.length, exploring: true },
  }))
}
const sample = [
  ...arm('webhook', 0.2, 2000),
  ...arm('email', 0.1, 7000),
  ...arm('no_action', 0.05, 4000),
]
const model = (rows = sample, config: Policy = p) => ({ id: 'M1', ...fitModel(config, rows) })
const fitted = model()
const correction: PayCorrection = {
  n: 1000,
  paid: 120,
  floor: 0.15,
  coverage: 1,
  through: 100,
  expires: 200,
  latestRate: 0.12,
  latestFloor: 0.15,
  status: 'tighten',
  adjustment: { mode: 'tighten', extra: 0.012, discounts: { webhook: 0.025 } },
}

test('absolute payment floor mixes the two positive net lifts and logs the marginal odds of each assignment', () => {
  const run = (roll: number, draw = 0) => {
    const coins = [roll, draw]
    return selectUplift(p, input, ids, fitted.uplift, () => coins.shift()!)
  }
  const e = run(0.9)
  const plan = e.payPlan!
  assert.equal(plan.netAction, 'email')
  assert.equal(plan.mix.length, 2)
  assert.equal(plan.floorRate, 0.15)
  assert.equal(plan.probeRate, 0.15)
  assert.equal(plan.infeasible, false)
  near(plan.planRate, 0.15 + Math.sqrt(0.16 / 10003))
  const high = (plan.planRate - 0.05 * (0.2 + 0.1 + 0.05) - 0.85 * 0.1) / 0.1
  const expected = [high + 0.05, 0.85 - high + 0.05, 0.05]
  for (const [index, id] of ids.entries()) {
    const explore = run(0.01, (index + 0.5) / 3)
    assert.equal(explore.action, id)
    assert.equal(explore.uplift?.exploring, true)
    near(explore.uplift!.probability, expected[index])
    if (index < 2) {
      const regular = run(index === 0 ? 0.999 : 0.151)
      assert.equal(regular.action, id)
      near(regular.uplift!.probability, expected[index])
    }
  }
  near(
    expected.reduce((a, b) => a + b),
    1,
  )
  const issued = choose(p, input, fitted, 42)
  assert.deepEqual(issued, choose(p, input, fitted, 42))
  assert.equal(reserveProbes(p, issued, 0.5), issued)
})

test('ranking uses each eligible control, and an unprofitable pay leader cannot re-enter through the floor', () => {
  const restricted = model([
    ...arm('webhook', 0.2, 3000, 10000, ['webhook', 'no_action']),
    ...arm('no_action', 0.19, 3000, 10000, ['webhook', 'no_action']),
    ...arm('email', 0.1, 4000, 10000, ['email', 'no_action']),
    ...arm('no_action', 0.01, 3000, 10000, ['email', 'no_action']),
  ])
  const config = policy(0)
  config.revenue!.payGuard = { maxDropBps: 0 }
  const e = choose(config, input, restricted, 123)
  assert.equal(e.action, 'email')
  const sms = e.scores.find((s) => s.id === 'webhook')!
  assert.ok(sms.netCents! > 400)
  assert.ok(sms.uplift!.effectCents! < 0)
  near(e.payPlan!.referenceRate, 0.2)
  near(e.payPlan!.planRate, 0.1)
  assert.ok(e.payPlan!.infeasible)
  const negative = choose(
    config,
    input,
    model([...arm('email', 0.2, 100), ...arm('webhook', 0.3, 100), ...arm('no_action', 0.1, 4000)]),
    51,
  )
  assert.equal(negative.action, 'no_action')
  assert.equal(negative.blocked, false)
  assert.ok(negative.payPlan!.infeasible)
})

test('guard cannot override high organic protection, insufficient evidence, cold start or hard vetoes', () => {
  const config = policy(0, 6000)
  config.revenue!.uplift!.adaptive = true
  const small = model([
    ...arm('no_action', 0.4, 2000),
    ...arm('email', 0.401, 2000),
    ...arm('webhook', 0.9, 5000, 10),
  ])
  const decision = choose(config, input, small, 42)
  assert.ok(decision.scores.find((s) => s.id === 'email')?.uplift?.guarded)
  assert.equal(decision.action, 'no_action')
  assert.ok(decision.payPlan?.infeasible && decision.payPlan.partial)
  const cold = choose(config, input, model([]), 42)
  assert.equal(cold.action, 'no_action')
  assert.equal(cold.payPlan, undefined)
  const blocked = choose(p, { ...input, email_allowed: false, webhook_allowed: false }, fitted, 42)
  assert.ok(blocked.blocked && !blocked.payPlan && !blocked.uplift)
})

test('low overlap weights the entire context and preserves support for randomized controls', () => {
  const config = policy(150)
  const history = [
    ...arm('webhook', 0.2, 2000, 200),
    ...arm('email', 0.1, 7000, 200),
    ...arm('no_action', 0.05, 4000, 200),
  ]
  const recent = [...arm('webhook', 0, 0, 1), ...arm('email', 0, 0, 198), ...arm('no_action', 0, 0, 1)]
  for (const row of recent) {
    row.uplift!.actualExploreRate = 0.015
    row.uplift!.probability = row.action === 'email' ? 0.99 : 0.005
  }
  const rows = [...history, ...recent]
  const decision = choose(config, input, model(rows, config), 15)
  const email = decision.scores.find((s) => s.id === 'email')!
  // All three arms have 600 units of historical IPW mass and 20 new
  // units. Clipping only rare draws would give 200 new units to email.
  near(email.payRate!, 60 / 620)
  near(email.uplift!.controlN, 620 ** 2 / (200 * 9 + 20 ** 2))
  assert.ok(decision.payPlan && !decision.payPlan.partial)
  const plain = policy(150)
  delete plain.revenue!.payGuard
  const raw = choose(plain, input, model(rows, plain), 15)
  near(raw.scores[0].uplift!.controlN, 800 ** 2 / (200 * 9 + 200 ** 2))
  assert.equal(raw.action, 'no_action')
})

test('zero exploration pay splits settle without training and full exploration remains uniform', () => {
  const off = choose(policy(0), input, fitted, 20)
  assert.equal(off.payPlan!.mix.length, 2)
  assert.ok(off.uplift!.probability < 1)
  assert.equal(validAssignment(off.uplift!, off.action), false)
  assert.deepEqual(
    model([{ action: off.action, fold: true, features: input, value: 1, uplift: off.uplift }]).uplift,
    {},
  )
  const all = choose(policy(10000), input, fitted, 20)
  assert.deepEqual(all.payPlan!.mix, [])
  assert.equal(all.payPlan!.probeRate, 1)
  near(all.payPlan!.planRate, 0.35 / 3)
  near(all.uplift!.probability, 1 / 3)
  assert.equal(validAssignment(all.uplift!, all.action), true)
})

test('V2.0.9 discounts reprice actual coupon redemptions, keep contact fees, enforce the ceiling and expire', () => {
  const snapshot = { ...fitted, payCorrection: correction }
  const e = choose(p, input, snapshot, 42, undefined, undefined, 199)
  const limit = e.payPlan!.lossLimit!
  const webhook = e.scores.find((s) => s.id === 'webhook')!
  near(webhook.correctionNetCents!, 0.175 * (2000 - 200) - 15)
  assert.equal(limit.adaptive!.ceilingBps, 2000)
  assert.ok(limit.planNetCents + 1e-8 >= limit.minimumNetCents)
  const config = policy()
  config.revenue!.payGuard!.maxCorrectionLossBps = 0
  const held = choose(config, input, snapshot, 42, undefined, undefined, 199).payPlan!
  assert.equal(held.lossLimit!.status, 'reduced')
  assert.ok(held.infeasible)
  near(held.lossLimit!.baselineNetCents, held.lossLimit!.planNetCents)
  assert.deepEqual(
    choose(p, input, snapshot, 42, undefined, undefined, 200),
    choose(p, input, fitted, 42),
  )
})

test('nonuniform causal exploration is priced into the payment target and the correction plan', () => {
  const config = policy(2000)
  config.features.push({ name: 'visits', type: 'number', values: [], max: 5, required: true })
  Object.assign(config.revenue!.uplift!, { adaptive: true, autoSegment: true, individual: true })
  const facts = { ...input, visits: 2 }
  const m = model(
    sample.map((r) => ({ ...r, features: facts })),
    schema.parse(config),
  )
  const e = choose(config, facts, { ...m, payCorrection: correction }, 25)
  const a = e.uplift!,
    plan = e.payPlan!
  assert.ok(a.explorationShares!.email > a.explorationShares!.webhook)
  const probability = (s: Score) =>
    plan.probeRate * a.explorationShares![s.id] +
    (1 - plan.probeRate) * (plan.mix.find((x) => x.id === s.id)?.share ?? 0)
  near(
    e.scores.reduce((v, s) => v + probability(s), 0),
    1,
  )
  near(a.probability, probability(e.scores.find((s) => s.id === e.action)!))
  near(
    e.scores.reduce(
      (v, s) => v + probability(s) * (s.payRate! - (correction.adjustment!.discounts[s.id] ?? 0)),
      0,
    ),
    plan.planRate,
  )
  near(
    e.scores.reduce((v, s) => v + probability(s) * (s.correctionNetCents ?? s.netCents!), 0),
    plan.lossLimit!.planNetCents,
  )
})
