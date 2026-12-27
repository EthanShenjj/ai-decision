import { test } from 'node:test'
import assert from 'node:assert/strict'
import { template, example, hour, schema, type Policy, type Binding } from '../lib/domain'
import { type Rules, emptyUsage } from '../lib/constraints'
import { candidates, choose } from '../lib/engine'
import { Store } from '../lib/store'
import { prepare, finish, precompute, bindBatch, save, publish, webhook } from '../lib/service'
import { usageReader, refreshEligibility } from '../lib/quota'
import { decideLLM } from '../lib/llm'
import { ingest, settle } from '../lib/feedback'
import { simulatedBranch } from '../lib/paths'

const start = Date.parse('2026-01-01T23:00:00+08:00')
const rules: Rules = {
  audience: [{ field: 'inactive_days', op: 'gte', value: 7 }],
  frequency: { hours: 168, max: 1 },
  budgets: [{ action: 'sms', dailyCents: 5, unitCents: 5 }],
}
const p: Policy = { ...template, rules, algorithm: 'thompson' }
const row = (player: string) => ({
  player_key: player,
  inactive_days: '7',
  sms_allowed: true,
  push_allowed: false,
})
function setup() {
  const s = new Store('simulation', ':memory:')
  s.put('clock', 'time', start)
  function launch(config: Policy) {
    const d = save(s, config, s.get('draft', config.id)?.revision ?? 0)
    return publish(s, config.id, d.revision, example(config))
  }
  function take(b: Binding, id: string, preview = false, days = 7) {
    const input = {
      params: { run_id: b.config.run },
      custom_params: { ...row(id), inactive_days: days },
    }
    return s.tx(() => prepare(s, b.id, input, 1, 'request', preview, { simulationSeed: seed }))
  }
  return { s, launch, take }
}
const model = { id: 'M000', params: {} }
const seed = Array.from({ length: 100 }, (_, i) => i + 1).find(
  (i) => choose(p, row('a'), model, i).action === 'sms',
)!
test('eligibility filters before scoring and does not change the learning vector', () => {
  const policy: Policy = {
    ...p,
    rules: {
      ...rules,
      audience: [
        ...rules.audience,
        { field: 'total_pay', op: 'lte', value: 10 },
        { field: 'segment', op: 'eq', value: 'A' },
      ],
    },
  }
  const input = { ...row('a'), total_pay: '10', segment: 'A' }
  const pass = choose(policy, input, model, seed)
  assert.equal(pass.action, 'sms')
  assert.deepEqual(pass.x, [])
  for (const bad of [
    { total_pay: 11 },
    { segment: 'B' },
    { inactive_days: 6 },
    { total_pay: undefined },
  ]) {
    const blocked = choose(policy, { ...input, ...bad }, model, seed)
    assert.ok(blocked.blocked)
    assert.equal(blocked.action, 'no_action')
    assert.match(blocked.excluded.sms, /人群/)
  }
  const low = candidates(p, { ...input, push_allowed: true }, { contacts: 0, spent: { sms: 1 } })
  assert.deepEqual(
    low.actions.map((a) => a.id),
    ['push', 'push_reward', 'no_action'],
  )
  assert.match(low.excluded.sms, /预算/)
  assert.equal(choose(p, input, model, seed, { contacts: 1, spent: {} }).blocked, true)
  for (const change of [
    { budgets: [...rules.budgets, ...rules.budgets] },
    { budgets: [{ ...rules.budgets[0], unitCents: 0 }] },
    { audience: [...rules.audience, { field: 'inactive_days', op: 'lte', value: 5 }] },
  ])
    assert.equal(schema.safeParse({ ...p, rules: { ...rules, ...change } }).success, false)
})
test('read-only preview, pending, rejection, retry, accepted replay and ambiguous outcomes', () => {
  const { s, launch, take } = setup(),
    b = launch(p)
  const usage = () => usageReader(s, p).read('a')
  assert.equal(take(b, 'a', true).d?.eval.blocked, false)
  assert.deepEqual(usage(), emptyUsage())
  const job = take(b, 'a')
  assert.deepEqual(usage(), { contacts: 1, spent: { sms: 5 } })
  assert.equal(take(b, 'a').item.error, 'WRITE_IN_PROGRESS')
  assert.equal(take(b, 'b').d?.eval.action, 'no_action')
  s.tx(() => finish(s, job, 'rejected'))
  assert.deepEqual(usage(), emptyUsage())
  assert.equal(take(b, 'a', false, 1).item.error, 'CONSTRAINT_CHANGED')
  const retry = take(b, 'a')
  s.tx(() => finish(s, retry, 'accepted'))
  assert.equal(take(b, 'a').d?.id, job.d?.id)
  assert.deepEqual(usage(), { contacts: 1, spent: { sms: 5 } })
  s.put('clock', 'time', start + hour)
  const job2 = take(b, 'c')
  s.tx(() => finish(s, job2, 'unknown'))
  const last = take(b, 'c')
  s.tx(() => finish(s, last, 'rejected'))
  assert.deepEqual(usageReader(s, p).read('c'), { contacts: 1, spent: { sms: 5 } })
})
test('same strategy across versions shares spend, cross-strategy cap expires at the exact rolling boundary', () => {
  const { s, launch, take } = setup(),
    b = launch(p)
  const job = take(b, 'a')
  s.tx(() => finish(s, job, 'accepted'))
  const next = launch({ ...p, run: 'R02' })
  assert.match(take(next, 'b').d!.eval.excluded.sms, /预算/)
  const other = launch({ ...p, id: 'other', property: 'other_route' })
  assert.match(take(other, 'a').d!.eval.excluded.sms, /频控/)
  assert.equal(usageReader(s, { ...p, identityType: 'distinct_id' }).read('a').contacts, 0)
  s.put('clock', 'time', start + hour)
  assert.deepEqual(usageReader(s, p).read('a'), { contacts: 1, spent: {} })
  s.put('clock', 'time', start + 168 * hour)
  assert.deepEqual(usageReader(s, p).read('a'), emptyUsage())
  assert.equal(take(next, 'a').d?.eval.action, 'sms')
})

