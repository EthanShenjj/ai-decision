import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planStrategy } from '../lib/agent/agent'
import { example } from '../lib/domain'
import { choose } from '../lib/engine'
import { configure, transport } from '../lib/llm'
import { Store } from '../lib/store'
import { save, publish } from '../lib/service'

process.env.DECISION_DIR = mkdtempSync(join(tmpdir(), 'planner-test-'))
const s = new Store('simulation', ':memory:')
const connection = configure(s, {
  provider: 'custom',
  baseUrl: 'https://agent.invalid/v1',
  apiKey: 'fixture-key',
  model: 'test-model',
  timeout: 10,
}).id
const opts = { connection, consent: true, message: '提高首次付费' }
const plan = {
  name: '首付引导',
  audience: '未付费用户',
  event: 'first_pay',
  hours: 24,
  channels: ['email', 'sms'],
  features: ['segment'],
  algorithm: 'contextual',
  input: 'hermes',
  output: 'attribute',
  constraints: '一周一次',
}
const answer = (args: unknown, name = 'preview_strategy') => ({
  choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }],
})

test('Deep Agents dispatches only planning tools, previews with existing engine and does not write', async (t) => {
  const mock = t.mock.method(
    transport,
    'send',
    async (_settings: unknown, _token: string, body: string) => {
      const payload = JSON.parse(body)
      assert.equal(payload.model, 'test-model')
      assert.deepEqual(
        payload.tools.map((t: { function: { name: string } }) => t.function.name).sort(),
        ['clarify', 'preview_strategy'],
      )
      assert.ok(!body.includes('fixture-key') && !body.includes('P007'))
      assert.ok(body.includes(opts.message))
      return answer(plan)
    },
  )
  const reply = await planStrategy(s, opts)
  assert.equal(mock.mock.callCount(), 1)
  assert.ok('config' in reply)
  assert.equal(reply.config.actions.at(-1)?.id, 'no_action')
  assert.deepEqual(
    reply.preview,
    choose(reply.config, example(reply.config), { id: 'M000', params: {} }, 42),
  )
  assert.equal(s.all('draft').length, 0)
  assert.equal(s.all('binding').length, 0)
  assert.equal(s.all('decision').length, 0)
})
test('clarifications and invalid tool responses never silently create policies', async (t) => {
  await assert.rejects(planStrategy(s, { ...opts, consent: undefined }), /AGENT_CONSENT/)
  const mock = t.mock.method(transport, 'send', async () =>
    answer({ question: '目标是什么？' }, 'clarify'),
  )
  assert.deepEqual(await planStrategy(s, opts), { question: '目标是什么？' })
  for (const invalid of [
    answer(plan, 'task'),
    answer({ ...plan, hours: -1 }),
    answer({ ...plan, property: 'overwrite' }),
    answer({ ...plan, algorithm: 'llm' }),
  ]) {
    mock.mock.mockImplementation(async () => invalid)
    await assert.rejects(planStrategy(s, opts), /AGENT_RESPONSE/)
  }
  mock.mock.mockImplementation(async () => answer({ ...plan, output: 'audiences' }))
  await assert.rejects(planStrategy(s, opts), /AGENT_AUDIENCE/)
})
test('offline edits keep the event, support channel opt-outs and create an editable policy', async () => {
  const initial = await planStrategy(s, {
    message: '召回连续7天未登录的用户，使用 Push 和短信，48小时内登录，短信每天预算200元，每条0.05元',
  })
  assert.ok('config' in initial)
  assert.equal(initial.config.hours, 48)
  assert.deepEqual(initial.config.rules?.budgets, [{ action: 'sms', dailyCents: 20000, unitCents: 5 }])
  const edit = await planStrategy(s, {
    previous: initial.plan,
    message: '去掉短信，窗口改成3天，按全局分配',
  })
  assert.ok('config' in edit)
  assert.equal(edit.config.hours, 72)
  assert.equal(edit.config.event, 'login')
  assert.deepEqual(edit.plan.channels, ['push'])
  assert.equal(edit.config.algorithm, 'thompson')
  const draft = save(s, edit.config, 0)
  assert.equal(
    publish(s, draft.config.id, draft.revision, example(draft.config)).config.brief?.audience,
    '连续 7 天未登录的玩家',
  )
  const sync = await planStrategy(s, { message: '新手激活，TA 分群同步 Webhook 和邮件' })
  assert.ok('config' in sync && sync.config.audienceSync && sync.config.mode === 'batch')
})
test('clarification retains user requirements, separates inactivity from the conversion window', async () => {
  const first = await planStrategy(s, { message: '邮件或Push，36 小时内' })
  assert.ok('question' in first)
  const result = await planStrategy(s, {
    message: '召回 14 天未登录的用户',
    pending: [{ message: '邮件或Push，36 小时内', reply: first.question }],
  })
  assert.ok('config' in result)
  assert.equal(result.plan.audience, '连续 14 天未登录的玩家')
  assert.equal(result.config.hours, 36)
  const sync = await planStrategy(s, { message: '切换为 TA 分群', previous: result.plan })
  assert.ok('config' in sync && sync.config.audienceSync)
  assert.deepEqual(sync.plan.channels, ['webhook', 'email'])
  const off = Object.fromEntries(
    sync.config.actions.filter((a) => a.condition).map((a) => [a.condition, false]),
  )
  assert.equal(
    choose(sync.config, { ...example(sync.config), ...off }, { id: 'M000', params: {} }, 42).action,
    'no_action',
  )
})

