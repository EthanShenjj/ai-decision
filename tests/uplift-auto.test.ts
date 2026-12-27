import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, type Evaluation, type Policy } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { journeyPolicy } from '../lib/paths'
import { selectUplift } from '../lib/uplift'

const base = journeyPolicy('contextual')
const paths = ['webhook', 'email', 'no_action']
const config = {
  ...base,
  actions: base.actions.filter((a) => paths.includes(a.id)),
  features: [
    ...base.features.filter((f) => f.name !== 'in_app_allowed'),
    { name: 'interest', type: 'number', required: true, max: 100, values: [] },
  ],
}
function policy(exploreBps = 0, autoSegment = true) {
  return schema.parse({
    ...config,
    revenue: {
      capCents: 10000,
      costs: [],
      uplift: {
        exploreBps,
        minSamples: 5,
        adaptive: true,
        individual: true,
        ...(autoSegment && { autoSegment }),
      },
    },
  })
}
const p = policy()
const facts = (interest: number, segment = 'A') => ({
  interest,
  segment,
  email_allowed: true,
  webhook_allowed: true,
})

test('a reproducible moderate response passes review but not the strict gate on the same history', () => {
  const next = schema.parse({
    ...p,
    revenue: { ...p.revenue, uplift: { ...p.revenue!.uplift, recover: true } },
  })
  const logs: Observation[] = []
  const candidates = ['email', 'no_action']
  // Within each half, 400 assignments per action and 25% paid.
  // Email nets 400 cents more at low interest and 400 less at high interest.
  for (const fold of [true, false])
    for (const interest of [0, 100])
      for (const action of candidates) {
        const ticket = action === 'no_action' ? 5400 : interest === 0 ? 7000 : 3800
        for (const paid of [true, false])
          logs.push({
            action,
            fold,
            features: { ...facts(interest), webhook_allowed: false },
            value: paid ? ticket / 10000 : 0,
            weight: paid ? 50 : 150,
            uplift: { action, probability: 0.5, exploring: true, candidates },
          })
      }
  const trained = { ...fitModel(next, logs), id: 'review' }
  const member = { ...facts(0), webhook_allowed: false }
  const decision = choose(next, member, trained, 100)
  assert.deepEqual(decision.uplift?.segmentGate?.recovered, { action: 'email', feature: 'interest' })
  assert.equal(decision.action, 'email')
  assert.equal(choose(next, { ...member, interest: 100 }, trained, 100).action, 'no_action')
  const previous = choose(p, member, trained, 100)
  assert.equal(previous.action, 'no_action')
  assert.equal(previous.uplift?.segmentGate?.enabled, false)
  assert.deepEqual(
    previous.uplift?.segmentGate,
    choose(p, member, { ...fitModel(p, logs), id: 'old' }, 100).uplift?.segmentGate,
  )
})

// Independent observations in both folds, with exact 1:1:2 assignment counts.
// Email loses to no contact on average, but wins by 2800 cents at low interest.
function cohort(kind: 'strong' | 'reverse' | 'organic' | 'cost', segment = 'A') {
  const rows: Observation[] = []
  for (const fold of [false, true]) {
    for (const interest of [0, 100]) {
      for (let i = 0; i < 1000; i++) {
        const action = paths[i % 4] ?? 'no_action'
        const probability = action === 'no_action' ? 0.5 : 0.25
        const favored = (interest === 0) !== (fold && kind === 'reverse')
        const organic = kind === 'organic' ? 2500 + 45 * interest : 5000
        let email = favored ? 7800 : 1200
        if (kind === 'organic') email = organic + 800
        if (kind === 'cost') email = 6200
        const gross = action === 'webhook' ? 500 : action === 'email' ? email : organic
        const noise = (i % 8 < 4 ? 1 : -1) * (kind === 'organic' && action !== 'webhook' ? 1600 : 100)
        rows.push({
          fold,
          action,
          features: facts(interest, segment),
          value: (gross + noise) / 10000,
          ...(kind === 'cost' &&
            action === 'email' && { paidCosts: { couponCents: favored ? 200 : 4200 } }),
          uplift: { action, probability, candidates: paths, exploring: action !== 'no_action' },
        })
      }
    }
  }
  return rows
}
const model = (rows: Observation[], config: Policy = p) => ({ id: 'M001', ...fitModel(config, rows) })
const strong = cohort('strong')
const trained = model(strong)
function gate(e: Evaluation) {
  const g = e.uplift?.segmentGate
  assert.ok(g)
  return g
}
function close(actual: number | undefined, expected: number) {
  assert.ok(
    actual != null && Math.abs(actual - expected) < 1e-6,
    'expected ' + expected + ', got ' + actual,
  )
}

