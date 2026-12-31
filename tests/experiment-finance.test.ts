import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { confirmationCoffeebarExperiment, upliftCoffeebarExperiment } from '../lib/coffeebar-v310'
import { hour, type Binding, type Decision, type ExperimentArm } from '../lib/domain'
import { financeControl, importFinance, readFinance } from '../lib/experiment-finance'
import { syncExperimentRevenue } from '../lib/experiment-revenue'
import { Store } from '../lib/store'

const start = Date.UTC(2024, 1, 10)
const iso = (hours: number) => new Date(start + hours * hour).toISOString()
const refund = { refund_id: 'R', amount_cents: 10, occurred_at: iso(100) }
const purchase = { order_id: 'O', amount_cents: 100, paid_at: iso(0), refunds: [refund] }
const statement = (d: Decision, orders: (typeof purchase)[] = [], cost_cents = 0, revision = 1) => ({
  player_key: d.player,
  decision_id: d.id,
  revision,
  cost_cents,
  orders,
})

function fixture(t: TestContext, env: 'test' | 'simulation' = 'simulation', file = ':memory:') {
  const s = new Store(env, file)
  t.after(() => s.db.close())
  const config = confirmationCoffeebarExperiment()
  const b: Binding = {
    id: 'B_finance',
    start,
    end: start + config.validHours * hour,
    paused: false,
    config,
    revision: 1,
    version: 1,
  }
  s.put('binding', b.id, b)
  const time = (hours: number) => s.put('clock', 'time', start + hours * hour)
  time(250)
  const assign = (arm: ExperimentArm) => {
    const action = arm === 'holdout' ? 'no_action' : 'normal'
    const d: Decision = {
      id: 'D_' + arm,
      binding: b.id,
      player: 'P_' + arm,
      at: start,
      end: start + 72 * hour,
      eval: { arm, action, model: 'M000', features: {}, x: [], scores: [], excluded: {} },
      write: 'accepted',
      route: config.run + '|' + action,
      attempts: 1,
      rewards: [],
      gaps: [],
    }
    s.put('decision', d.player, d, b.id)
    return d
  }
  const ai = assign('ai'),
    manual = assign('manual'),
    holdout = assign('holdout')
  const batch = (rows: ReturnType<typeof statement>[], batch_id = 'F1', through = 240) => ({
    source_id: config.source,
    run_id: config.run,
    currency: 'CNY',
    batch_id,
    operator: 'finance',
    reason: 'close',
    complete_through: iso(through),
    rows,
    control: financeControl(rows),
  })
  const post = (body: unknown) => s.tx(() => importFinance(s, b, body))
  const read = (rows = [ai, manual, holdout]) => readFinance(s, b, rows)
  return { s, b, time, ai, manual, holdout, batch, post, read }
}

test('three-arm finance includes organic holdout orders, confirmed zero and costs without a conversion', (t) => {
  const { s, b, ai, manual, holdout, batch, post, read } = fixture(t)
  const zero = statement(ai)
  const cost = statement(manual, [], 30)
  assert.equal(read().status, 'pending')
  assert.equal(read().through, null)
  const subset = batch([zero, cost])
  assert.equal(post(subset).updated, 2)
  assert.equal(read().status, 'pending')
  assert.equal(read([ai, manual]).status, 'ready')
  assert.equal(read().users.has(holdout.id), false)
  const bill = batch([statement(holdout, [purchase], 5)], 'F2')
  assert.deepEqual(bill.control, {
    users: 1,
    orders: 1,
    refunds: 1,
    gross_cents: 100,
    refund_cents: 10,
    cost_cents: 5,
  })
  // Identical order/refund retries count once against independent source totals.
  bill.rows[0].orders = [{ ...purchase, refunds: [refund, refund] }, purchase]
  assert.equal(post(bill).updated, 1)
  assert.equal(post(bill).status, 'duplicate')
  const r = read()
  assert.equal(r.version, 2)
  assert.equal(r.status, 'ready')
  assert.equal(r.through, start + 240 * hour)
  assert.equal(r.requiredThrough, r.through)
  assert.deepEqual(r.users.get(holdout.id), {
    grossCents: 100,
    refundCents: 10,
    revenueCents: 90,
    costCents: 5,
  })
  assert.equal(r.users.get(ai.id)?.revenueCents, 0)
  assert.equal(r.users.get(manual.id)?.costCents, 30)
  assert.deepEqual(r.summary, { assigned: 3, settled: 3, orders: 1, refunds: 1 })
  assert.equal(s.all('audit', b.id).length, 2)
  assert.equal(s.all('event').length, 0)
  assert.deepEqual(s.get('decision', holdout.player, b.id), holdout)
})

