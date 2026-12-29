import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GET, POST } from '../app/api/v1/[...path]/route'
import { Store } from '../lib/store'
import { example, template, hour } from '../lib/domain'
import { webhook } from '../lib/service'
import { audiencePolicy, examplePayload, journeyPolicy, learningModes } from '../lib/paths'

const root = mkdtempSync(join(tmpdir(), 'decision-test-'))
Object.assign(process.env, {
  DECISION_DIR: root,
  ADMIN_TOKEN: 'test-admin',
  HERMES_TOKEN: 'test-hook',
  FEEDBACK_TOKEN: 'test-events',
  TA_TEST_ENABLED: 'no',
})
async function call(path: string, body?: unknown, token = '', env = 'simulation', expected = 200) {
  const req = new Request(
    'http://localhost/api/v1/' + path + (path.includes('?') ? '&' : '?') + 'env=' + env,
    {
      method: body ? 'POST' : 'GET',
      headers: {
        host: 'localhost',
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    },
  )
  const result = await (body ? POST : GET)(req, {
    params: Promise.resolve({ path: path.split('?')[0].split('/') }),
  })
  const json = await result.json()
  assert.equal(result.status, expected, JSON.stringify(json).slice(0, 200))
  return json
}
const config = {
  ...template,
  id: 'onboarding',
  name: '新手引导',
  run: 'R13',
  hours: 24,
  event: 'tutorial',
  population: 'newcomers',
  property: 'test_tutorial',
  algorithm: 'thompson' as const,
}
const sample = example(config)
const request = [{ params: { run_id: 'R13' }, custom_params: sample }]
test('unknown subpaths do not mutate state and invalid request headers return client errors', async () => {
  const initial = await call('state')
  await call('advance/preview', { hours: 24 }, '', 'simulation', 404)
  await call('decide/unknown', { binding_id: initial.id, features: sample }, '', 'simulation', 404)
  await call('policies/onboarding/publish/extra', { revision: 1, sample }, '', 'simulation', 404)
  await call('state/unknown', undefined, '', 'simulation', 404)
  const ctx = { params: Promise.resolve({ path: ['advance'] }) }
  for (const [origin, type, code] of [
    ['null', 'application/json', 'ORIGIN_DENIED'],
    ['http://localhost', 'application/jsonp', 'JSON_REQUIRED'],
  ]) {
    const response = await POST(
      new Request('http://localhost/api/v1/advance', {
        method: 'POST',
        headers: { host: 'localhost', origin, 'content-type': type },
        body: JSON.stringify({ hours: 24 }),
      }),
      ctx,
    )
    assert.equal(response.status, code === 'ORIGIN_DENIED' ? 403 : 400)
    assert.equal((await response.json()).code, code)
  }
  assert.equal((await call('state')).now, initial.now)
})
async function create(env = 'simulation', token = '') {
  const draft = await call('policies', { config }, token, env)
  const result = await call(
    'policies/onboarding/publish',
    { revision: draft.revision, sample },
    token,
    env,
  )
  return result.id
}
test('real-time route, original event, replay after reopening and CSV/API deduplication', async () => {
  const id = await create()
  const trial = await call('decide', { binding_id: id, features: sample })
  assert(trial.simulation)
  assert.equal((await call('requests?binding_id=' + id)).count, 0)
  const path = 'webhooks/hermes/' + id
  await call(path, request[0], '', 'simulation', 400)
  assert.deepEqual((await call(path, [...request, {}])).data.fail_list, [
    { index: 2, message: 'RUN_MISMATCH' },
  ])
  const reopened = new Store('simulation')
  const d = reopened.get('decision', 'P007', id)!
  assert.equal(d.end, d.at + 24 * hour)
  await webhook(reopened, id, request)
  assert.deepEqual(reopened.get('decision', 'P007', id), d)
  reopened.db.close()
  const details = await call('decisions/' + d.id)
  assert.equal(details.requests.length, 2)
  assert.equal(details.delivery, undefined)
  await call('advance', { hours: 24 })
  const feedback = {
    source_id: 'demo_game',
    population_id: 'newcomers',
    event_name: 'tutorial',
    coverage_start: new Date(d.at).toISOString(),
    coverage_end: new Date(d.end).toISOString(),
    is_complete: true,
    batch_id: 'first',
    events: [
      {
        event_id: 'unique',
        player_key: 'P007',
        event_name: 'tutorial',
        occurred_at: new Date(d.at).toISOString(),
      },
    ],
  }
  assert.equal((await call('feedback', feedback)).settled, 1)
  const repeated = await call('feedback/import', { ...feedback, batch_id: 'again' })
  assert.equal(repeated.duplicate, 1)
  assert.equal(repeated.settled, 0)
  const info = await call('models/' + id + '/metrics')
  assert.equal(info.mean, 1)
  assert.equal(info.models.length, 1)
})
test('test environment defaults to closed and uses three separate credentials', async () => {
  await call('state', undefined, '', 'test', 401)
  await call('state', undefined, 'test-hook', 'test', 401)
  const id = await create('test', 'test-admin')
  const path = 'webhooks/hermes/' + id
  await call(path, request, 'test-admin', 'test', 401)
  const result = await call(path, request, 'test-hook', 'test')
  assert.equal(result.data.fail_list[0].message, 'WRITE_REJECTED')
  await call('advance', { hours: 1 }, 'test-admin', 'test', 400)
  await call('feedback', {}, 'test-hook', 'test', 401)
  await call('state?project_id=other', undefined, 'test-admin', 'test', 400)
  const s = await call('state', undefined, 'test-admin', 'test')
  assert.equal(s.bindings.length, 1)
  assert.equal(s.models.length, 0)
  assert.equal(s.decisions[0].write, 'rejected')
  const m = await call('models/' + id + '/metrics', undefined, 'test-admin', 'test')
  assert.equal(m.total, 0)
  assert.equal(m.unconfirmed, 1)
  assert.equal(m.requested, 1)
  assert.equal(m.successRate, 0)
  assert.deepEqual(m.rows, [])
  assert.deepEqual(m.series, [])
  assert(m.actions.every((a: { total: number }) => a.total === 0))
})

test('both modes keep the Hermes receipt protocol and isolate per-player routes', async () => {
  await call('state')
  const s = new Store('simulation')
  try {
    for (const mode of learningModes) {
      const p = journeyPolicy(mode)
      const id = s.all('binding').find((b) => b.config.id === p.id)!.id
      const rows = examplePayload(p)
      const receipt = {
        return_code: 0,
        return_message: '',
        data: { fail_list: [{ index: 4, message: 'RUN_MISMATCH' }] },
      }
      assert.deepEqual(await call('preflight', { binding_id: id, rows }), receipt)
      assert.equal(s.get('decision', 'P007', id), undefined)
      const endpoint = 'webhooks/hermes/' + id
      assert.deepEqual(await call(endpoint, rows), receipt)
      const saved = ['P007', 'P008', 'P009'].map((key) => s.get('decision', key, id)!)
      assert(saved.every((d) => d.write === 'accepted' && d.route === p.run + '|' + d.eval.action))
      assert.equal(saved[2].route, 'R01|no_action')
      assert.equal(s.get('decision', 'P010', id), undefined)
      assert.deepEqual(await call(endpoint, rows), receipt)
      for (const d of saved) assert.deepEqual(s.get('decision', d.player, id), d)
    }
  } finally {
    s.db.close()
  }
})

test('TA test API rejects unapproved accounts before storing batches or invoking the CLI', async (t) => {
  const settings = {
    TA_CLUSTER_ENABLED: 'yes',
    TA_CLUSTER_HOST: 'https://test.invalid',
    TA_CLUSTER_PROJECT_ID: '1772',
    TA_CLUSTER_ENTITY_ID: '87176',
    TA_CLUSTER_ACCOUNTS: 'approved',
  }
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = value
  }
  const policy = audiencePolicy('thompson')
  const admin = (path: string, body?: unknown, status = 200) =>
    call(path, body, 'test-admin', 'test', status)
  const { revision } = await admin('policies', { config: policy })
  const { id } = await admin('policies/' + policy.id + '/publish', { revision, sample: example(policy) })
  const data = { binding_id: id, idempotency_key: 'example', rows: [{ player_key: 'outside' }] }
  for (const preview of [true, false]) {
    const failure = await admin('decide/batch', { ...data, preview }, 400)
    assert.equal(failure.code, 'TA_ACCOUNT_DENIED')
  }
  const allowed = { ...data, rows: [{ player_key: 'approved', email_allowed: true }] }
  const check = await admin('decide/batch', { ...allowed, preview: true })
  assert.equal(check.rows[0].eval.action, 'email')
  process.env.TA_CLUSTER_ENABLED = 'no'
  assert.equal((await admin('decide/batch', allowed, 400)).code, 'TA_NOT_CONFIGURED')
  const state = await admin('state?binding_id=' + id)
  assert.equal(state.batches.length, 0)
  assert.equal(state.decisions.length, 0)
})

