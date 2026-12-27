import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, type Policy } from '../lib/domain'
import { metrics } from '../lib/metrics'
import { bindBatch, precompute, publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'
import { state } from '../lib/workspace'
import { payment, policy, setup } from './payment-fixture'

function campaign(run: string, exploreBps: number): Policy {
  const p = policy('contextual')
  return {
    ...p,
    run,
    actions: p.actions.filter((a) => a.id !== 'in_app'),
    features: p.features.filter((f) => f.name !== 'in_app_allowed'),
    revenue: {
      capCents: 10000,
      costs: [
        { action: 'email', channelCents: 10, couponCents: 500 },
        { action: 'webhook', channelCents: 30, giftCents: 50 },
      ],
      uplift: { exploreBps, minSamples: 2 },
      payGuard: {
        referenceBps: 10000,
        maxDropBps: 0,
        autoCorrect: true,
        maxCorrectionLossBps: 2000,
        adaptiveCorrectionLimit: true,
      },
    },
  }
}

const ok = { return_code: 0, return_message: '', data: { fail_list: [] } }

test('Hermes joint routing reuses randomized controls, freezes retries and settles actual profit and pay rate', async (t) => {
  const { s, launch, decide, feedback, time, read } = setup(t)
  const prior = campaign('R01', 10000)
  delete prior.revenue!.payGuard
  const trial = launch(prior)
  for (const { id } of prior.actions) {
    decide(trial, id + '1', id)
    decide(trial, id + '2', id)
  }
  time(7)
  feedback(trial, 'training', [
    { ...payment('email1', 'e1', 10000), coupon_cost_cents: 100 },
    payment('webhook1', 'w1', 1150),
    payment('webhook2', 'w2', 1150),
    payment('no_action1', 'organic', 200),
  ])

  const p = campaign('R02', 0)
  const b = launch(p)
  assert.equal(s.model(b.id).inherited, 6)
  const params = { run_id: p.run }
  const row = { ...example(p), player_key: 'customer' }
  const payload = [
    { params, custom_params: row },
    {
      params,
      custom_params: { ...row, player_key: 'blocked', email_allowed: false, webhook_allowed: false },
    },
    { params: { run_id: prior.run }, custom_params: row },
  ]
  const receipt = { ...ok, data: { fail_list: [{ index: 3, message: 'RUN_MISMATCH' }] } }
  assert.deepEqual(await webhook(s, b.id, payload), receipt)
  const issued = read(b, 'customer')
  // Uncontacted members average 100 cents. Email earns more, but only webhook pays 100%.
  const email = issued.eval.scores.find((score) => score.id === 'email')!
  assert.equal(email.uplift?.controlNetCents, 100)
  assert.equal(email.uplift?.effectCents, 5000 - 10 - 50 - 100)
  assert.equal(issued.eval.payPlan?.netAction, 'email')
  assert.equal(issued.eval.payPlan?.planRate, 1)
  assert.equal(issued.eval.uplift?.action, 'webhook')
  assert.equal(issued.eval.uplift?.probability, 1)
  assert.equal(issued.route, 'R02|webhook')
  assert.equal(read(b, 'blocked').route, 'R02|no_action')
  assert.equal(read(b, 'blocked').eval.blocked, true)
  assert.equal(read(b, 'blocked').eval.payPlan, undefined)
  assert.deepEqual(await webhook(s, b.id, payload), receipt)
  assert.deepEqual(read(b, 'customer'), issued)

  time(14)
  const orders = [payment('customer', 'sale', 1150, 8)]
  assert.deepEqual(feedback(b, 'complete', orders).errors, [])
  assert.equal(feedback(b, 'replayed', orders).duplicate, 1)
  const report = metrics(state(s, b.id))
  assert.equal(report.payGuard?.eligible, 1)
  assert.equal(report.payGuard?.actual, 1)
  assert.equal(report.payGuard?.blocked, 1)
  assert.equal(report.profit?.netCents, 1150 - 30 - 50)
  assert.equal(s.model(b.id).n, 6) // No deterministic or forced assignment enters causal fitting.
})

test('Hermes batch activation keeps the TA wire format and rejects revoked joint candidates before write', async (t) => {
  const s = new Store('test', ':memory:')
  t.after(() => s.db.close())
  const gateway = 'https://gateway.invalid'
  const settings = { TA_TEST_ENABLED: 'yes', TA_TEST_GATEWAY: gateway, TA_TEST_TOKEN: 'fixture' }
  for (const [name, value] of Object.entries(settings)) {
    const old = process.env[name]
    t.after(() => {
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
    process.env[name] = value
  }
  const writes: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    writes.push([url, JSON.parse(String(init.body))])
    return Response.json({ accepted: true })
  })
  const p = { ...campaign('R01', 10000), mode: 'batch' as const }
  const row = example(p)
  const b = publish(s, p.id, save(s, p, 0).revision, row)
  const batch = precompute(s, b, [row], 'joint')
  bindBatch(s, b, batch.id, b.version)
  const params = { run_id: p.run }
  const denied = await webhook(s, b.id, [{ params, custom_params: { ...row, email_allowed: false } }])
  assert.deepEqual(denied.data.fail_list, [{ index: 1, message: 'ACTION_INELIGIBLE' }])
  assert.equal(writes.length, 0)
  const payload = [{ params, custom_params: row }]
  assert.deepEqual(await webhook(s, b.id, payload), ok)
  assert.deepEqual(await webhook(s, b.id, payload), ok)
  const d = s.get('decision', String(row[p.identity]), b.id)!
  assert.equal(d.eval.uplift?.probability, 1 / 3)
  assert.deepEqual(writes, [
    [
      gateway,
      {
        decision_id: d.id,
        identity_type: p.identityType,
        player_key: d.player,
        property: p.property,
        value: p.run + '|' + batch.rows[0].eval!.action,
      },
    ],
  ])
})