test('published JSON examples reconcile first-close and supplemental refund amounts', (t) => {
  const { ai, manual, holdout, post, read } = fixture(t)
  const docs = readFileSync('docs/v350-finance.md', 'utf8')
  const [first, fix] = [...docs.matchAll(/```json\s+([\s\S]+?)\s+```/g)].map((match) =>
    JSON.parse(match[1]),
  )
  assert.deepEqual(post(first), { status: 'accepted', version: 1, updated: 3, duplicate: 0 })
  assert.equal(read().status, 'ready')
  assert.deepEqual(
    [ai, manual, holdout].map((d) => read().users.get(d.id)?.revenueCents),
    [1050, 0, 850],
  )
  assert.equal(post(fix).updated, 1)
  assert.deepEqual(read().summary, { assigned: 3, settled: 3, orders: 2, refunds: 2 })
  assert.deepEqual(
    [ai, manual, holdout].map((d) => read().users.get(d.id)?.revenueCents),
    [950, 0, 850],
  )
})

test('new revisions replace the full statement, stale retries do not revive older numbers', (t) => {
  const { ai, batch, post, read, s, b } = fixture(t)
  const early = batch([statement(ai, [{ ...purchase, refunds: [] }])], 'early', 72)
  assert.equal(post(early).status, 'accepted')
  assert.equal(read([ai]).status, 'pending')
  assert.equal(read([ai]).users.size, 0)
  const next = batch([statement(ai, [purchase], 2, 2)], 'late')
  assert.equal(post(next).status, 'accepted')
  assert.equal(read([ai]).status, 'ready')
  assert.equal(read([ai]).users.get(ai.id)?.revenueCents, 90)
  assert.equal(post({ ...early, batch_id: 'retry' }).status, 'duplicate')
  assert.equal(read([ai]).version, 2)
  const bad = batch([statement(ai, [purchase], 4, 2)], 'conflict')
  assert.equal(post(bad).code, 'FINANCE_REVISION_CONFLICT')
  assert.equal(post(bad).version, 3)
  assert.equal(read([ai]).status, 'blocked')
  assert.equal(read([ai]).users.size, 0)
  assert.equal(post(next).status, 'duplicate')
  assert.equal(read([ai]).status, 'blocked')
  assert.equal(post(batch([statement(ai, [purchase], 4, 3)], 'correct')).version, 4)
  assert.equal(read([ai]).status, 'ready')
  assert.equal(read([ai]).users.get(ai.id)?.costCents, 4)
  assert.equal(s.all('meta', 'experiment-finance:' + b.id + ':history').length, 4)
})

test('conflicting snapshots fail closed for the batch and no ledger rows leak through a partial write', (t) => {
  const { manual, holdout, ai, batch, post, read } = fixture(t)
  const bad = batch([statement(ai, [purchase]), statement(manual, [purchase])])
  assert.equal(post(bad).code, 'FINANCE_OWNER_CONFLICT')
  assert.equal(read().status, 'blocked')
  assert.equal(read().users.size, 0)
  const initial = [statement(manual, [purchase]), statement(ai), statement(holdout)]
  assert.equal(post(batch(initial, 'repaired')).updated, 3)
  assert.equal(read().status, 'ready')
  assert.equal(post(batch([statement(manual, [], 0, 2)], 'void')).updated, 1)
  assert.equal(post(batch([statement(ai, [purchase], 0, 2)], 'move')).code, 'FINANCE_OWNER_CONFLICT')
  assert.equal(read().status, 'blocked')
  const changed = statement(manual, [{ ...purchase, order_id: 'other' }], 0, 3)
  assert.equal(post(batch([changed], 'move_refund')).code, 'FINANCE_OWNER_CONFLICT')
})

