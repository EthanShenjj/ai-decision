import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../lib/store'
import { simulate } from '../lib/agent/simulation'
import { planStrategy } from '../lib/agent/agent'
import type { Plan } from '../lib/agent/plan'
import { resolvePopulation } from '../lib/agent/populations'
import { csv } from '../app/ui'
const plan: Plan = {
  name: '资格验证',
  audience: '7天未登录',
  event: 'login',
  hours: 72,
  channels: ['webhook', 'email'],
  features: [],
  algorithm: 'thompson',
  input: 'csv',
  output: 'audiences',
  constraints: '',
  rules: {
    audience: [{ field: 'inactive_days', op: 'gte', value: 7 }],
    frequency: { hours: 168, max: 2 },
    budgets: [{ action: 'email', unitCents: 5, dailyCents: 5 }],
  },
}
const source = {
  kind: 'csv' as const,
  text: csv([
    ['player_key', 'inactive_days', 'email_allowed', 'webhook_allowed', 'contact_hours_ago'],
    ['a', 1, 1, 1, '2;4'],
    ['b', 7, 1, 1, '2;4'],
    ['c', 7, 0, 0, ''],
    ['d', 7, 1, 0, '1;168'],
    ['e', 7, 1, 0, ''],
    ['f', 7, 1, 1, ''],
  ]),
}
test('ordered funnel is exclusive, estimates per-channel costs without reserving or writing', () => {
  const s = new Store('simulation', ':memory:')
  const bigger = structuredClone(plan)
  bigger.rules!.budgets[0].dailyCents = 10
  const changes = () => s.db.prepare('select total_changes() as n').get()?.n
  const before = changes()
  const r = simulate(s, { source, plan: bigger, baseline: plan })
  assert.deepEqual(r.baseline?.totals, {
    input: 6,
    filtered: 1,
    frequency: 1,
    unauthorized: 1,
    budgetBlocked: 1,
    voluntary: 0,
    covered: 2,
    spent: 5,
    unpriced: 1,
  })
  assert.equal(r.baseline?.channels.find((c) => c.id === 'email')?.limited, 2)
  assert.equal(r.current.totals.spent, 10)
  assert.equal(r.current.totals.covered, 3)
  assert.equal(r.current.totals.budgetBlocked, 0)
  assert.equal(changes(), before)
  assert.ok(!JSON.stringify(r).includes('player_key'))
})
test('same population, deterministic sampling, independent budgets and complete partitions', () => {
  const s = new Store('simulation', ':memory:')
  const strategy = { ...plan, output: 'attribute', algorithm: 'contextual', features: ['inactive_days'] }
  const options = { plan: strategy, baseline: strategy, source: { kind: 'sample', size: 1000 } }
  const r = simulate(s, options)
  assert.deepEqual(r.current, r.baseline)
  assert.deepEqual(r.current, simulate(s, options).current)
  const t = r.current.totals
  assert.equal(
    t.covered + t.filtered + t.unauthorized + t.frequency + t.budgetBlocked + t.voluntary,
    1000,
  )
  assert.equal(
    t.covered,
    r.current.channels.reduce((sum, c) => sum + c.count, 0),
  )
  assert.ok(t.voluntary > 0 && t.spent <= 5 && t.frequency > 0)
})
test('CSV uses platform frequency when history is omitted and respects an explicit empty history', () => {
  const s = new Store('simulation', ':memory:')
  s.put('clock', 'time', 123456789)
  for (const b of ['one', 'two'])
    s.db
      .prepare(
        "insert into contact_usage(binding,player,kind,policy,action,at,day,cents) values(?,'a','account_id','p','other',?,'day',0)",
      )
      .run(b, s.now())
  const text = 'player_key,inactive_days,email_allowed,webhook_allowed\na,7,1,0'
  const platform = simulate(s, { plan, source: { kind: 'csv', text } })
  assert.equal(platform.current.totals.frequency, 1)
  const supplied = simulate(s, {
    plan,
    source: { kind: 'csv', text: text.replace('\n', ',contact_hours_ago\n') + ',' },
  })
  assert.equal(supplied.current.totals.covered, 1)
})
test('invalid CSV input aborts the entire simulation, with an actionable row or column', () => {
  const s = new Store('simulation', ':memory:')
  for (const bad of [
    'player_key\na\na',
    'player_key\n',
    'player_key,player_key\na,a',
    'player_key,contact_hours_ago\na,-1',
    'a,b\na,b',
    'player_key\na,b',
  ])
    assert.throws(() => resolvePopulation({ kind: 'csv', text: bad }))
  assert.throws(
    () => simulate(s, { plan, source: { kind: 'csv', text: 'player_key\na' } }),
    /缺少策略字段/,
  )
  assert.throws(
    () => simulate(s, { plan, source: { kind: 'csv', text: source.text.replace('"7"', '"x"') } }),
    /NUMBER_RANGE/,
  )
  assert.throws(() => simulate(s, { plan, source: { kind: 'sample', size: 10001 } }))
})
test('offline conversation keeps simulation data separate from live input and halves budget', async () => {
  const s = new Store('simulation', ':memory:')
  const population = { kind: 'csv', size: 20, active: true }
  const previous = { ...plan, output: 'attribute', input: 'hermes' }
  const current = await planStrategy(s, { population, previous, message: '用上传的CSV试算' })
  assert.ok('plan' in current && current.plan.input === 'hermes' && current.simulation?.source === 'csv')
  const next = await planStrategy(s, {
    population,
    previous: {
      ...previous,
      rules: { ...previous.rules, budgets: [{ action: 'email', unitCents: 1, dailyCents: 100 }] },
    },
    message: '预算减半，与初版对比',
  })
  assert.ok(
    'plan' in next &&
      next.plan.rules?.budgets[0].dailyCents === 50 &&
      next.simulation?.compare === 'initial',
  )
})