test('a forced skip can settle without reporting a nonexistent training snapshot', () => {
  const { s, launch, take } = setup()
  const b = launch(p)
  const blocked = take(b, 'filtered', false, 1)
  finish(s, blocked, 'accepted')
  s.put('clock', 'time', start + p.hours * hour)
  ingest(s, {
    source_id: p.source,
    population_id: p.population,
    event_name: p.event,
    batch_id: 'filtered',
    is_complete: true,
    events: [],
    coverage_start: new Date(start).toISOString(),
    coverage_end: new Date(s.now()).toISOString(),
  })
  assert.equal(settle(s), 1)
  const decision = s.get('decision', 'filtered', b.id)!
  assert.match(simulatedBranch(p, decision, undefined, 'current').label, /规则拦截/)
  assert.equal(simulatedBranch(p, decision, undefined, 'old').outcome, 'unmatched')
  assert.match(decision.rewards[0].model, /未训练/)
  assert.equal(s.all('model', b.id).length, 0)
})
test('CSV simulates spend in file order, live eligibility is checked again when the predictions activate', () => {
  const { s, launch, take } = setup(),
    b = launch({ ...p, mode: 'batch' })
  const rows = Array.from({ length: 32 }, (_, i) => row('csv' + i))
  const trial = precompute(s, b, rows, 'trial', true)
  assert.equal(trial.rows.filter((r) => r.eval?.action === 'sms').length, 1)
  assert.match(trial.rows.at(-1)!.eval!.excluded.sms, /预算/)
  const batch = precompute(s, b, rows, 'file')
  const id = batch.rows.find((r) => r.eval?.action === 'sms')!.player
  bindBatch(s, b, batch.id, b.version)
  assert.deepEqual(usageReader(s, p).read(id), emptyUsage())
  assert.match(take(b, id, true, 1).d!.eval.excluded.sms, /人群/)
  const other = launch({ ...p, id: 'other', property: 'other_route' })
  assert.equal(take(other, id).d?.eval.action, 'sms')
  const final = take(b, id).d!.eval
  assert.equal(final.action, 'no_action')
  assert.match(final.excluded.sms, /频控/)
  assert.equal(usageReader(s, p).read(id).spent.sms, undefined)
})
test('LLM cannot select a blocked path or bypass a concurrent quota change', async () => {
  const { s } = setup()
  const policy: Policy = {
    ...p,
    algorithm: 'llm',
    llm: { connection: 'none', confirmed: true, instructions: 'test', fields: [] },
  }
  const result = await decideLLM(s, policy, { ...row('a'), inactive_days: 1 })
  assert.ok(result.blocked && !result.llm)
  const earlier = choose(p, row('a'), model, seed)
  const late = refreshEligibility(policy, earlier, row('a'), { contacts: 0, spent: { sms: 5 } })
  assert.equal(late.action, 'no_action')
  assert.match(late.excluded.sms, /预算/)
})