test('auto selection needs adaptive protection and individual effects, and can reuse legacy assignments', () => {
  for (const flag of ['adaptive', 'individual']) {
    const uplift = { ...p.revenue!.uplift!, [flag]: false }
    const features =
      flag === 'individual' ? config.features.filter((f) => f.type !== 'number') : config.features
    assert.ok(!schema.safeParse({ ...config, features, revenue: { ...p.revenue, uplift } }).success)
  }
  const legacy = policy(0, false)
  assert.ok(compatible(legacy, p))
  const old = model(strong, legacy)
  assert.equal(choose(legacy, facts(0), old, 1).action, 'email')
  const beforeRefit = choose(p, facts(0), old, 1)
  assert.equal(beforeRefit.action, 'no_action')
  assert.equal(gate(beforeRefit).reason, 'insufficient')
  assert.equal(choose(p, facts(0), trained, 1).action, 'email')
})

test('two-fold gain is per member, propensity-corrected and local to the segment', () => {
  const both = model([...strong, ...cohort('organic', 'B')])
  const low = choose(p, facts(0), both, 1),
    high = choose(p, facts(100), both, 1)
  const gain = gate(low)
  assert.deepEqual(gate(high), gain)
  assert.equal(gain.enabled, true)
  assert.equal(gain.reason, 'gain')
  assert.equal(gain.n, strong.length)
  assert.equal(gain.changed, strong.length / 2)
  close(gain.gainCents, 1400)
  assert.ok(gain.lowerCents != null && gain.lowerCents > 0 && gain.lowerCents <= gain.gainCents)
  assert.equal(low.action, 'email')
  assert.equal(high.action, 'no_action')
  // A noisy organic spending gradient in B does not justify switching channels.
  for (const x of [0, 100]) {
    const organic = choose(p, facts(x, 'B'), both, 1)
    assert.equal(gate(organic).enabled, false)
    assert.equal(gate(organic).reason, 'no_gain')
    assert.equal(gate(organic).changed, 0)
    assert.equal(organic.action, 'email')
  }
})

test('a reversed response in the other fold records losses, not in-sample profits', () => {
  const result = choose(p, facts(0), model(cohort('reverse')), 1)
  const g = gate(result)
  assert.equal(g.reason, 'no_gain')
  assert.equal(g.enabled, false)
  assert.equal(g.changed, strong.length / 2)
  close(g.gainCents, -1900)
  assert.ok(g.lowerCents != null && g.lowerCents < 0)
  assert.equal(result.action, 'no_action')
})

test('positive aggregate gain is insufficient if only one held-out fold benefits', () => {
  // One model always selects email. Only its counterpart learns a change.
  const mixed = strong.map((row) => (row.fold && row.action === 'email' ? { ...row, value: 0.54 } : row))
  const decision = choose(p, facts(0), model(mixed), 1)
  const g = gate(decision)
  close(g.gainCents, 100)
  assert.ok(g.lowerCents != null && g.lowerCents > 0)
  assert.equal(g.enabled, false)
  assert.equal(g.reason, 'no_gain')
  assert.equal(decision.action, 'no_action')
})

test('one fold cannot validate itself, even with deterministic logs in the other fold', () => {
  const single = strong.filter((row) => !row.fold)
  const deterministic = single.map((row) => ({
    ...row,
    fold: true,
    uplift: { ...row.uplift!, probability: 1 },
  }))
  for (const rows of [single, [...single, ...deterministic], [...single, ...strong.slice(-80)]]) {
    const decision = choose(p, facts(0), model(rows), 1)
    assert.equal(gate(decision).reason, 'insufficient')
    assert.equal(gate(decision).enabled, false)
    assert.equal(decision.action, 'no_action')
  }
})