test('TA policy automatically synchronizes a valid batch only, and never accepts a webhook', async () => {
  const s = await call('state')
  const groups = s.bindings.filter((b: { config: { audienceSync?: boolean } }) => b.config.audienceSync)
  assert.equal(groups.length, 2)
  for (const b of groups) {
    const rows = [
      { player_key: 'u1', webhook_allowed: true, segment: 'A' },
      { player_key: 'u2', email_allowed: true, segment: 'B' },
      { player_key: 'u3', segment: 'B' },
    ]
    const data = { binding_id: b.id, idempotency_key: 'batch_one', rows }
    const inspect = () => call('state?binding_id=' + b.id)
    await call('decide/batch', { ...data, preview: true })
    assert.equal((await inspect()).batches.length, 0)
    const bad = await call('decide/batch', { ...data, idempotency_key: 'bad', rows: [...rows, rows[0]] })
    assert(bad.rows.at(-1).error)
    assert.equal(bad.sync, undefined)
    assert.equal((await inspect()).decisions.length, 0)
    const result = await call('decide/batch', data)
    assert.equal(result.sync.status, 'ready')
    assert.equal(result.sync.target, 'simulation')
    assert.equal(result.sync.skipped, 1)
    assert.deepEqual(
      result.sync.groups.map((g: { count: number }) => g.count),
      [1, 1],
    )
    assert.deepEqual((await call('decide/batch', data)).sync, result.sync)
    assert.deepEqual(await call('batches/' + result.id + '/sync', { binding_id: b.id }), result.sync)
    const state = await inspect()
    assert.equal(state.decisions.length, 3)
    assert(state.decisions.every((d: { delivery?: string }) => !d.delivery))
    assert.equal(
      (await call('webhooks/hermes/' + b.id, request, '', 'simulation', 400)).code,
      'TA_BATCH_ONLY',
    )
    await call('batches/' + result.id + '/sync', { binding_id: b.id }, 'test-hook', 'test', 401)
  }
})

