import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { upliftCoffeebarExperiment } from '../lib/coffeebar-v310'
import { referenceReplay1772, replayStart as at } from '../lib/coffeebar-replay'
import { day, hour, example } from '../lib/domain'
import { paymentReader, paymentSql, syncExperimentRevenue } from '../lib/experiment-revenue'
import { syncCoffeebar } from '../lib/coffeebar-sync'
import { experimentArm } from '../lib/experiment'
import { finish, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
const end = at + 3 * day,
  now = end + hour
const w = { id: 'D1', player: 'p1', at, end }
const output = (...rows: unknown[][]) => ({ has_more: false, returned_rows: rows.length, rows })

test('1772 payment reader deduplicates orders and bounds payment time independently of login', async () => {
  const sql = paymentSql([w], now)
  for (const fragment of [
    "'2026-12-25 17:00:00.000'",
    "'2026-12-28 17:00:00.000'",
    "'2026-12-28 18:00:00.000'",
    "currency = 'CNY'",
    'GROUP BY uid, oid',
    'min(cents) <> max(cents)',
    'round(pay_amount*100)',
    'o.ts<t.hi',
    'o.ts>=t.lo',
    'count_if(o.invalid)',
    'order_payment_succeeded',
  ])
    assert.ok(sql.includes(fragment), fragment)
  assert.doesNotMatch(sql, /login|order_amount_cents/)
  assert.throws(() => paymentSql([{ ...w, player: "x'" }], now), /PAYMENT_WINDOW/)
  assert.throws(() => paymentSql([w], end - 1), /PAYMENT_WINDOW/)
  let pages = 0
  const query = paymentReader(async (args) => {
    assert.equal(args[args.indexOf('--project-id') + 1], '1772')
    const result = pages++
      ? [['D100', 1, 0, 0, 0, end]]
      : Array.from({ length: 100 }, (_, i) => ['D' + i, '1', '3', '500', '0', String(end)])
    return output(...result.reverse())
  })
  const result = await query(
    Array.from({ length: 101 }, (_, i) => ({ ...w, id: 'D' + i, player: 'p' + i })),
    now,
  )
  assert.equal(pages, 2)
  assert.deepEqual(result.get('D1'), { orders: 3, cents: 500 })
  assert.deepEqual(result.get('D100'), { orders: 0, cents: 0 })
})
test('1772 refuses stale streams, incomplete pages, identity or amount ambiguity and unsafe cents', async () => {
  const row = ['D1', 1, 1, 500, 0, end]
  for (const data of [
    output(),
    { ...output(row), has_more: true },
    output(['D1', 1, 0, 10, 0, end]),
    output(['D1', 1, 1, 1, 1, end]),
    output(['D1', 0, 0, 0, 0, end]),
    output(['D1', 1, 0, 0, 0, end - 1]),
    output(['D1', 1, 1, 1, 0, now]),
    output(['D2', 1, 1, 1, 0, end]),
    ...[-2, 1.1, null, '9007199254740992'].map((value) => output(['D1', 1, 1, value, 0, end])),
  ]) {
    await assert.rejects(paymentReader(async () => data)([w], now), /PAYMENT_/)
  }
})
function fixture(t: TestContext) {
  const s = new Store('test', ':memory:')
  const prev = process.env
  process.env = { ...prev, TA_PROFILE_PROJECT_ID: '1772' }
  t.after(() => {
    s.db.close()
    process.env = prev
  })
  s.now = () => at
  const p = upliftCoffeebarExperiment()
  p.validHours = 1
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  const players: string[] = []
  let n = 0
  for (const arm of ['ai', 'manual', 'holdout']) {
    let id
    do {
      id = 'demo-' + ++n
    } while (experimentArm(p.experiment!, b.id, id) !== arm)
    players.push(id)
    process.env.TA_PROFILE_ACCOUNTS = players.join(',')
    const job = prepare(
      s,
      b.id,
      { params: { run_id: p.run }, custom_params: { ...example(p), player_key: id } },
      n,
      'R',
    )
    assert.equal(job.item.error, undefined)
    finish(s, job, arm === 'manual' ? 'rejected' : 'accepted')
  }
  s.now = () => now
  return { s, b, all: () => s.all('decision', b.id) }
}
test('ITT includes rejected assignments and silence, updates late orders and preserves concurrent receipts', async (t) => {
  const { s, b, all } = fixture(t)
  const none = async () => {
    throw Error('unexpected query')
  }
  s.now = () => end + hour / 4 - 1
  assert.equal((await syncExperimentRevenue(s, none)).queried, 0)
  s.now = () => now
  const result = await syncExperimentRevenue(s, async (rows) => {
    const d = all()[0]
    s.put('decision', d.player, { ...d, delivery: 'failed' }, b.id)
    return new Map(rows.map(({ id }) => [id, { orders: 0, cents: 0 }]))
  })
  assert.equal(result.queried, 3)
  assert.equal(all()[0].delivery, 'failed')
  assert.ok(all().every((d) => d.experimentRevenue?.cents === 0))
  s.now = () => end + 7 * day
  await syncExperimentRevenue(
    s,
    async (rows) => new Map(rows.map(({ id }) => [id, { orders: 1, cents: 3900 }])),
  )
  assert.ok(all().every((d) => d.experimentRevenue?.cents === 3900))
  assert.equal((await syncExperimentRevenue(s, none)).queried, 0)
  assert.equal(s.model(b.id).n, 0)
})
test('payment correction fails closed on partial results or a changed assignment', async (t) => {
  const { s, b, all } = fixture(t)
  await syncExperimentRevenue(
    s,
    async (rows) => new Map(rows.map(({ id }) => [id, { orders: 1, cents: 100 }])),
  )
  await assert.rejects(
    syncExperimentRevenue(s, async () => new Map()),
    /PAYMENT_QUERY_INCOMPLETE/,
  )
  assert.ok(all().every((d) => !d.experimentRevenue))
  await assert.rejects(
    syncExperimentRevenue(s, async (rows) => {
      const d = all().at(-1)!
      s.put('decision', d.player, { ...d, id: 'other' }, b.id)
      return new Map(rows.map(({ id }) => [id, { orders: 1, cents: 3900 }]))
    }),
    /PAYMENT_STATE_CHANGED/,
  )
  assert.ok(all().every((d) => !d.experimentRevenue))
})
test('V3.4 reference totals are anonymous, cohort matched, and never create a treatment estimate', async (t) => {
  const prev = process.env
  process.env = {
    ...prev,
    TA_CLUSTER_PROJECT_ID: '1772',
    TA_CLUSTER_ENABLED: 'yes',
    TA_CLUSTER_HOST: 'https://web-ta-demo.thinkingdata.cn',
    TA_CLUSTER_ACCOUNTS: 'demo-a',
    TA_CLUSTER_ENTITY_ID: '1',
  }
  t.after(() => {
    process.env = prev
  })
  t.mock.method(Date, 'now', () => end + day)
  const read = (n: number) =>
    referenceReplay1772(
      async (args) => {
        const sql = JSON.parse(args[args.indexOf('--definition') + 1]).sql as string
        if (!sql.includes('pay_amount'))
          return output([2, 1, 11, 0, 79, 80, end], [2, 1, 11, 1, 1, 80, end])
        assert.doesNotMatch(sql.slice(sql.lastIndexOf('SELECT')), /uid|account_id|user_id/)
        return output([n, 2, 3, 1800, 0, end])
      },
      true,
      false,
      false,
      true,
    )
  const r = await read(80)
  assert.equal(r.hits, 1)
  assert.deepEqual(r.payment, { payers: 2, orders: 3, revenueCents: 1800 })
  assert.equal(r.training, 0)
  assert.equal(r.impact?.status, 'blocked')
  assert.equal(r.impact?.conversions, null)
  assert.equal(r.impact?.revenueCents, null)
  assert.equal(r.impact?.roi, null)
  assert.equal(r.uplift!.fallback + r.uplift!.probe, r.arms[0].assigned)
  assert.ok(r.arms.every((a) => !('converted' in a)))
  await assert.rejects(read(81), /PAYMENT_COHORT_MISMATCH/)
})

test('project sync continues the 72h login check if payment validation fails, then backfills independently', async (t) => {
  const { s, all } = fixture(t)
  delete process.env.HERMES_EXECUTION_MAP
  let valid = false
  const query = async (args: string[]) => {
    const sql = JSON.parse(args[args.indexOf('--definition') + 1]).sql as string
    if (sql.includes('order_payment_succeeded'))
      return output(...all().map((d) => [d.id, 1, 1, 4200, 0, valid ? end : end - 1]))
    assert.match(sql, /'login'/)
    return output(...all().map((d) => [d.id, 1, 1, at + 1, end]))
  }
  const first = await syncCoffeebar(s, query)
  assert.ok(first && 'hits' in first)
  assert.equal(first.hits, 3)
  assert.equal(first.error, 'PAYMENT_STREAM_INCOMPLETE')
  assert.ok(all().every((d) => !d.experimentRevenue))
  valid = true
  const retry = await syncCoffeebar(s, query)
  assert.ok(retry && 'hits' in retry && 'payments' in retry)
  assert.equal(retry.queried, 0)
  assert.equal(retry.payments?.queried, 3)
  assert.ok(all().every((d) => d.experimentRevenue?.cents === 4200))
})
