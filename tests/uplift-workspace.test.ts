import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, type Binding, type Decision, type Policy } from '../lib/domain'
import { settle } from '../lib/feedback'
import { bindBatch, precompute, webhook } from '../lib/service'
import { payment, policy, setup } from './payment-fixture'

function campaign(run: string, exploreBps?: number): Policy {
  const p = policy('contextual')
  return {
    ...p,
    run,
    actions: p.actions.filter((a) => a.id === 'email' || a.id === 'no_action'),
    features: p.features.filter((f) => f.name === 'segment' || f.name === 'email_allowed'),
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 10, couponCents: 500 }],
      ...(exploreBps == null ? {} : { uplift: { exploreBps, minSamples: 1 } }),
    },
  }
}

function request(b: Binding, player: string, allowed = true, segment = 'A') {
  return {
    params: { run_id: b.config.run },
    custom_params: { ...example(b.config), player_key: player, email_allowed: allowed, segment },
  }
}

function estimate(d: Decision) {
  const e = d.eval.scores.find((s) => s.id === 'email')?.uplift
  assert.ok(e)
  return e
}

function checkCents(actual: number | null, expected: number) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`)
}

test('uplift uses mature randomized controls, excludes forced skips and reuses evidence with exploration off', async (t) => {
  const { launch, decide, feedback, read, s, time } = setup(t)
  const trial = launch(campaign('R01', 10000))
  decide(trial, 'treated')
  decide(trial, 'control', 'no_action')
  await webhook(s, trial.id, [request(trial, 'blocked', false)])
  assert.equal(read(trial, 'blocked').eval.blocked, true)
  for (const player of ['treated', 'control']) {
    const { eval: e } = read(trial, player)
    assert.equal(e.uplift?.exploring, true)
    assert.equal(e.uplift.probability, 0.5)
    assert.equal(e.uplift.action, e.action)
    assert.deepEqual([...e.uplift.candidates].sort(), ['email', 'no_action'])
    assert.equal(estimate(read(trial, player)).effectCents, null)
  }
  time(2)
  const orders = [
    { ...payment('treated', 'first', 3000), coupon_cost_cents: 100 },
    payment('control', 'natural', 2800),
    payment('blocked', 'ineligible', 9900),
  ]
  assert.deepEqual(feedback(trial, 'early', orders).errors, [])
  assert.equal(s.model(trial.id).n, 0)
  time(6)
  feedback(trial, 'complete', [])
  assert.equal(s.model(trial.id).n, 2)

  const frozen = launch(campaign('R02', 0))
  assert.equal(s.model(frozen.id).inherited, 2)
  await webhook(s, frozen.id, [request(frozen, 'new'), request(frozen, 'unseen', true, 'B')])
  const chosen = read(frozen, 'new')
  assert.equal(chosen.route, 'R02|email')
  assert.equal(chosen.eval.uplift?.exploring, false)
  assert.equal(chosen.eval.uplift.probability, 1)
  const effect = estimate(chosen)
  assert.equal(effect.treatedN, 1)
  assert.equal(effect.controlN, 1)
  checkCents(effect.controlNetCents, 2800)
  checkCents(effect.effectCents, 90) // 3000 - 100 actual coupon - 10 contact - 2800 natural
  assert.equal(read(frozen, 'unseen').eval.action, 'no_action')
  assert.equal(estimate(read(frozen, 'unseen')).effectCents, null)
  time(13)
  feedback(frozen, 'frozen', [payment('new', 'later', 9900, 7)])
  await webhook(s, frozen.id, [request(frozen, 'next')])
  assert.deepEqual(estimate(read(frozen, 'next')), effect)
})

test('a late subsidy correction can reverse uplift without rewriting past assignments', async (t) => {
  const { launch, decide, feedback, read, s, time } = setup(t)
  const trial = launch(campaign('R01', 10000))
  const treated = decide(trial, 'payer')
  decide(trial, 'hold', 'no_action')
  time(7)
  feedback(trial, 'initial', [
    { ...payment('payer', 'a', 3000), coupon_cost_cents: 100 },
    payment('hold', 'b', 2800),
  ])
  const frozen = launch(campaign('R02', 0))
  await webhook(s, frozen.id, [request(frozen, 'before')])
  const before = read(frozen, 'before')
  assert.equal(before.eval.action, 'email')
  feedback(trial, 'late', [{ ...payment('payer', 'c', 100), coupon_cost_cents: 300 }])
  assert.equal(read(trial, 'payer').conflict, true)
  assert.equal(s.model(frozen.id).n, 1)
  assert.equal(settle(s, treated.id), 1)
  assert.equal(settle(s), 0)
  assert.equal(s.model(frozen.id).n, 2)
  await webhook(s, frozen.id, [request(frozen, 'before'), request(frozen, 'after')])
  assert.deepEqual(read(frozen, 'before').eval, before.eval)
  const after = read(frozen, 'after')
  checkCents(estimate(after).effectCents, -110)
  assert.equal(after.route, 'R02|no_action')
})

test('enabling adaptive uplift refits legacy randomized logs with missing net moments', async (t) => {
  const { launch, decide, feedback, read, s, time } = setup(t)
  const trial = launch(campaign('R01', 10000))
  for (const player of ['e1', 'e2']) decide(trial, player)
  for (const player of ['c1', 'c2']) decide(trial, player, 'no_action')
  time(7)
  feedback(trial, 'first', [
    { ...payment('e1', 'order1', 3000), coupon_cost_cents: 100 },
    { ...payment('e2', 'order2', 3200), coupon_cost_cents: 100 },
    payment('c1', 'order3', 1400),
    payment('c2', 'order4', 1600),
  ])
  const decisions = s.all('decision', trial.id)
  const legacy = s.model(trial.id)
  for (const group of Object.values(legacy.uplift!))
    for (const pair of Object.values(group)) {
      delete pair.treated.moments
      delete pair.control.moments
    }
  s.put('model', legacy.id, legacy, trial.id)

  const config = campaign('R02', 0)
  config.revenue!.uplift!.adaptive = true
  const next = launch(config)
  assert.equal(s.model(next.id).inherited, 4)
  await webhook(s, next.id, [request(next, 'new')])
  const d = read(next, 'new')
  const u = estimate(d)
  // Net values (2890, 3090) vs (1400, 1600) have identical standard errors of 100 cents.
  checkCents(u.effectCents, 1490)
  checkCents(u.marginCents!, 1.645 * Math.sqrt(2 * 100 ** 2))
  assert.equal(u.guarded, false)
  assert.equal(d.eval.action, 'email')
  assert.equal(d.eval.uplift?.actualExploreRate, 0)
  assert.deepEqual(s.all('decision', trial.id), decisions)
})

test('ordinary historical assignments cannot seed a causal model', async (t) => {
  const { launch, decide, feedback, read, s, time } = setup(t)
  const legacy = launch(campaign('R01'))
  decide(legacy, 'legacy')
  decide(legacy, 'oldControl', 'no_action')
  time(7)
  feedback(legacy, 'legacy', [payment('legacy', 'old', 9900)])
  assert.equal(s.model(legacy.id).n, 2)
  const causal = launch(campaign('R02', 0))
  assert.equal(s.model(causal.id).n, 0)
  await webhook(s, causal.id, [request(causal, 'new')])
  const d = read(causal, 'new')
  assert.equal(d.eval.action, 'no_action')
  assert.equal(estimate(d).effectCents, null)
})

test('batch activation rechecks eligibility and contact limits for both treatment and control', async (t) => {
  const { launch, s, decide, read, time, feedback } = setup(t)
  const trial = launch({
    ...policy('contextual'),
    revenue: campaign('R01', 10000).revenue,
    mode: 'batch',
    rules: { audience: [], budgets: [], frequency: { max: 1, hours: 24 } },
  })
  // Persist a deterministic preview covering email, another channel and the control.
  const rows = Array.from({ length: 16 }, (_, i) => request(trial, 'batch' + i).custom_params)
  const batch = precompute(s, trial, rows, 'trial', true)
  s.put('batch', batch.id, batch, trial.id)
  bindBatch(s, trial, batch.id, trial.version)
  const players = ['email', 'in_app', 'no_action'].map((id) => {
    const row = batch.rows.find((r) => r.eval?.action === id)
    assert.ok(row)
    return row.player
  })
  for (const permission of [false, undefined]) {
    const requests = players.map((player) => ({
      params: { run_id: trial.config.run },
      custom_params: {
        player_key: player,
        in_app_allowed: true,
        webhook_allowed: true,
        ...(permission == null ? {} : { email_allowed: permission }),
      },
    }))
    const result = await webhook(s, trial.id, requests)
    assert.deepEqual(
      result.data.fail_list.map((r) => r.message),
      players.map(() => 'ACTION_INELIGIBLE'),
    )
    assert.equal(s.all('decision', trial.id).length, 0)
  }
  // Another campaign consumed the cross-campaign frequency allowance after precomputation.
  const other = launch({
    ...campaign('R02'),
    id: 'other',
    source: 'other',
    property: 'other_route',
  })
  for (const player of players) decide(other, player)
  const result = await webhook(
    s,
    trial.id,
    players.map((player) => request(trial, player)),
  )
  assert.deepEqual(result.data.fail_list, [])
  for (const player of players) {
    const d = read(trial, player)
    assert.equal(d.eval.action, 'no_action')
    assert.equal(d.eval.blocked, true)
  }
  time(7)
  feedback(trial, 'blocked', [])
  assert.equal(s.model(trial.id).n, 0)
})

test('a new round cannot overlap an open causal outcome window for either arm', async (t) => {
  const { launch, s, time, decide, feedback, read } = setup(t)
  const first = launch(campaign('R01', 10000))
  decide(first, 'contact')
  decide(first, 'control', 'no_action')
  time(2)
  const next = launch({ ...campaign('R02', 10000), population: 'journey_personal_R02' })
  const batch = ['control', 'contact'].map((player) => request(next, player))
  const early = await webhook(s, next.id, batch)
  assert.deepEqual(
    early.data.fail_list.map((r) => r.message),
    ['UPLIFT_WINDOW_OPEN', 'UPLIFT_WINDOW_OPEN'],
  )
  assert.equal(s.all('decision', next.id).length, 0)
  time(6)
  feedback(first, 'prior', [payment('contact', 'order', 1900, 3)])
  assert.equal(s.model(next.id).n, 2)
  const after = await webhook(s, next.id, batch)
  assert.deepEqual(after.data.fail_list, [])
  assert.equal(read(next, 'control').at, read(first, 'control').end)
  assert.equal(read(next, 'contact').at, read(first, 'contact').end)
})