test('agent route uses admin auth in test, returns a preview and keeps saves explicit', async () => {
  const body = { message: '新用户激活，站内信和 Push 之间智能分配流量，批量 CSV' }
  await call('agent/plan', body, 'test-hook', 'test', 401)
  const before = await call('state', undefined, 'test-admin', 'test')
  const result = await call('agent/plan', body, 'test-admin', 'test')
  assert.equal(result.config.mode, 'batch')
  assert.equal(result.config.algorithm, 'thompson')
  assert.equal(result.config.event, 'tutorial_complete')
  const after = await call('state', undefined, 'test-admin', 'test')
  assert.deepEqual(after.drafts, before.drafts)
  assert.deepEqual(after.bindings, before.bindings)
  await call('agent/plan', { ...body, publish: true }, '', 'simulation', 400)
})
test('agent simulation inherits environment auth and cannot activate a batch', async () => {
  const plan = (
    await call('agent/plan', { message: '召回7天未登录的用户，Push和短信，每人每周最多2次' })
  ).plan
  const body = { plan, source: { kind: 'sample', size: 100 } }
  await call('agent/simulate', body, 'test-hook', 'test', 401)
  const before = await call('state', undefined, 'test-admin', 'test')
  const data = await call('agent/simulate', body, 'test-admin', 'test')
  assert.equal(data.current.totals.input, 100)
  const after = await call('state', undefined, 'test-admin', 'test')
  for (const key of ['batches', 'drafts', 'decisions', 'bindings'])
    assert.deepEqual(after[key], before[key])
  await call('agent/simulate', { ...body, publish: true }, 'test-admin', 'test', 400)
})

