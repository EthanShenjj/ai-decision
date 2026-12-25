import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  example,
  template,
  providers,
  hour,
  schema,
  type Policy,
  DomainError,
  type Provider,
} from '../lib/domain'
import { configure, decideLLM, testConnection, transport, updateKey } from '../lib/llm'
import { Store } from '../lib/store'
import { state } from '../lib/workspace'
import { bindBatch, computeBatch, publish, save, webhook } from '../lib/service'
import { ingest, settle } from '../lib/feedback'
import { methods } from '../lib/simulator'
const root = mkdtempSync(join(tmpdir(), 'hermes-llm-'))
process.env.DECISION_DIR = root
const fakeKey = 'fixture-personal-token'
const values = (provider: Provider) => ({
  provider,
  model: providers[provider].model || 'alias',
  baseUrl: providers[provider].baseUrl || 'https://gateway.example.com/v1',
  timeout: 30,
  apiKey: fakeKey,
})
const result = (action_id: string) => ({
  choices: [{ message: { content: JSON.stringify({ action_id, reason: '合格候选' }) } }],
})
const sample = example(template)
const incoming = { params: { run_id: 'R01' }, custom_params: sample }
const setup = (mode: Policy['mode'] = 'realtime') => {
  const s = new Store('simulation', ':memory:')
  s.put('clock', 'time', Date.now())
  const c = configure(s, values('deepseek'))
  const p: Policy = {
    ...template,
    mode,
    algorithm: 'llm',
    llm: {
      connection: c.id,
      fields: ['inactive_days'],
      instructions: '不确定时不触达',
      confirmed: true,
    },
  }
  save(s, p, 0)
  const b = publish(s, p.id, 1, sample)
  return { s, p, b, c }
}
test('encrypted connection persists and is isolated by environment, rotation never changes destination', async (t) => {
  const s = new Store('simulation')
  const c = configure(s, values('openai'))
  assert.equal(statSync(join(root, '.llm-simulation.key')).mode & 0o777, 0o600)
  assert(!JSON.stringify([c, s.all('connection'), state(s)]).includes(fakeKey))
  s.db.close()
  const reopened = new Store('simulation')
  const calls: string[] = []
  t.mock.method(transport, 'send', async (config: typeof c, token: string, body: string) => {
    calls.push(config.baseUrl + ' ' + token)
    assert(!body.includes('player_key'))
    return result('no_action')
  })
  await testConnection(reopened, { id: c.id, baseUrl: 'https://invalid.example.com' })
  updateKey(reopened, c.id, 'fixture-rotated', false)
  await testConnection(reopened, { id: c.id })
  assert.deepEqual(calls, [c.baseUrl + ' ' + fakeKey, c.baseUrl + ' fixture-rotated'])
  await assert.rejects(testConnection(new Store('test'), { id: c.id }), /LLM_NOT_CONFIGURED/)
  updateKey(reopened, c.id, null, true)
  await assert.rejects(testConnection(reopened, { id: c.id }), /LLM_NOT_CONFIGURED/)
})
test('all presets use Chat Completions with eligible actions and explicitly allowed fields only', async (t) => {
  const { s, p } = setup()
  const seen: string[] = []
  t.mock.method(
    transport,
    'send',
    async (config: ReturnType<typeof values>, token: string, body: string) => {
      const request = JSON.parse(body)
      const data = JSON.parse(request.messages[1].content)
      seen.push(request.model)
      assert.equal(token, fakeKey)
      assert.equal(config.baseUrl, values(config.provider).baseUrl)
      assert.deepEqual(data.features, { inactive_days: 7 })
      assert.deepEqual(
        data.actions.map((a: { id: string }) => a.id),
        ['push', 'push_reward', 'no_action'],
      )
      for (const v of ['P007', 'total_pay', 'sms_allowed', 'push_allowed', fakeKey])
        assert(!body.includes(v))
      return result('push_reward')
    },
  )
  for (const id of Object.keys(providers) as Provider[]) {
    const c = configure(s, values(id))
    const r = await decideLLM(s, { ...p, llm: { ...p.llm!, connection: c.id } }, sample)
    assert.equal(r.action, 'push_reward')
    assert.equal(r.llm?.provider, id)
    assert(r.excluded.sms)
  }
  assert.equal(seen.length, 4)
  assert(!schema.safeParse({ ...p, llm: { ...p.llm, fields: ['player_key'] } }).success)
  assert(!schema.safeParse({ ...p, llm: { ...p.llm, confirmed: false } }).success)
  assert.equal(s.all('decision').length, 0)
  assert.equal(methods.length, 3)
})
test('rejects invalid URL, overridden presets and credentials in URL', () => {
  const { s } = setup()
  for (const baseUrl of [
    'http://localhost',
    'https://127.0.0.1',
    'https://example.com/?key=a',
    'https://u:p@example.com',
    'https://[::1]',
    'https://internal.local',
  ]) {
    assert.throws(() => configure(s, { ...values('custom'), baseUrl }), /LLM_URL_INVALID/)
  }
  assert.throws(
    () => configure(s, { ...values('openai'), baseUrl: 'https://another.example' }),
    /LLM_PROVIDER_URL/,
  )
})
test('real-time call reserves once, reuses decision, settles reward without local training', async (t) => {
  const { s, b } = setup()
  const send = t.mock.method(transport, 'send', async () => result('push'))
  await webhook(s, b.id, [incoming], true)
  await webhook(s, b.id, [{ params: { run_id: 'OLD' } }])
  assert.equal(send.mock.callCount(), 0)
  const [first, second] = await Promise.all([webhook(s, b.id, [incoming]), webhook(s, b.id, [incoming])])
  assert.deepEqual(first.data.fail_list, [])
  assert.equal(second.data.fail_list[0].message, 'LLM_IN_PROGRESS')
  const d = s.all('decision')[0]
  assert.equal(d.route, 'R01|push')
  await webhook(s, b.id, [incoming])
  assert.equal(send.mock.callCount(), 1)
  assert.equal(s.all('decision').length, 1)
  s.put('clock', 'time', d.at + 72 * hour)
  ingest(s, {
    source_id: template.source,
    population_id: template.population,
    batch_id: 'event',
    event_name: 'login',
    coverage_start: new Date(d.at).toISOString(),
    coverage_end: new Date(d.end).toISOString(),
    is_complete: true,
    events: [],
  })
  assert.equal(settle(s), 1)
  assert.equal(s.all('model').length, 0)
})
test('batch preview stays local, repeated import and activation do not call the model again', async (t) => {
  const { s, b } = setup('batch')
  const send = t.mock.method(transport, 'send', async () => result('push'))
  await computeBatch(s, b, [sample], 'job', true)
  assert.equal(send.mock.callCount(), 0)
  const batch = await computeBatch(s, b, [sample], 'job', false)
  await computeBatch(s, b, [sample], 'job', false)
  bindBatch(s, b, batch.id, b.version)
  const reply = await webhook(s, b.id, [
    incoming,
    { ...incoming, custom_params: { ...sample, player_key: 'P008' } },
  ])
  assert.deepEqual(reply.data.fail_list, [{ index: 2, message: 'PRECOMPUTE_MISSING' }])
  assert.equal(send.mock.callCount(), 1)
  assert.equal(s.all('decision')[0].eval.action, 'push')
})
test('invalid actions, malformed JSON and timeout fail closed, valid siblings still activate', async (t) => {
  const { s, b } = setup()
  const calls = [
    () => result('sms'),
    () => ({}),
    () => {
      throw new DomainError('LLM_TIMEOUT')
    },
    () => result('no_action'),
  ]
  t.mock.method(transport, 'send', async () => calls.shift()!())
  const response = await webhook(
    s,
    b.id,
    Array.from({ length: 4 }, (_, i) => ({
      ...incoming,
      custom_params: { ...sample, player_key: 'T' + i },
    })),
  )
  assert.deepEqual(
    response.data.fail_list.map((v) => v.message),
    ['LLM_ACTION_INVALID', 'LLM_INVALID_RESPONSE', 'LLM_TIMEOUT'],
  )
  assert.deepEqual(
    s.all('decision').map((d) => d.route),
    ['R01|no_action'],
  )
})