test('held-out gains include actual coupon costs, even with identical gross payments across interests', () => {
  const m = model(cohort('cost'))
  const low = choose(p, facts(0), m, 1)
  assert.equal(low.action, 'email')
  assert.equal(choose(p, facts(100), m, 1).action, 'no_action')
  // At low interest the realized net is 6200 - 200 vs 5000. Only half switch.
  close(gate(low).gainCents, 500)
})

test('eligibility binds during validation and serving, including exploration', () => {
  const denied = { ...facts(0), email_allowed: false }
  const candidates = ['webhook', 'no_action']
  const restricted = strong.map((row, i) => {
    const action = candidates[i % 2]
    return {
      ...row,
      action,
      features: denied,
      value: action === 'webhook' ? 0.05 : 0.5,
      uplift: { action, probability: 0.5, candidates, exploring: true },
    }
  })
  const decision = choose(policy(2000), denied, model([...strong, ...restricted]), 1)
  // The second half cannot switch to email, regardless of its numeric features.
  close(gate(decision).gainCents, 700)
  assert.equal(gate(decision).changed, strong.length / 2)
  assert.ok(decision.excluded.email)
  assert.deepEqual(decision.uplift!.candidates, candidates)
  assert.deepEqual(Object.keys(decision.uplift!.explorationShares!).sort(), [...candidates].sort())
  assert.equal(decision.action, 'no_action')
  assert.equal(choose(p, { ...denied, webhook_allowed: false }, trained, 1).blocked, true)
  const invalid = { ...strong[0], features: denied }
  assert.throws(() => model([invalid]), /TRAINING_INVALID/)
})

test('cold start and full exploration remain uniform, zero exploration stays greedy', () => {
  for (const [bps, snapshot] of [
    [2000, model([])],
    [10000, trained],
    [0, trained],
  ] as const) {
    const decision = choose(policy(bps), facts(0), snapshot, 1)
    const a = decision.uplift!
    const rate = bps / 10000
    const best = bps === 2000 ? 'no_action' : 'email'
    close(a.actualExploreRate, rate)
    close(a.probability, rate / paths.length + (decision.action === best ? 1 - rate : 0))
    assert.equal(a.exploring, bps === 10000)
    if (!a.exploring) assert.equal(decision.action, best)
    if (a.explorationShares && rate > 0)
      for (const id of paths) close(a.explorationShares[id], 1 / paths.length)
  }
})

test('decay starts strictly after twice the minimum support and uses the weakest eligible action', () => {
  const live = policy(2000)
  const rate = (rows: Observation[]) => choose(live, facts(0), model(rows), 1).uplift!.actualExploreRate
  close(rate(strong.slice(0, 40)), 0.2) // 10 assignments per treatment
  close(rate(strong.slice(0, 80)), 0.05) // 20 per treatment, 1/4 of configured exploration
  // More rows, but the same effective count of 10 for webhook.
  close(rate(strong.filter((r, i) => r.action !== 'webhook' || i < 40)), 0.2)
})

test('mature exploration discounts losses and logs each branch with its marginal probability', () => {
  const live = policy(2000)
  const greedy = choose(live, facts(0), trained, 1).uplift!
  const shares = greedy.explorationShares
  assert.ok(shares)
  const rate = 0.2 * 0.02
  close(greedy.actualExploreRate, rate)
  assert.equal(greedy.exploring, false)
  assert.equal(greedy.action, 'email')
  close(greedy.probability, 1 - rate + rate * shares.email)
  assert.deepEqual(Object.keys(shares).sort(), [...paths].sort())
  assert.ok(paths.every((id) => shares[id] > 0))
  assert.ok(shares.webhook < shares.email)
  close(
    Object.values(shares).reduce((a, b) => a + b, 0),
    1,
  )
  // Sweep the conditional exploration draw, independent of the low branch rate.
  const counts: Record<string, number> = {}
  const steps = 1000
  for (let i = 0; i < steps; i++) {
    let draw = 0
    const result = selectUplift(live, facts(0), paths, trained.uplift, () =>
      draw++ === 0 ? 0 : (i + 0.5) / steps,
    )
    const a = result.uplift!
    assert.ok(a.exploring)
    assert.equal(a.action, result.action)
    close(a.probability, rate * shares[a.action] + (a.action === greedy.action ? 1 - rate : 0))
    counts[a.action] = (counts[a.action] ?? 0) + 1
  }
  for (const id of paths) assert.ok(Math.abs(counts[id] - steps * shares[id]) <= 1)
})
