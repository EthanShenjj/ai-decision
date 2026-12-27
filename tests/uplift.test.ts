import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, schema, type Policy } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { journeyPolicy } from '../lib/paths'

function policy(exploreBps = 0, minSamples = 1) {
  return schema.parse({
    ...journeyPolicy('contextual'),
    revenue: { capCents: 10000, costs: [], uplift: { exploreBps, minSamples } },
  })
}
const p = policy()
const f = example(p)
const actions = ['email', 'no_action']
function row(
  action: string,
  cents: number,
  probability = 0.5,
  weight = 1,
  candidates = actions,
): Observation {
  return {
    action,
    weight,
    value: cents / 10000,
    fold: false,
    features: {
      ...f,
      webhook_allowed: candidates.includes('webhook'),
      email_allowed: candidates.includes('email'),
      in_app_allowed: false,
    },
    uplift: { action, candidates, probability, exploring: true },
  }
}
function model(samples: Observation[], config: Policy = p) {
  return { id: 'M001', ...fitModel(config, samples) }
}

const emailOnly = { ...f, webhook_allowed: false, in_app_allowed: false }
function adaptivePolicy(exploreBps = 0, minSamples = 1) {
  const config = policy(exploreBps, minSamples)
  config.revenue!.uplift!.adaptive = true
  return schema.parse(config)
}
function cohort(control: number, treated: number, controlProbability = 0.5) {
  return [
    row('email', 4000, 1 - controlProbability, treated),
    row('email', 0, 1 - controlProbability, 100 - treated),
    row('no_action', 4000, controlProbability, control),
    row('no_action', 0, controlProbability, 100 - control),
  ]
}
function expand(rows: Observation[]) {
  return rows.flatMap((r) => Array.from({ length: r.weight! }, () => ({ ...r, weight: 1 })))
}
function close(actual: number | null | undefined, expected: number) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`)
}

test('only compare against controls eligible for each treatment, even when that reverses gross ranking', () => {
  // Email customers pay more with no treatment. The webhook has an actual gain.
  const both = ['webhook', 'no_action']
  const m = model([
    row('email', 6000),
    row('no_action', 7000),
    row('webhook', 2000, 0.5, 10, both),
    row('no_action', 1000, 0.5, 10, both),
  ])
  const result = choose(p, f, m, 1)
  assert.equal(result.action, 'webhook')
  assert.deepEqual(result.scores.find((s) => s.id === 'email')?.uplift, {
    treatedN: 1,
    controlN: 1,
    controlNetCents: 7000,
    effectCents: -1000,
  })
  assert.equal(result.scores.find((s) => s.id === 'webhook')?.uplift?.effectCents, 1000)
  assert.equal(result.scores.find((s) => s.id === 'in_app')?.uplift?.effectCents, null)
  assert.equal(choose(p, { ...f, webhook_allowed: false }, m, 1).action, 'no_action')
  assert.equal(choose(p, { ...f, segment: 'B' }, m, 1).action, 'no_action')
})

test('inverse propensity weights correct allocation bias and use effective counts, including compressed samples', () => {
  // In a high-value cohort 90% receive email. In a low-value cohort only
  // 10% do. Raw means 8200 vs 1800 greatly overstate the true zero effect.
  const rows = [
    row('email', 9000, 0.9, 9),
    row('no_action', 9000, 0.1),
    row('email', 1000, 0.1),
    row('no_action', 1000, 0.9, 9),
  ]
  const m = model(rows)
  const result = choose(p, f, m, 123)
  const u = result.scores.find((s) => s.id === 'email')!.uplift!
  assert.ok(Math.abs(u.effectCents!) < 1e-8)
  assert.equal(result.action, 'no_action')
  assert.equal(u.controlNetCents, 5000)
  assert.ok(Math.abs(u.treatedN - 3.6) < 1e-8 && Math.abs(u.controlN - 3.6) < 1e-8)
  const sparse = choose(policy(0, 4), f, m, 123)
  assert.equal(sparse.scores.find((s) => s.id === 'email')?.uplift?.effectCents, null)
  const expanded = model(expand(rows))
  const full = choose(p, f, expanded, 123)
  assert.ok(Math.abs(full.scores.find((s) => s.id === 'email')!.uplift!.treatedN - u.treatedN) < 1e-8)
  assert.equal(full.action, result.action)
})

test('adaptive protection starts at 30% organic purchases and only blocks weak gains', () => {
  const config = adaptivePolicy()
  const weak = model(cohort(30, 31))
  assert.ok(compatible(p, config))
  assert.equal(choose(p, emailOnly, weak, 42).action, 'email')
  for (const [control, treated, guarded] of [
    [29, 30, false],
    [30, 31, true],
    [45, 46, true],
    [45, 75, false],
  ] as const) {
    const e = choose(config, emailOnly, model(cohort(control, treated)), 42)
    const score = e.scores.find((s) => s.id === 'email')!
    const u = score.uplift!
    close(u.controlRate, control / 100)
    close(u.effectCents, 40 * (treated - control))
    assert.equal(u.guarded, guarded)
    assert.equal(e.action, guarded ? 'no_action' : 'email')
    if (control < 30) assert.equal(u.marginCents, 0)
    else assert.equal(u.effectCents! <= u.marginCents!, guarded)
  }
})

test('30% organic threshold is stable for individual logs and compressed propensity weights', () => {
  const rows = cohort(30, 31, 0.95)
  for (const samples of [rows, expand(rows)]) {
    const e = choose(adaptivePolicy(), emailOnly, model(samples), 1)
    const u = e.scores.find((s) => s.id === 'email')!.uplift!
    close(u.controlRate, 0.3)
    close(u.effectCents, 40)
    assert.equal(u.guarded, true)
    assert.equal(e.action, 'no_action')
  }
})

test('a high organic rate needs both second moments and more than one effective observation', () => {
  const config = adaptivePolicy()
  const legacy = model(cohort(45, 75))
  for (const pair of Object.values(legacy.uplift!)) delete pair.email.control.moments
  const one = model([row('email', 9000), row('no_action', 1000)])
  for (const snapshot of [legacy, one]) {
    const e = choose(config, emailOnly, snapshot, 1)
    const u = e.scores.find((s) => s.id === 'email')!.uplift!
    assert.ok(u.effectCents! > 0)
    assert.equal(u.marginCents, null)
    assert.equal(u.guarded, true)
    assert.equal(e.action, 'no_action')
    assert.equal(choose(p, emailOnly, snapshot, 1).action, 'email')
  }
})

test('adaptive margin uses squared inverse weights around the net mean and realized payer costs', () => {
  const config = adaptivePolicy()
  config.revenue!.costs = [{ action: 'email', channelCents: 20, couponCents: 500, giftCents: 800 }]
  const rows = [
    { ...row('email', 9000, 0.25, 2), paidCosts: { couponCents: 400, giftCents: 0 } },
    { ...row('email', 6000, 0.5, 3), paidCosts: { couponCents: 0, giftCents: 600 } },
    row('email', 0, 0.5, 2),
    row('no_action', 5000, 0.5, 2),
    row('no_action', 0, 0.25, 2),
  ]
  // Direct weighted residuals independent of the incremental moment updates.
  const treated = (8 * 8580 + 6 * 5380 - 4 * 20) / 18
  const control = (4 * 5000) / 12
  const treatedN = 18 ** 2 / 52,
    controlN = 12 ** 2 / 40
  const vt =
    (32 * (8580 - treated) ** 2 + 12 * (5380 - treated) ** 2 + 8 * (-20 - treated) ** 2) /
    52 /
    (treatedN - 1)
  const vc = (8 * (5000 - control) ** 2 + 32 * control ** 2) / 40 / (controlN - 1)
  for (const samples of [rows, expand(rows).reverse()]) {
    const e = choose(config, emailOnly, model(samples, config), 42)
    const score = e.scores.find((s) => s.id === 'email')!
    const u = score.uplift!
    close(score.expectedCosts?.totalCents, 20 + (8 * 400 + 6 * 600) / 18)
    close(score.netCents, treated)
    close(u.controlRate, 1 / 3)
    close(u.effectCents, treated - control)
    close(u.treatedN, treatedN)
    close(u.controlN, controlN)
    close(u.marginCents, 1.645 * Math.sqrt(vt + vc))
  }
})

test('adaptive exploration follows the weakest eligible arm, with a floor and fixed extremes', () => {
  const config = adaptivePolicy(2000, 10)
  const trained = (n: number) => model([row('email', 5000, 0.5, n), row('no_action', 2000, 0.5, n)])
  const mature = trained(10000)
  const rate = (m: ReturnType<typeof model>, c = config, features = emailOnly) =>
    choose(c, features, m, 1).uplift!.actualExploreRate
  close(rate(model([])), 0.2)
  close(rate(trained(20)), 0.2)
  close(rate(trained(40)), 0.1)
  close(rate(mature), 0.02)
  close(rate(mature, config, { ...emailOnly, webhook_allowed: true }), 0.2)
  close(rate(mature, adaptivePolicy(0, 10)), 0)
  close(rate(mature, adaptivePolicy(10000, 10)), 1)
  const fixed = choose(policy(2000, 10), emailOnly, mature, 1)
  assert.equal(fixed.uplift?.actualExploreRate, undefined)
  close(fixed.uplift?.probability, 0.9)
})

test('exploration can sample protected channels and logs marginal odds for every assignment', () => {
  const config = adaptivePolicy(2000, 25)
  for (const [snapshot, best] of [
    [model(cohort(30, 31)), 'no_action'],
    [model(cohort(30, 75)), 'email'],
  ] as const) {
    const seen = new Set<string>()
    for (let seed = 0; seed < 200; seed++) {
      const e = choose(config, emailOnly, snapshot, seed)
      const a = e.uplift!
      close(a.actualExploreRate, 0.1)
      close(a.probability, e.action === best ? 0.95 : 0.05)
      assert.equal(a.action, e.action)
      if (!a.exploring) assert.equal(e.action, best)
      seen.add(String(a.exploring) + e.action)
    }
    assert.deepEqual(seen, new Set(['trueemail', 'trueno_action', 'false' + best]))
  }
})

test('exploration uses the entire eligible set and logs the marginal propensity on every branch', () => {
  const m = model([row('email', 5000), row('no_action', 3000)])
  const config = policy(2000)
  const facts = { ...f, webhook_allowed: false, in_app_allowed: false }
  const seen = new Set<string>()
  for (let seed = 0; seed < 200; seed++) {
    const result = choose(config, facts, m, seed)
    assert.deepEqual(choose(config, facts, m, seed), result)
    const a = result.uplift!
    seen.add(String(a.exploring) + a.action)
    assert.deepEqual(a.candidates, actions)
    assert.equal(a.action, result.action)
    assert.equal(a.probability, a.action === 'email' ? 0.9 : 0.1)
  }
  assert.deepEqual(seen, new Set(['trueemail', 'trueno_action', 'falseemail']))
  const blocked = choose(policy(10000), { ...facts, email_allowed: false }, m, 0)
  assert.ok(blocked.blocked && !blocked.uplift)
  const cold = choose(config, facts, model([]), 42)
  assert.equal(cold.action, 'no_action')
  assert.equal(cold.uplift!.probability, 0.9)
})

test('deterministic or unlogged outcomes cannot train, and inconsistent randomization logs fail closed', () => {
  const m = model([{ ...row('email', 9999), uplift: undefined }, row('no_action', 100, 1)])
  assert.deepEqual(m.uplift, {})
  assert.equal(choose(p, f, m, 42).action, 'no_action')
  for (const bad of [
    row('email', 100, 0),
    row('email', 100, 1.2),
    row('email', 100, 0.5, 1, ['email', 'webhook']),
    row('email', 100, 0.5, 1, ['no_action', 'email', 'email']),
    { ...row('email', 100), features: { ...f, email_allowed: false } },
    { ...row('email', 100), action: 'no_action' },
  ])
    assert.throws(() => model([bad]), /TRAINING_INVALID/)
})

test('causal selection requires a comparable window, a real no-contact arm and categorical groups', () => {
  const changed = (patch: object) => schema.safeParse({ ...p, ...patch }).success
  assert.ok(compatible(p, policy(500, 50)))
  assert.ok(changed({ revenue: { ...p.revenue, payGuard: { maxDropBps: 5 } } }))
  assert.ok(!compatible(p, { ...p, revenue: { capCents: 10000, costs: [] } }))
  for (const patch of [
    { algorithm: 'thompson' },
    { learning: 'recent' },
    { warmStart: {} },
    { actions: p.actions.map((a) => (a.id === 'email' ? { ...a, attributionFrom: 'sent' } : a)) },
    { actions: p.actions.map((a) => (a.id === 'email' ? { ...a, attributionHours: p.hours + 1 } : a)) },
    { features: p.features.map((f) => (f.name === 'segment' ? { ...f, type: 'number' } : f)) },
    { revenue: { ...p.revenue, costs: undefined } },
  ])
    assert.equal(changed(patch), false)
  assert.throws(() => policy(10001))
  assert.throws(() => policy(0, 0))
})