test('malformed, unscoped and incomplete statements do not grant financial coverage', (t) => {
  const { s, b, ai, manual, batch, post, read } = fixture(t)
  const rows = [statement(ai)]
  const good = batch(rows)
  assert.throws(
    () => importFinance(s, { ...b, config: upliftCoffeebarExperiment() }, good),
    /FINANCE_NOT_ENABLED/,
  )
  for (const payload of [
    { ...good, currency: '' },
    { ...good, source_id: 'other' },
    { ...good, run_id: 'other' },
    { ...good, rows: [{ ...rows[0], decision_id: manual.id }] },
    { ...good, rows: [] },
    { ...good, rows: [{ ...rows[0], cost_cents: undefined }] },
    { ...good, rows: [{ ...rows[0], cost_cents: 0.01 }] },
    { ...good, complete_through: iso(251) },
    { ...good, rows: [...rows, ...rows] },
  ])
    assert.throws(() => post(payload))
  assert.equal(read().version, 0)
  const invalid = { ...good, control: { ...good.control, orders: 1 } }
  assert.equal(post(invalid).code, 'FINANCE_CONTROL_MISMATCH')
  assert.equal(post(good).code, 'FINANCE_BATCH_CONFLICT')
  assert.equal(read().status, 'blocked')
  assert.equal(post({ ...good, batch_id: 'retry' }).updated, 1)
  assert.equal(read([ai]).status, 'ready')
  assert.equal(post({ ...good, batch_id: 'foreign', currency: 'USD' }).code, 'FINANCE_CURRENCY_MISMATCH')
  assert.equal(read([ai]).status, 'blocked')
  assert.match(read([ai]).reasons.join(' '), /币种异常/)
})

test('order and refund cutoffs are exclusive, over-refunds and reversed watermarks are blocked', (t) => {
  const { ai, batch, post, read } = fixture(t)
  for (const [id, order, code] of [
    ['before', { ...purchase, paid_at: iso(-1) }, 'FINANCE_ORDER_WINDOW'],
    ['late', { ...purchase, paid_at: iso(72) }, 'FINANCE_ORDER_WINDOW'],
    [
      'earlyRefund',
      { ...purchase, refunds: [{ ...refund, occurred_at: iso(-1) }] },
      'FINANCE_REFUND_WINDOW',
    ],
    [
      'lateRefund',
      { ...purchase, refunds: [{ ...refund, occurred_at: iso(240) }] },
      'FINANCE_REFUND_WINDOW',
    ],
    [
      'over',
      { ...purchase, refunds: [refund, { ...refund, refund_id: 'R2', amount_cents: 91 }] },
      'FINANCE_REFUND_EXCEEDS_ORDER',
    ],
    [
      'duplicate',
      { ...purchase, refunds: [refund, { ...refund, amount_cents: 15 }] },
      'FINANCE_DUPLICATE_CONFLICT',
    ],
  ] as const) {
    assert.equal(
      post(batch([statement(ai, [{ ...order, refunds: [...order.refunds] }])], id)).code,
      code,
    )
  }
  assert.equal(post(batch([statement(ai, [purchase])], 'ok')).updated, 1)
  assert.equal(read([ai]).status, 'ready')
  assert.equal(post(batch([statement(ai, [], 0, 2)], 'older', 239)).code, 'FINANCE_COVERAGE_REGRESSED')
  assert.equal(post(batch([statement(ai, [], 0, 3)], 'gap')).code, 'FINANCE_REVISION_GAP')
  assert.equal(read([ai]).status, 'blocked')
})