test('offline comparisons apply every requested edit without changing unrelated settings', async () => {
  const s = new Store('simulation', ':memory:')
  const population = { kind: 'sample', size: 1000, active: true }
  const initial = await planStrategy(s, {
    message: '召回7天未登录的玩家，Push或短信，观察72小时，每人每周最多2次，短信日预算5元，每条5分',
    population,
  })
  assert.ok('plan' in initial)
  const previous = initial.plan
  const edit = async (message: string) => {
    const reply = await planStrategy(s, { previous, population, message })
    assert.ok('plan' in reply, JSON.stringify(reply))
    return reply
  }
  const combined = await edit('短信预算减半，窗口改为48小时，和上版比较')
  assert.equal(combined.plan.hours, 48)
  assert.equal(combined.plan.rules?.budgets[0].dailyCents, 250)
  assert.equal(combined.simulation?.compare, 'previous')
  const cap = await edit('取消频控，预算翻倍')
  assert.equal(cap.plan.rules?.frequency, null)
  assert.equal(cap.plan.rules?.budgets[0].dailyCents, 1000)
  const removed = await edit('不要短信，比较覆盖')
  assert.deepEqual(removed.plan.channels, ['push'])
  assert.deepEqual(removed.plan.rules?.budgets, [])
  const budget = await edit('把短信预算改为 10 元，和上版比较')
  assert.equal(budget.plan.rules?.budgets[0].dailyCents, 1000)
  assert.equal(budget.plan.rules?.budgets[0].unitCents, 5)
  const cancelled = await edit('取消短信预算，与初版对比')
  assert.deepEqual(cancelled.plan.channels, previous.channels)
  assert.deepEqual(cancelled.plan.rules?.budgets, [])
  const weekly = await planStrategy(s, { previous, population, message: '改成短信每周预算100元' })
  assert.ok('question' in weekly && weekly.question.includes('日预算'))
  const clarified = await planStrategy(s, {
    previous,
    population,
    pending: [{ message: '改成短信每周预算100元', reply: weekly.question }],
    message: '改成每天预算10元',
  })
  assert.ok('plan' in clarified && clarified.plan.rules?.budgets[0].dailyCents === 1000)
  const freq = await edit('每人近 2 天触达不超过 2 次')
  assert.equal(freq.plan.hours, 72)
  assert.deepEqual(freq.plan.rules?.frequency, { hours: 48, max: 2 })
  const rerun = await edit('改成CSV批量，用500名模拟用户试算')
  assert.equal(rerun.plan.input, 'csv')
  assert.equal(rerun.simulation?.source, 'sample')
  assert.equal(rerun.simulation?.size, 500)
  const uploaded = await edit('改为48小时，用上传的 CSV 做对比')
  assert.equal(uploaded.plan.input, 'hermes')
  assert.equal(uploaded.simulation?.source, 'csv')
  assert.equal(uploaded.plan.hours, 48)
  assert.equal((await edit('用 CSV 批量试算')).simulation?.source, 'csv')
  assert.deepEqual(previous.rules?.frequency, { hours: 168, max: 2 })
  assert.equal(previous.rules?.budgets[0].dailyCents, 500)
})
