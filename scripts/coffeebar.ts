// Fully synthetic. The only file input is the local report template.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolvePopulation, templateColumns } from '../lib/agent/populations'
import { hour, revenueReward, schema, template, type Evaluation, type Policy } from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { costFor, pricing } from '../lib/profit'

const seed = 20261226
const train = 80000
const test = 20000
const hours = 72
const capCents = 10000
const at = Date.parse('2026-12-22T10:00:00+08:00')
const path = 'examples/coffeebar/'
const data = '.data/coffeebar/synthetic/'
mkdirSync(data, { recursive: true })
const actions = [
  { id: 'menu', name: '新品推送', condition: 'push_allowed' },
  { id: 'member', name: '会员进度邮件', condition: 'email_allowed' },
  { id: 'cart', name: '加购提醒', condition: 'cart_allowed' },
  { id: 'gift', name: '赠品短信', condition: 'sms_allowed' },
  { id: 'no_action', name: '不触达', condition: '' },
] as const
type Action = (typeof actions)[number]['id']
const strategies = [
  { id: 'personal', name: '个性化净收益' },
  { id: 'conversion', name: '个性化转化率' },
  { id: 'global', name: '全局净收益' },
  { id: 'rules', name: '运营规则' },
  { id: 'random', name: '均匀随机' },
  { id: 'none', name: '全部不触达' },
] as const
type Strategy = (typeof strategies)[number]['id']

// Hypotheses, in action order. A zero in column three means no abandoned cart.
// None of these rates, tickets or authorization draws comes from a user table.
const segments = [
  {
    id: 'first',
    name: '首单新客',
    share: 25,
    rates: [0.175, 0.115, 0, 0.21, 0.095],
    tickets: [18, 23, 28, 34],
  },
  {
    id: 'near',
    name: '临近升级',
    share: 18,
    rates: [0.21, 0.3, 0, 0.32, 0.205],
    tickets: [26, 35, 42, 52],
  },
  {
    id: 'basket',
    name: '加购未付',
    share: 17,
    rates: [0.195, 0.192, 0.32, 0.33, 0.16],
    tickets: [19, 26, 34, 46, 59],
  },
  {
    id: 'sleep',
    name: '沉默会员',
    share: 22,
    rates: [0.048, 0.046, 0, 0.12, 0.03],
    tickets: [20, 24, 29, 36],
  },
  {
    id: 'regular',
    name: '高频熟客',
    share: 18,
    rates: [0.36, 0.365, 0, 0.413, 0.38],
    tickets: [24, 30, 34, 45, 52],
  },
]
const costs = [
  { action: 'menu', channelCents: 1 },
  { action: 'member', channelCents: 2 },
  { action: 'cart', channelCents: 1 },
  { action: 'gift', smsCents: 6, giftCents: 900 },
]
const personal = schema.parse({
  ...template,
  id: 'cb_synthetic',
  name: 'CoffeeBar · 72 小时复购',
  point: 'coffee_repeat',
  source: 'cb_synthetic',
  population: 'cb_synthetic_R01',
  property: 'ai_cb_synthetic',
  event: 'order_payment_succeeded',
  hours,
  actions,
  revenue: { capCents, costs },
  features: [
    {
      name: 'customer_stage',
      type: 'enum',
      values: segments.map((s) => s.name),
      max: 1,
      required: true,
    },
    ...actions
      .filter((a) => a.condition)
      .map((a) => ({
        name: a.condition,
        type: 'bool',
        values: [],
        max: 1,
        required: true,
        eligibilityOnly: true,
      })),
  ],
})
const globalPolicy = schema.parse({ ...personal, algorithm: 'thompson' })
const conversion = schema.parse({ ...personal, revenue: undefined })
const uniform = schema.parse({ ...conversion, algorithm: 'random' })
const empty = { id: 'M000', params: {} }
const actionIds = actions.map((a) => a.id)
const prices = Object.fromEntries(actionIds.map((id) => [id, pricing(personal, id)]))
const profileDraw = random(seed)
const responseDraw = random(seed + 1)
const policyDraw = random(seed + 2)
const integer = (lo: number, hi: number) => lo + Math.floor(profileDraw() * (hi - lo + 1))
const simulationSeed = () => Math.floor(policyDraw() * 2 ** 32)

