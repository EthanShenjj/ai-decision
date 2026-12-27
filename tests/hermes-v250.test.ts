import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  example,
  v250Defaults,
  v251Defaults,
  v262Defaults,
  v265Defaults,
  v270Defaults,
  v280Defaults,
  v295Defaults,
  v296Defaults,
  v297Defaults,
  v298Defaults,
  v299Defaults,
  type Policy,
} from '../lib/domain'
import { bindBatch, precompute, publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'
import { payment, policy, setup } from './payment-fixture'

const versions = {
  '250': v250Defaults,
  '251': v251Defaults,
  '262': v262Defaults,
  '265': v265Defaults,
  '270': v270Defaults,
  '280': v280Defaults,
  '295': v295Defaults,
  '296': v296Defaults,
  '297': v297Defaults,
  '298': v298Defaults,
  '299': v299Defaults,
}
type Version = keyof typeof versions
function campaign(run: string, version: '210' | Version, exploreBps = 1000): Policy {
  return {
    ...policy('contextual'),
    run,
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 10, couponCents: 500 }],
      payGuard: { referenceBps: 3000, maxDropBps: 100, autoCorrect: true },
      uplift: {
        minSamples: 2,
        ...(version === '210' ? { exploreBps: 10000 } : { exploreBps, v250: versions[version] }),
      },
    },
  }
}

const receipt = (index?: number, message?: string) => ({
  return_code: 0,
  return_message: '',
  data: { fail_list: index ? [{ index, message }] : [] },
})

for (const version of [
  '250',
  '251',
  '262',
  '265',
  '270',
  '280',
  '295',
  '296',
  '297',
  '298',
  '299',
] as const) {
  const label = 'V' + version.split('').join('.')
  test(`${label} Hermes preserves controls and realtime decisions through rollback`, (t) =>
    realtime(t, version))
  test(`${label} Hermes batch retries the same TA payload and keeps diagnostics local`, (t) =>
    batchRetry(t, version))
}

async function realtime(t: TestContext, version: Version) {
  const { s, launch, decide, feedback, time, read } = setup(t)
  const previous = (
    {
      '299': '298',
      '298': '297',
      '297': '296',
      '296': '295',
      '295': '280',
      '280': '270',
      '270': '265',
      '265': '262',
      '262': '251',
      '251': '250',
      '250': '210',
    } as const
  )[version]
  const prior = launch(campaign('R01', previous, 10000))
  for (const { id } of prior.config.actions) {
    for (let i = 0; i < 3; i++) decide(prior, id + i, id)
  }
  time(7)
  const events = [
    payment('email0', 'first', 6000),
    payment('email1', 'second', 7000),
    payment('no_action2', 'organic', 600),
  ]
  assert.equal(feedback(prior, 'initial', events).accepted, 3)

  const p = campaign('R02', version)
  const b = launch(p)
  const inherited = s.model(b.id)
  assert.equal(inherited.inherited, 12)
  const row = { ...example(p), player_key: 'member' }
  const params = { run_id: p.run }
  const payload = [
    { params, custom_params: row },
    {
      params,
      custom_params: {
        ...row,
        player_key: 'blocked',
        webhook_allowed: false,
        email_allowed: false,
        in_app_allowed: false,
      },
    },
    { params: { run_id: 'R01' }, custom_params: { ...row, player_key: 'stale' } },
  ]
  assert.deepEqual(await webhook(s, b.id, payload), receipt(3, 'RUN_MISMATCH'))
  const issued = read(b, 'member')
  assert.equal(issued.eval.model, inherited.id)
  assert.ok(issued.eval.uplift?.v250)
  assert.equal(issued.eval.uplift.action, issued.eval.action)
  assert.equal(issued.eval.uplift.v250.transferred, false)
  assert.equal(issued.eval.uplift.v250.longTerm, false)
  assert.deepEqual(
    issued.eval.uplift.v250.fastRecovery,
    version !== '250' ? { reviewing: [], pooled: [] } : undefined,
  )
  assert.equal(issued.eval.uplift.v250.integrated, version >= '262' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.adaptive, version >= '265' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.responsive, version >= '270' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.intelligent, version >= '280' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.balanced, version >= '295' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.sparseEvidence, version >= '296' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.horizonBalance, version >= '297' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.preciseCredit, version >= '298' ? true : undefined)
  assert.equal(issued.eval.uplift.v250.earlyGuard, version >= '299' ? true : undefined)
  const email = issued.eval.scores.find((s) => s.id === 'email')?.uplift?.v250
  assert.ok(email?.shortCents != null && email.shortCents > 0)
  assert.equal(email.combinedCents, email.shortCents)
  const probability = issued.eval.uplift.probability
  assert.ok(probability > 0 && probability < 1)
  assert.equal(issued.route, 'R02|' + issued.eval.action)
  assert.equal(read(b, 'blocked').route, 'R02|no_action')
  assert.equal(read(b, 'blocked').eval.blocked, true)
  assert.equal(s.all('decision', b.id).length, 2)

  time(14)
  const sale = [payment('member', 'new-sale', 1850, 8)]
  assert.equal(feedback(b, 'settled', sale).accepted, 1)
  const updated = s.model(b.id)
  assert.notEqual(updated.id, inherited.id)
  assert.equal(updated.n, 13) // Blocked assignments cannot serve as randomized controls.
  assert.equal(feedback(b, 'duplicate', sale).duplicate, 1)
  assert.equal(s.model(b.id).id, updated.id)
  const settled = read(b, 'member')
  assert.deepEqual(settled.eval, issued.eval)
  assert.deepEqual(await webhook(s, b.id, payload), receipt(3, 'RUN_MISMATCH'))
  assert.deepEqual(read(b, 'member'), settled)

  const rollback = launch(campaign('R03', previous))
  assert.equal(s.model(rollback.id).inherited, 13)
  const next = { params: { run_id: 'R03' }, custom_params: row }
  assert.deepEqual(await webhook(s, rollback.id, [next]), receipt())
  const restored = read(rollback, 'member').eval.uplift?.v250
  if (previous === '210') assert.equal(restored, undefined)
  else if (previous === '298') assert.ok(restored?.preciseCredit && !restored.earlyGuard)
  else if (previous === '297') assert.ok(restored?.horizonBalance && !restored.preciseCredit)
  else if (previous === '296') assert.ok(restored?.sparseEvidence && !restored.horizonBalance)
  else if (previous === '295') assert.ok(restored?.balanced && !restored.sparseEvidence)
  else if (previous === '280') assert.ok(restored?.intelligent && !restored.balanced)
  else if (previous === '270') assert.ok(restored?.responsive && !restored.intelligent)
  else if (previous === '265') assert.ok(restored?.adaptive && !restored.responsive)
  else if (previous === '262') assert.ok(restored?.integrated && !restored.adaptive)
  else if (previous === '251') assert.ok(restored?.fastRecovery && !restored.integrated)
  else assert.ok(restored && restored.fastRecovery === undefined)
  assert.deepEqual(read(b, 'member'), settled)
}