test('1772 requires the final TA recheck of payment amount and count independently of refunds', (t) => {
  const { holdout, batch, post, read, b } = fixture(t, 'test')
  b.config.experiment!.confirmation!.refundHours = 120
  assert.equal(post(batch([statement(holdout, [purchase])])).updated, 1)
  const checked = start + 240 * hour
  const observed = (cents: number, orders?: number, at = checked) =>
    read([{ ...holdout, experimentRevenue: { cents, orders, checked: at } }])
  assert.equal(read([holdout]).status, 'pending')
  assert.equal(observed(100).status, 'pending')
  assert.equal(observed(100, 1, checked - 1).status, 'pending')
  assert.equal(observed(90, 1).status, 'blocked')
  assert.equal(observed(100, 2).status, 'blocked')
  assert.equal(observed(100, 1).status, 'ready')
  assert.equal(observed(100, 1).users.get(holdout.id)?.revenueCents, 90)
})

test('1772 refreshes legacy totals missing order counts and rejects invalid counts', async (t) => {
  const { s, b, ai, manual, holdout } = fixture(t, 'test')
  const checked = start + 240 * hour
  for (const d of [ai, manual, holdout]) {
    const payment = d === ai ? { cents: 0, checked } : { cents: 0, orders: 0, checked }
    s.put('decision', d.player, { ...d, experimentRevenue: payment }, b.id)
  }
  for (const [orders, cents] of [
    [-1, 0],
    [0.5, 0],
    [NaN, 0],
    [0, 100],
  ]) {
    await assert.rejects(
      syncExperimentRevenue(s, async () => new Map([[ai.id, { orders, cents }]])),
      /PAYMENT_QUERY_INCOMPLETE/,
    )
  }
  let ids: string[] = []
  const result = await syncExperimentRevenue(s, async (rows) => {
    ids = rows.map((x) => x.id)
    return new Map([[ai.id, { orders: 1, cents: 100 }]])
  })
  assert.deepEqual(ids, [ai.id])
  assert.equal(result.queried, 1)
  assert.deepEqual(s.get('decision', ai.player, b.id)?.experimentRevenue, {
    cents: 100,
    orders: 1,
    checked: result.checked,
  })
  assert.equal(
    (
      await syncExperimentRevenue(s, async () => {
        throw Error('unexpected query')
      })
    ).queried,
    0,
  )
})

test('finance endpoint requires feedback auth, rejects hosted use, and commits 409 quarantine', async (t) => {
  const vars = {
    DECISION_DIR: mkdtempSync(join(tmpdir(), 'finance-v350-')),
    FEEDBACK_TOKEN: 'test-feedback',
    ADMIN_TOKEN: 'test-admin',
    HERMES_TOKEN: 'test-hermes',
    NEXT_PUBLIC_NETLIFY_SIMULATION: '0',
  }
  const previous = Object.entries(vars).map(([key]) => [key, process.env[key]] as const)
  t.after(() => {
    for (const [key, value] of previous)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  })
  Object.assign(process.env, vars)
  const { b, ai, batch, read } = fixture(t, 'test', join(vars.DECISION_DIR, 'test.sqlite'))
  const { POST } = await import('../app/api/v1/[...path]/route')
  const path = ['experiments', b.id, 'finance']
  const call = async (body: unknown, token: string, env = 'test') =>
    POST(
      new Request('http://localhost/api/v1/' + path.join('/') + '?env=' + env, {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          authorization: 'Bearer ' + token,
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ path }) },
    )
  const good = batch([statement(ai)])
  for (const token of ['', vars.ADMIN_TOKEN, vars.HERMES_TOKEN])
    assert.equal((await call(good, token)).status, 401)
  assert.equal((await call(good, vars.FEEDBACK_TOKEN, 'simulation')).status, 403)
  assert.equal((await call(good, vars.FEEDBACK_TOKEN)).status, 200)
  assert.equal(read().version, 1)
  assert.equal((await call(batch([statement(ai, [purchase])]), vars.FEEDBACK_TOKEN)).status, 409)
  assert.equal(read().status, 'blocked')
  process.env.NEXT_PUBLIC_NETLIFY_SIMULATION = '1'
  assert.equal((await call(good, vars.FEEDBACK_TOKEN)).status, 403)
})