function member(index: number) {
  let bin = integer(1, 100)
  const segment = segments.find((g) => (bin -= g.share) <= 0)!
  const { id, name } = segment
  const key = 'SIMCB' + String(index + 1).padStart(6, '0')
  const orders = id === 'first' ? 1 : id === 'regular' ? integer(20, 90) : integer(2, 19)
  const days =
    id === 'basket'
      ? 0
      : id === 'sleep'
        ? integer(21, 90)
        : id === 'regular'
          ? integer(0, 3)
          : integer(1, 14)
  const progress = id === 'near' ? integer(85, 99) : id === 'first' ? integer(5, 25) : integer(10, 84)
  const cart = id === 'basket'
  const push = profileDraw() < 0.73,
    email = profileDraw() < 0.61,
    sms = profileDraw() < 0.46
  const features = {
    customer_stage: name,
    push_allowed: push,
    email_allowed: email,
    cart_allowed: cart && push,
    sms_allowed: sms,
  }
  const total = orders * integer(19, 48)
  return { key, segment, orders, days, progress, cart, total, features }
}
type Person = ReturnType<typeof member>
function scenario(person: Person) {
  const { rates, tickets } = person.segment
  // Use one latent response per person for paired evaluation. A policy only
  // receives the pre-decision features, never this response or a future event.
  const roll = responseDraw()
  const ticket = tickets[Math.floor(responseDraw() * tickets.length)] * 100
  const redeems = responseDraw() < 0.8
  const delay = Math.floor(responseDraw() * hours * hour)
  return (action: Action, noEffect = false) => {
    const paid = roll < rates[noEffect ? 4 : actionIds.indexOf(action)]
    const gross = paid ? ticket : 0
    const giftCents = action === 'gift' && paid && redeems ? 900 : 0
    const cost = costFor(prices[action], 1, +paid, { giftCents }).totalCents
    return { action, gross, cost, net: gross - cost, giftCents, delay }
  }
}

// Only the selected arm has a training label. With one categorical predictor
// we can weight identical observations exactly, as in compare-v201.ts.
const counts = new Map<string, Observation>()
const profiles = [
  'player_key,split,customer_stage,order_count,inactive_days,member_progress,cart_abandoned,total_pay,push_allowed,email_allowed,sms_allowed,cart_allowed',
]
const history = ['player_key,action,usable,amount_cents,gift_cost_cents,cost_cents']
function profile(i: number) {
  const p = member(i),
    f = p.features
  profiles.push(
    [
      p.key,
      i < train ? 'train' : 'test',
      p.segment.name,
      p.orders,
      p.days,
      p.progress,
      +p.cart,
      p.total,
      +f.push_allowed,
      +f.email_allowed,
      +f.sms_allowed,
      +f.cart_allowed,
    ].join(','),
  )
  return p
}
for (let i = 0; i < train; i++) {
  const p = profile(i)
  const e = choose(uniform, p.features, empty, simulationSeed())
  const { action, gross, giftCents, cost } = scenario(p)(e.action as Action)
  history.push([p.key, action, +!e.blocked, gross, giftCents, cost].join(','))
  if (e.blocked) continue
  const key = [p.segment.id, action, gross, giftCents].join('/')
  const prev = counts.get(key)
  if (prev) prev.weight!++
  else
    counts.set(key, {
      action,
      features: p.features,
      fold: false,
      weight: 1,
      value: revenueReward(gross, capCents),
      paidCosts: { giftCents },
    })
}
const observed = [...counts.values()]
const usable = observed.reduce((n, r) => n + r.weight!, 0)
function trainModel(p: Policy) {
  const rows = p.revenue ? observed : observed.map((r) => ({ ...r, value: Number(r.value > 0) }))
  return { id: 'M001', ...fitModel(p, rows) }
}
const model = trainModel(personal)
const payModel = trainModel(conversion)
const globalModel = trainModel(globalPolicy)