test('preview and reset in the workbench preserve the Hermes contract and isolate pending feedback', async () => {
  const p = { ...config, id: 'p0', population: 'p0', property: 'p0_route', learning: 'recent', run: 'A' }
  const path = 'policies/p0/'
  const saveFirst = await call('policies', { config: p, revision: 0 })
  const first = await call(path + 'publish', { revision: saveFirst.revision, sample })
  const hook = (id: string, run: string) =>
    call('webhooks/hermes/' + id, [{ params: { run_id: run }, custom_params: sample }])
  const receipt = { return_code: 0, return_message: '', data: { fail_list: [] } }
  assert.deepEqual(await hook(first.id, 'A'), receipt)
  const q = { ...p, run: 'B' }
  await call(path + 'learning-preview', { config: q }, 'test-hook', 'test', 401)
  const preview = await call(path + 'learning-preview', { config: q })
  assert.equal(preview.observing, 1)
  const saved = await call('policies', { config: q, revision: saveFirst.revision })
  const publish = {
    revision: saved.revision,
    sample,
    learningChange: { token: preview.token, action: 'reset', reason: '活动改版' },
  }
  await call(
    path + 'publish',
    { ...publish, learningChange: { ...publish.learningChange, token: 'stale' } },
    '',
    'simulation',
    409,
  )
  const second = await call(path + 'publish', publish)
  assert.equal(second.learningEpoch, 2)
  assert.deepEqual(await hook(second.id, 'B'), receipt)
  assert.deepEqual(await hook(second.id, 'B'), receipt)
  const current = await call('state?binding_id=' + second.id)
  assert.equal(current.decisions.length, 1)
  const d = current.decisions[0]
  assert.equal(d.route, 'B|' + d.eval.action)
  assert.equal(d.eval.model, 'M000')
  assert.equal(current.models.length, 0)
  assert.equal(saved.config.learningChange, undefined)
})

test('monitoring forecast is an admin preview and opt-in does not change Hermes payloads', async () => {
  const p = journeyPolicy('thompson')
  const config: typeof p = {
    ...p,
    id: 'alerts',
    population: 'alerts',
    property: 'alerts_route',
    monitor: { pair: ['email', 'in_app'], candidates: p.actions.map((a) => a.id), dailyLimit: 200 },
  }
  const path = 'policies/alerts/'
  await call(path + 'monitor-preview', { config }, 'test-hook', 'test', 401)
  const estimate = await call(path + 'monitor-preview', { config })
  assert.deepEqual(estimate, { users: 0, perArm: 0, cost: 0 })
  const { revision } = await call('policies', { config, revision: 0 })
  const b = await call(path + 'publish', { revision, sample: example(config) })
  const body = [{ params: { run_id: p.run }, custom_params: example(config) }]
  const receipt = await call('webhooks/hermes/' + b.id, body)
  assert.deepEqual(receipt, { return_code: 0, return_message: '', data: { fail_list: [] } })
  assert.deepEqual(await call('webhooks/hermes/' + b.id, body), receipt)
  const current = await call('state?binding_id=' + b.id)
  assert.equal(current.decisions.length, 1)
  assert.equal(current.monitoring.checks.length, 0)
  assert.equal(current.monitoring.next - current.monitoring.start, (21 * 24 + p.hours) * hour)
})