test('OpenAI GPT-6.2 Sol uses Responses for planning and validates tool calls', async (t) => {
  const id = configure(s, {
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'fixture-key',
    model: 'gpt-6.2-sol',
    timeout: 30,
  }).id
  const call = { type: 'function_call', name: 'preview_strategy', arguments: JSON.stringify(plan) }
  const mock = t.mock.method(
    transport,
    'send',
    async (_settings: unknown, _token: string, body: string, endpoint: string) => {
      assert.equal(endpoint, '/responses')
      const payload = JSON.parse(body)
      assert.equal(payload.store, false)
      assert.equal(payload.parallel_tool_calls, false)
      assert.equal(payload.tool_choice, 'required')
      assert.equal(payload.input.at(-1).role, 'user')
      assert.deepEqual(payload.tools.map((tool: { name: string }) => tool.name).sort(), [
        'clarify',
        'preview_strategy',
      ])
      assert.ok(!body.includes('fixture-key') && !body.includes('P007'))
      return { status: 'completed', output: [{ type: 'reasoning' }, call] }
    },
  )
  const request = { ...opts, connection: id }
  const reply = await planStrategy(s, request)
  assert.ok('plan' in reply)
  assert.deepEqual(reply.plan, plan)
  for (const result of [
    { status: 'incomplete', output: [call] },
    { status: 'completed', output: [call, call] },
    { status: 'completed', output: [{ ...call, name: 'publish' }] },
  ]) {
    mock.mock.mockImplementation(async () => result)
    await assert.rejects(planStrategy(s, request), /AGENT_RESPONSE/)
  }
})

test('agent asks for a unit price, retains the filter and cap when editing a channel budget', async () => {
  const message = '召回7天未登录的用户，Push 和短信，观察48小时，每人每周最多触达2次，短信每日预算200元'
  const first = await planStrategy(s, { message })
  assert.ok('question' in first && first.question.includes('单价'))
  const second = await planStrategy(s, {
    pending: [{ message, reply: first.question }],
    message: '每条5分',
  })
  assert.ok('config' in second)
  const third = await planStrategy(s, { previous: second.plan, message: '短信每天预算改为100元' })
  assert.ok('config' in third)
  assert.deepEqual(third.plan.channels, ['push', 'sms'])
  assert.deepEqual(third.config.rules, {
    audience: [{ field: 'inactive_days', op: 'gte', value: 7 }],
    frequency: { hours: 168, max: 2 },
    budgets: [{ action: 'sms', dailyCents: 10000, unitCents: 5 }],
  })
  assert.equal(third.config.hours, 48)
})

test('planner checks supplied price, handles a short answer and protects frequency on unrelated edits', async (t) => {
  const structured = {
    ...plan,
    constraints: '',
    rules: {
      audience: [{ field: 'segment', op: 'eq', value: 'VIP' }],
      frequency: { hours: 24, max: 1 },
      budgets: [{ action: 'sms', dailyCents: 500, unitCents: 5 }],
    },
  }
  const mock = t.mock.method(transport, 'send', async () => answer(structured))
  const message = '只给分段为VIP的玩家做首充引导，每人每天最多1次，邮件和短信，短信每日预算5元'
  const first = await planStrategy(s, { ...opts, message })
  assert.ok('question' in first && first.question.includes('单价'))
  const second = await planStrategy(s, {
    ...opts,
    message: '5分',
    pending: [{ message, reply: first.question }],
  })
  assert.ok('config' in second && second.preview.blocked)
  assert.deepEqual(second.config.rules, structured.rules)
  mock.mock.mockImplementation(async () =>
    answer({ ...structured, channels: ['sms'], rules: { ...structured.rules, frequency: null } }),
  )
  const last = await planStrategy(s, { ...opts, previous: second.plan, message: '移除邮件' })
  assert.ok('question' in last && last.question.includes('触达'))
})

test('simulation tool is opt-in, private and keeps the current strategy on read-only requests', async (t) => {
  const data = { ...opts, previous: plan, message: '用上传的人群试算，与初版比较' }
  const population = { kind: 'csv', size: 25, active: true }
  const mock = t.mock.method(
    transport,
    'send',
    async (_settings: unknown, _token: string, body: string) => {
      const payload = JSON.parse(body)
      const sent = JSON.parse(payload.messages.at(-1).content)
      assert.deepEqual(sent.population, population)
      assert.deepEqual(
        payload.tools.map((v: { function: { name: string } }) => v.function.name).sort(),
        ['clarify', 'preview_strategy', 'simulate_strategy'],
      )
      return answer(
        { strategy: null, compare: 'initial', source: 'selected', size: null },
        'simulate_strategy',
      )
    },
  )
  const reply = await planStrategy(s, { ...data, population })
  assert.ok('plan' in reply && reply.simulation?.compare === 'initial')
  assert.deepEqual(reply.plan, plan)
  await assert.rejects(planStrategy(s, { ...data, population: { ...population, text: 'private' } }))
  assert.equal(mock.mock.callCount(), 1)
  mock.mock.mockImplementation(async () =>
    answer({ strategy: null, compare: 'initial', source: 'selected', size: null }, 'simulate_strategy'),
  )
  await assert.rejects(planStrategy(s, data), /AGENT_RESPONSE/)
})