function rule(p: Person): Action {
  const f = p.features
  if (f.cart_allowed) return 'cart'
  if (p.days >= 21 && f.sms_allowed) return 'gift'
  if (p.progress >= 85 && f.email_allowed) return 'member'
  return f.push_allowed ? 'menu' : 'no_action'
}
function sample(p: Person, e: Evaluation) {
  return {
    key: p.key,
    stage: p.segment.name,
    orders: p.orders,
    days: p.days,
    progress: p.progress,
    cart: p.cart,
    action: e.action,
    scores: e.scores.map((s) => ({
      id: s.id,
      expectedCents: s.expectedCents!,
      expectedCostCents: s.expectedCosts!.totalCents,
      netCents: s.netCents!,
      drawCents: s.draw * capCents,
    })),
    excluded: Object.fromEntries(
      Object.keys(e.excluded).map((id) => [
        id,
        id === 'cart' && !p.cart
          ? '无待支付购物车'
          : id === 'member'
            ? '未授权邮件'
            : id === 'gift'
              ? '未授权短信'
              : '未授权推送',
      ]),
    ),
  }
}
function metrics() {
  return {
    n: 0,
    paid: 0,
    gross: 0,
    cost: 0,
    net: 0,
    allocation: Object.fromEntries(actionIds.map((id) => [id, 0])),
  }
}
const groups = [{ id: 'all', name: '全部会员' }, ...segments].map(({ id, name }) => ({
  id,
  name,
  forced: 0,
  metrics: Object.fromEntries(strategies.map((s) => [s.id, metrics()])),
  samples: [] as ReturnType<typeof sample>[],
}))
const evaluation = [
  [
    'player_key',
    'seed',
    ...strategies.flatMap((s) =>
      ['action', 'amount_cents', 'cost_cents', 'net_cents'].map((k) => s.id + '_' + k),
    ),
  ].join(','),
]
const events = ['event_id,player_key,event_name,occurred_at,amount_cents,gift_cost_cents']
const batch = ['player_key,customer_stage,push_allowed,email_allowed,cart_allowed,sms_allowed']
const agent = [templateColumns.join(',')]
let noEffectCost = 0
for (let i = train; i < train + test; i++) {
  const p = profile(i),
    f = p.features
  const draw = simulationSeed()
  const decision = choose(personal, f, model, draw)
  const choices: Record<Strategy, string> = {
    personal: decision.action,
    conversion: choose(conversion, f, payModel, draw).action,
    global: choose(globalPolicy, f, globalModel, draw).action,
    rules: rule(p),
    random: choose(uniform, f, empty, draw).action,
    none: 'no_action',
  }
  const result = scenario(p)
  const groupsForPerson = [groups[0], groups.find((g) => g.id === p.segment.id)!]
  for (const g of groupsForPerson) {
    if (decision.blocked) g.forced++
    if (g.samples.length < 3) g.samples.push(sample(p, decision))
  }
  const row = [p.key, String(draw)]
  for (const s of strategies) {
    const action = choices[s.id] as Action
    assert.ok(actionIds.includes(action) && !decision.excluded[action])
    const { gross, cost, net, giftCents, delay } = result(action)
    for (const group of groupsForPerson) {
      const m = group.metrics[s.id]
      m.n++
      m.paid += Number(gross > 0)
      m.gross += gross
      m.cost += cost
      m.net += net
      m.allocation[action]++
    }
    row.push(action, String(gross), String(cost), String(net))
    if (s.id === 'personal') {
      if (gross > 0)
        events.push(
          [
            'O' + p.key,
            p.key,
            personal.event,
            new Date(at + delay).toISOString(),
            gross,
            giftCents,
          ].join(','),
        )
      const neutral = result(action, true)
      assert.equal(neutral.gross, result('no_action').gross)
      noEffectCost += neutral.cost
    }
  }
  evaluation.push(row.join(','))
  if (i < train + 5000) {
    batch.push(
      [p.key, f.customer_stage, +f.push_allowed, +f.email_allowed, +f.cart_allowed, +f.sms_allowed].join(
        ',',
      ),
    )
    agent.push(
      [
        p.key,
        p.days,
        p.total,
        p.days >= 21 ? 'B' : 'A',
        +f.push_allowed,
        +f.sms_allowed,
        +f.email_allowed,
        0,
        0,
        '',
      ].join(','),
    )
  }
}
const summary = [
  ['group', 'strategy', 'members', 'paid', 'gross_cents', 'cost_cents', 'net_cents', ...actionIds].join(
    ',',
  ),
]
for (const g of groups)
  for (const s of strategies) {
    const m = g.metrics[s.id]
    assert.equal(m.net, m.gross - m.cost)
    assert.equal(
      m.n,
      Object.values(m.allocation).reduce((a, b) => a + b, 0),
    )
    if (g.id === 'all') assert.equal(m.n, test)
    summary.push(
      [
        g.name,
        s.name,
        m.n,
        m.paid,
        m.gross,
        m.cost,
        m.net,
        ...actionIds.map((a) => m.allocation[a]),
      ].join(','),
    )
  }
const report = {
  seed,
  train,
  usable,
  test,
  hours,
  decisionAt: at,
  actions,
  strategies,
  groups,
  noEffectCost,
}
const csv = (rows: string[]) => rows.join('\n') + '\n'
assert.equal(profiles.length, train + test + 1)
assert.equal(events.length - 1, groups[0].metrics.personal.paid)
assert.equal(resolvePopulation({ kind: 'csv', text: csv(agent) }).members.length, 5000)
for (const [name, rows] of Object.entries({ profiles, history, evaluation, events }))
  writeFileSync(data + name + '.csv', csv(rows))
for (const [name, rows] of Object.entries({ summary, 'agent-5000': agent, 'features-5000': batch }))
  writeFileSync(path + name + '.csv', csv(rows))
const json = (obj: unknown) => JSON.stringify(obj, null, 2) + '\n'
writeFileSync(path + 'policy.json', json(personal))
writeFileSync(data + 'model.json', json({ ...model, n: usable }))
writeFileSync(data + 'report.json', json(report))
console.log({ seed, train, usable, test, noEffectCost })
console.log(summary.slice(0, 7).join('\n'))
if (!process.argv.includes('--data-only')) {
  const html = readFileSync('scripts/coffeebar-report.html', 'utf8')
  assert.ok(html.includes('/*DATA*/null'))
  writeFileSync('docs/coffeebar.html', html.replace('/*DATA*/null', JSON.stringify(report)))
}
