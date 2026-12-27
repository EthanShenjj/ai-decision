import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, type Evaluation, type Policy, type Row } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { compatible } from '../lib/history'
import { finish, prepare } from '../lib/service'
import { payment, policy, setup } from './payment-fixture'

const interest = { name: 'interest', type: 'number' as const, max: 100, values: [], required: false }
const base = policy('contextual')
const p = schema.parse({
  ...base,
  features: [...base.features.filter((f) => f.name !== 'in_app_allowed'), interest],
  actions: base.actions.filter((a) => a.id !== 'in_app'),
  revenue: { capCents: 10000, costs: [], uplift: { exploreBps: 0, minSamples: 10, individual: true } },
})
const facts = (x?: number) => ({ segment: 'A', email_allowed: true, webhook_allowed: true, interest: x })
const paths = ['webhook', 'email', 'no_action']
const pair = ['email', 'no_action']
function sample(
  action: string,
  x: number | undefined,
  cents: number,
  weight: number,
  candidates = paths,
  probability = 1 / candidates.length,
): Observation {
  return {
    action,
    features: { ...facts(x), webhook_allowed: candidates.includes('webhook') },
    value: cents / 10000,
    weight,
    fold: false,
    uplift: { action, probability, candidates, exploring: true },
  }
}

// Both channels lose 600 cents on average. Their incremental effects move
// in opposite directions within the very same categorical stratum.
const crossed = [0, 25, 50, 75, 100].flatMap((x) =>
  [-100, 100].flatMap((noise) => [
    sample('email', x, 6900 - 60 * x + noise, 100),
    sample('webhook', x, 900 + 60 * x + noise, 100),
    sample('no_action', x, 4500 + noise, 100),
  ]),
)
function trained(rows: Observation[], config: Policy = p) {
  const m = { id: 'M001', ...fitModel(config, rows) }
  return (x?: number, extra?: Row) => choose(config, { ...facts(x), ...extra }, m, 42)
}
function estimate(e: Evaluation, action = 'email') {
  const u = e.scores.find((s) => s.id === action)?.uplift
  assert.ok(u)
  return u
}
function close(value: number | null, expected: number) {
  assert.ok(value != null && Math.abs(value - expected) < 1e-6, `expected ${expected}, got ${value}`)
}

test('individual uplift requires a categorical stratum and one to six numeric predictors', () => {
  const categorical = p.features.filter((f) => f.type !== 'number')
  const flags = categorical.filter((f) => f.eligibilityOnly)
  const numbers = Array.from({ length: 7 }, (_, i) => ({ ...interest, name: 'x' + i }))
  const accepts = (features: Policy['features']) => schema.safeParse({ ...p, features }).success
  assert.ok(!accepts(categorical))
  assert.ok(!accepts([...flags, interest]))
  assert.ok(!accepts([...categorical, ...numbers]))
  assert.ok(accepts([...categorical, ...numbers.slice(0, 6)]))
  assert.ok(accepts([...flags, { ...interest, name: 'member', type: 'bool' }, interest]))
  const old = { ...p, revenue: { ...p.revenue!, uplift: { exploreBps: 0, minSamples: 10 } } }
  assert.ok(!schema.safeParse(old).success)
  assert.ok(!compatible(p, schema.parse({ ...old, features: categorical })))
  const predict = trained(crossed)
  for (const invalid of [-1, 101, NaN, Infinity]) assert.throws(() => predict(invalid), /NUMBER_RANGE/)
})

test('within one stratum, different numeric values select different channels or no action', () => {
  const predict = trained(crossed)
  const low = predict(10),
    high = predict(90)
  assert.equal(low.action, 'email')
  assert.equal(high.action, 'webhook')
  assert.equal(predict(50).action, 'no_action')
  for (const e of [low, high]) {
    const u = estimate(e, e.action)
    const detail = u.individual
    assert.ok(detail && u.effectCents! > 0 && detail.adjustmentCents > 0)
    close(detail.baseCents, -600)
    close(u.effectCents, detail.baseCents + detail.adjustmentCents)
    assert.deepEqual(
      detail.contributions.map((c) => c.feature),
      ['interest'],
    )
    close(detail.contributions[0].cents, detail.adjustmentCents)
  }
  const excluded = predict(10, { email_allowed: false })
  assert.equal(excluded.action, 'no_action')
  assert.ok(excluded.excluded.email)
  assert.ok(!excluded.scores.some((s) => s.id === 'email'))
  const unseen = predict(10, { segment: 'B' })
  assert.equal(unseen.action, 'no_action')
  assert.equal(estimate(unseen).effectCents, null)
})

test('varying organic revenue and unequal assignment odds alone cannot create an uplift slope', () => {
  // High-interest members buy more even with no contact. They are also
  // assigned email three times as frequently as low-interest members.
  const rows = [0, 25, 50, 75, 100].flatMap((x) => {
    const odds = 0.25 + x / 200
    const natural = 1000 + 80 * x
    return [
      sample('email', x, natural, 400 * odds, pair, odds),
      sample('no_action', x, natural, 400 * (1 - odds), pair, 1 - odds),
    ]
  })
  const predict = trained(rows)
  for (const x of [0, 10, 90, 100]) {
    const e = predict(x, { webhook_allowed: false })
    close(estimate(e).effectCents, 0)
    assert.equal(e.action, 'no_action')
  }
})

