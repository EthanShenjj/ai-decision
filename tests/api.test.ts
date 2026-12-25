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