test('warm preview is read-only and the original Hermes contract routes from the published prior', async () => {
  const p = journeyPolicy('thompson')
  const config = {
    ...p,
    id: 'newCanvas',
    population: 'newCanvas_R01',
    property: 'newCanvas_route',
    warmStart: { from: p.id },
  }
  const path = 'policies/newCanvas/'
  await call(path + 'warm-preview', { config }, 'test-hook', 'test', 401)
  const before = await call('state')
  const preview = await call(path + 'warm-preview', { config })
  assert.equal(preview.source.policy, p.id)
  assert.ok(preview.weight > 0)
  assert.equal(preview.members, undefined)
  assert.equal((await call('state')).bindings.length, before.bindings.length)
  const { revision } = await call('policies', { config, revision: 0 })
  const b = await call(path + 'publish', { revision, sample: example(p) })
  assert.equal(b.warmStart.policy, p.id)
  const rows = [{ params: { run_id: p.run }, custom_params: example(p) }]
  const hook = 'webhooks/hermes/' + b.id
  const receipt = await call(hook, rows)
  assert.deepEqual(receipt, { return_code: 0, return_message: '', data: { fail_list: [] } })
  assert.deepEqual(await call(hook, rows), receipt)
  const state = await call('state?binding_id=' + b.id)
  assert.equal(state.decisions.length, 1)
  assert.equal(state.decisions[0].eval.model, 'M001')
  assert.equal(state.decisions[0].route, p.run + '|' + state.decisions[0].eval.action)
  assert.equal(state.models[0].warm.stage, 'prior')
  assert.equal(state.models[0].n, 0)
})

test('execution imports share the feedback credential, keep visibility independent and never change Hermes responses', async () => {
  await call('executions', {}, 'test-hook', 'test', 401)
  await call('executions', {}, 'test-admin', 'test', 401)
  await call('executions', {}, 'test-events', 'test', 400)
  await call('executions/import', {}, 'test-events', 'test', 401)
  const p = {
    ...config,
    id: 'deliveryFlow',
    property: 'route_receipts',
    population: 'deliveryAudience',
    actions: config.actions.map((a) =>
      a.id === 'no_action' ? a : { ...a, attributionFrom: 'delivered' },
    ),
  }
  const { revision } = await call('policies', { config: p, revision: 0 })
  const b = await call('policies/deliveryFlow/publish', { revision, sample })
  const rows = Array.from({ length: 40 }, (_, i) => ({
    params: { run_id: p.run },
    custom_params: { ...sample, player_key: 'exec' + i },
  }))
  const hook = 'webhooks/hermes/' + b.id
  const response = await call(hook, rows)
  assert.deepEqual(response, { return_code: 0, return_message: '', data: { fail_list: [] } })
  const state = await call('state?binding_id=' + b.id)
  const d = state.decisions.find((d: { attributionFrom?: string }) => d.attributionFrom === 'delivered')
  const subject = { binding_id: b.id, player_key: d.player, route: d.route }
  const seen = await call('observations', subject)
  assert.equal(seen.visible, state.now)
  assert.equal(seen.delivery, undefined)
  const { now } = await call('advance', { hours: 6 })
  const receipt = {
    player_key: d.player,
    decision_id: d.id,
    receipt_id: 'proof',
    delivery: 'delivered',
    occurred_at: new Date(now).toISOString(),
  }
  const batch = { binding_id: b.id, receipts: [receipt] }
  assert.deepEqual(await call('executions', batch), { accepted: 1, duplicate: 0, settled: 0 })
  assert.equal((await call('executions/import', batch)).duplicate, 1)
  await call(
    'executions',
    { ...batch, receipts: [{ ...receipt, delivery: 'failed' }] },
    '',
    'simulation',
    409,
  )
  assert.deepEqual(await call(hook, rows), response)
  const detail = await call('decisions/' + d.id + '?binding_id=' + b.id)
  assert.equal(detail.end, now + p.hours * hour)
  assert.equal(detail.visible, state.now)
  assert.equal(detail.route, d.route)
  assert.equal(detail.executions.length, 1)
})