async function batchRetry(t: TestContext, version: Version) {
  const s = new Store('test', ':memory:')
  t.after(() => s.db.close())
  const gateway = 'https://gateway.invalid'
  const settings = { TA_TEST_ENABLED: 'yes', TA_TEST_GATEWAY: gateway, TA_TEST_TOKEN: 'fixture' }
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = value
  }
  const writes: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    writes.push([url, init.method, JSON.parse(String(init.body))])
    if (writes.length === 1) return new Response(null, { status: 408 })
    return Response.json({ accepted: true })
  })

  const p = { ...campaign('R01', version), mode: 'batch' as const }
  if (version >= '262') {
    p.multiTouch = { lookbackHours: 72 }
    for (const a of p.actions)
      if (a.id !== 'no_action') {
        a.attributionFrom = 'delivered'
        a.attributionHours = a.id === 'email' ? 48 : 4
      }
  }
  const row = example(p)
  const b = publish(s, p.id, save(s, p, 0).revision, row)
  const batch = precompute(s, b, [row], 'trial')
  bindBatch(s, b, batch.id, b.version)
  const planned = s.prediction(b.id, batch.id, String(row[p.identity]))!.eval!
  assert.ok(planned.uplift?.v250)
  assert.deepEqual(
    planned.uplift.v250.fastRecovery,
    version !== '250' ? { reviewing: [], pooled: [] } : undefined,
  )
  if (version >= '262') assert.equal(planned.touch?.count, 0)
  const params = { run_id: p.run }
  const revoked = [{ params, custom_params: { ...row, email_allowed: false } }]
  assert.deepEqual(await webhook(s, b.id, revoked), receipt(1, 'ACTION_INELIGIBLE'))
  assert.equal(writes.length, 0)

  const payload = [{ params, custom_params: row }]
  assert.deepEqual(await webhook(s, b.id, payload), receipt(1, 'WRITE_TIMEOUT'))
  assert.deepEqual(await webhook(s, b.id, payload), receipt())
  assert.deepEqual(await webhook(s, b.id, payload), receipt())
  const d = s.get('decision', String(row[p.identity]), b.id)!
  assert.equal(d.write, 'accepted')
  assert.equal(d.attempts, 2)
  assert.deepEqual(d.eval, planned)
  const expected = [
    gateway,
    'POST',
    {
      decision_id: d.id,
      identity_type: p.identityType,
      player_key: row[p.identity],
      property: p.property,
      value: p.run + '|' + planned.action,
    },
  ]
  assert.deepEqual(writes, [expected, expected])
}