test('personalization uses realized costs and excludes controls ineligible for this channel', () => {
  const rows = [0, 25, 50, 75, 100].flatMap((x) => [
    { ...sample('email', x, 6000, 400, pair), paidCosts: { couponCents: 40 * x } },
    sample('no_action', x, 5000, 400, pair),
    sample('no_action', x, 9000 - x * 80, 1000, ['webhook', 'no_action']),
  ])
  const predict = trained(rows)
  const low = predict(5, { webhook_allowed: false })
  const high = predict(95, { webhook_allowed: false })
  assert.equal(low.action, 'email')
  assert.equal(high.action, 'no_action')
  close(estimate(low).individual!.baseCents, -1000)
  assert.ok(estimate(high).effectCents! < 0)
})

test('sparse, missing and constant predictors retain the categorical estimate', () => {
  const sparse = crossed.map((r) => ({ ...r, weight: 2 }))
  const constant = (x?: number) => crossed.map((r) => ({ ...r, features: facts(x) }))
  const missing = trained(crossed)()
  for (const e of [missing, trained(sparse)(10), trained(constant(30))(10), trained(constant())(90)]) {
    assert.equal(e.action, 'no_action')
    close(estimate(e).effectCents, -600)
    close(estimate(e).individual?.adjustmentCents ?? 0, 0)
  }
  const underMinimum = trained(crossed.map((r) => ({ ...r, weight: 1 })).slice(0, 6))(10)
  assert.equal(estimate(underMinimum).effectCents, null)
})

test('a weak noisy trend or a value outside observed support cannot justify targeting', () => {
  const noisy = [0, 50, 100].flatMap((x) =>
    [-3500, 3500].flatMap((noise) => [
      sample('email', x, 4500 + noise + x - 50, 100, pair),
      sample('no_action', x, 4500 + noise, 100, pair),
    ]),
  )
  const weak = trained(noisy)(100, { webhook_allowed: false })
  close(estimate(weak).effectCents, 0)
  assert.equal(weak.action, 'no_action')
  // The policy permits 0–100. Both arms have only observed values from 20 to 80.
  const predict = trained(
    crossed.map((r) => ({ ...r, features: facts(20 + 0.6 * Number(r.features.interest)) })),
  )
  assert.equal(predict(25).action, 'email')
  const outside = predict(5)
  close(estimate(outside).effectCents, -600)
  assert.equal(outside.action, 'no_action')
})

test('two numerical predictors contribute jointly and respect adaptive protection', () => {
  const config = schema.parse({
    ...p,
    features: [...p.features, { ...interest, name: 'days' }],
    revenue: { ...p.revenue, uplift: { ...p.revenue!.uplift, adaptive: true } },
  })
  const rows: Observation[] = []
  for (const x of [0, 50, 100])
    for (const days of [0, 50, 100]) {
      const amount = 4500 + 30 * (x - 50) - 20 * (days - 50)
      for (const r of [sample('email', x, amount, 200, pair), sample('no_action', x, 4600, 200, pair)])
        rows.push({ ...r, features: { ...r.features, days } })
    }
  const predict = trained(rows, config)
  const strong = predict(90, { days: 10, webhook_allowed: false })
  assert.equal(strong.action, 'email')
  const u = estimate(strong)
  assert.equal(u.guarded, false)
  const terms = u.individual!.contributions
  assert.deepEqual(terms.map((t) => t.feature).sort(), ['days', 'interest'])
  close(u.effectCents, -100 + terms.reduce((sum, t) => sum + t.cents, 0))
  assert.equal(predict(10, { days: 90, webhook_allowed: false }).action, 'no_action')
  // Missing one predictor falls back to the shared estimate, never partial attribution.
  close(estimate(predict(90, { webhook_allowed: false })).effectCents, -100)
})

test('compressed and expanded observations produce equivalent individual decisions', () => {
  const compact = trained(crossed)
  const expanded = trained(
    crossed.flatMap((r) => Array.from({ length: r.weight! }, () => ({ ...r, weight: 1 }))).reverse(),
  )
  for (const x of [5, 50, 95]) {
    const a = compact(x),
      b = expanded(x)
    assert.equal(b.action, a.action)
    for (const channel of ['webhook', 'email'])
      close(estimate(b, channel).effectCents, estimate(a, channel).effectCents!)
  }
})

test('a new round refits numeric treatment effects from logged decisions and isolates changed features', (t) => {
  const { s, time, feedback, launch } = setup(t)
  const trial = launch({
    ...p,
    revenue: { ...p.revenue!, uplift: { ...p.revenue!.uplift!, exploreBps: 10000 } },
  })
  const payments = []
  for (let i = 0; i < 360; i++) {
    const player = 'member' + i
    const x = i % 101
    const job = prepare(
      s,
      trial.id,
      {
        params: { run_id: trial.config.run },
        custom_params: { ...facts(x), webhook_allowed: false, player_key: player },
      },
      i + 1,
      'trial',
      false,
      { simulationSeed: i },
    )
    assert.equal(finish(s, job, 'accepted').error, undefined)
    const amount = job.d!.eval.action === 'email' ? 6900 - 60 * x : 4500
    payments.push(payment(player, 'order' + i, amount))
  }
  time(7)
  assert.deepEqual(feedback(trial, 'trial', payments).errors, [])
  const next = launch({ ...p, run: 'R02' })
  const inherited = s.model(next.id)
  assert.equal(inherited.inherited, payments.length)
  const predict = (x: number) =>
    choose(next.config, { ...facts(x), webhook_allowed: false }, inherited, 42)
  assert.equal(predict(10).action, 'email')
  assert.equal(predict(90).action, 'no_action')
  const changed = launch({
    ...p,
    run: 'R03',
    features: p.features.map((f) => (f.type === 'number' ? { ...f, max: 200 } : f)),
  })
  assert.equal(s.model(changed.id).n, 0)
})