test('Hermes uses the adaptive limit only after mature payment feedback and freezes it on retry', async () => {
  const p = {
    ...journeyPolicy('thompson'),
    id: 'adaptiveRevenue',
    property: 'adaptive_route',
    source: 'adaptiveOrders',
    population: 'adaptiveAudience',
    event: 'purchase',
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 10 }],
      payGuard: {
        referenceBps: 1600,
        maxDropBps: 100,
        autoCorrect: true,
        maxCorrectionLossBps: 2000,
        adaptiveCorrectionLimit: true,
      },
    },
  }
  const { revision } = await call('policies', { config: p, revision: 0 })
  const b = await call('policies/' + p.id + '/publish', { revision, sample: example(p) })
  const endpoint = 'webhooks/hermes/' + b.id
  const row = (i: number) => ({
    params: { run_id: p.run },
    custom_params: { ...example(p), player_key: 'adaptive' + i },
  })
  const receipt = { return_code: 0, return_message: '', data: { fail_list: [] } }
  for (let group = 0; group < 5; group++) {
    const batch = Array.from({ length: 100 }, (_, i) => row(group * 100 + i))
    assert.deepEqual(await call(endpoint, batch), receipt)
  }
  const state = await call('state?binding_id=' + b.id)
  assert.equal(state.decisions.length, 500)
  assert.equal(state.decisions[0].eval.payPlan?.lossLimit, undefined)
  const { now } = await call('advance', { hours: 25 })
  const feedback = await call('feedback', {
    binding_id: b.id,
    source_id: p.source,
    population_id: p.population,
    batch_id: 'adaptiveDay',
    event_name: p.event,
    is_complete: true,
    coverage_start: new Date(state.now).toISOString(),
    coverage_end: new Date(now).toISOString(),
    events: Array.from({ length: 25 }, (_, i) => ({
      player_key: row(i).custom_params.player_key,
      event_id: 'pay' + i,
      event_name: p.event,
      occurred_at: new Date(state.now + hour).toISOString(),
      amount_cents: 900,
    })),
  })
  assert.equal(feedback.current, 500)
  const body = [row(500)]
  assert.deepEqual(await call(endpoint, body), receipt)
  const s = new Store('simulation')
  try {
    const first = s.get('decision', 'adaptive500', b.id)!
    const limit = first.eval.payPlan!.lossLimit!
    assert.equal(limit.adaptive!.ceilingBps, 2000)
    assert.equal(limit.adaptive!.signalRate, 0.01)
    assert.ok(limit.maxLossBps <= 300)
    assert.equal(first.route, p.run + '|' + first.eval.action)
    await call('advance', { hours: 74 })
    // Settlement can update accounting fields as time advances. The stored
    // routing and evaluation must survive both settlement and the replay.
    const settled = s.get('decision', 'adaptive500', b.id)!
    assert.equal(settled.id, first.id)
    assert.equal(settled.route, first.route)
    assert.deepEqual(settled.eval, first.eval)
    assert.deepEqual(await call(endpoint, body), receipt)
    assert.deepEqual(s.get('decision', 'adaptive500', b.id), settled)
    assert.deepEqual(await call(endpoint, [row(501)]), receipt)
    assert.equal(s.get('decision', 'adaptive501', b.id)!.eval.payPlan?.lossLimit, undefined)
  } finally {
    s.db.close()
  }
})

test('Hermes verification separates channel credentials, history and administrative reporting', async () => {
  const endpoint = 'experiments/missing/hermes'
  for (const token of ['', 'test-admin', 'test-hook'])
    await call(endpoint, { receipts: [] }, token, 'test', 401)
  assert.equal(
    (await call(endpoint, { receipts: [] }, 'test-events', 'test', 404)).code,
    'BINDING_NOT_FOUND',
  )
  for (const suffix of ['history', 'sync', 'replay']) {
    await call('experiments/1772/' + suffix, {}, 'test-events', 'test', 401)
  }
  await call('experiments/1772/history', {}, '', 'simulation', 400)
  await call('experiments/missing/report', undefined, 'test-events', 'test', 401)
})