test('audience sync rechecks capacity atomically and is idempotent on success', async () => {
  const { audiencePolicy } = await import('../lib/paths')
  const { syncBatch } = await import('../lib/audiences')
  const { s, launch, take } = setup()
  const config: Policy = {
    ...audiencePolicy('thompson'),
    rules: { ...rules, budgets: [{ action: 'email', unitCents: 3, dailyCents: 6 }] },
  }
  const b = launch(config)
  const rows = ['first', 'second', 'third'].map((player_key) => ({
    player_key,
    email_allowed: true,
    inactive_days: 7,
  }))
  const batch = precompute(s, b, rows, 'test')
  assert.deepEqual(
    batch.rows.map((r) => r.eval?.action),
    ['email', 'email', 'no_action'],
  )
  const other = launch(p)
  const competing = take(other, 'second')
  await assert.rejects(syncBatch(s, b.id, batch.id), /CONSTRAINT_CHANGED/)
  assert.deepEqual(usageReader(s, config).read('first'), emptyUsage())
  s.tx(() => finish(s, competing, 'rejected'))
  for (let i = 0; i < 2; i++) assert.equal((await syncBatch(s, b.id, batch.id)).status, 'ready')
  assert.deepEqual(usageReader(s, config).read('second'), { contacts: 1, spent: { email: 6 } })
  assert.equal(usageReader(s, config).read('third').contacts, 0)
})
test('unpriced historical contacts count for frequency without inferring spend', () => {
  const { s, launch, take } = setup(),
    b = launch({ ...p, rules: undefined })
  const job = take(b, 'old')
  s.tx(() => finish(s, job, 'accepted'))
  s.db.exec('DELETE FROM contact_usage')
  s.indexHistoricalContacts()
  s.indexHistoricalContacts()
  assert.deepEqual(usageReader(s, p).read('old'), { contacts: 1, spent: { sms: 0 } })
})

test('gateway errors retain quota until an explicit rejection and ambiguous retries stay reserved', async (t) => {
  const settings = {
    TA_TEST_ENABLED: 'yes',
    TA_TEST_GATEWAY: 'https://gateway.invalid',
    TA_TEST_TOKEN: 'fixture',
  }
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = value
  }
  const s = new Store('test', ':memory:')
  t.after(() => s.db.close())
  s.now = () => start
  const policy = { ...p, mode: 'batch' as const }
  save(s, policy, 0)
  const b = publish(s, p.id, 1, row('a'))
  const data = precompute(s, b, [row('a')], 'quota')
  data.rows[0].eval = choose(policy, row('a'), model, seed)
  s.put('batch', data.id, data, b.id)
  bindBatch(s, b, data.id, 1)
  const responses = [
    Response.json({ accepted: false }),
    Response.json({}, { status: 503 }),
    Response.json({ accepted: false }),
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift()!)
  const call = async () =>
    (await webhook(s, b.id, [{ params: { run_id: p.run }, custom_params: row('a') }])).data.fail_list[0]
      .message
  assert.equal(await call(), 'WRITE_REJECTED')
  assert.deepEqual(usageReader(s, p).read('a'), emptyUsage())
  assert.equal(await call(), 'WRITE_TIMEOUT')
  assert.deepEqual(usageReader(s, p).read('a'), { contacts: 1, spent: { sms: 5 } })
  assert.equal(await call(), 'WRITE_REJECTED')
  assert.deepEqual(usageReader(s, p).read('a'), { contacts: 1, spent: { sms: 5 } })
})
