import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decide0683, flowPolicy } from '../lib/flow-0683'
import { Store } from '../lib/store'
import { candidates, transform } from '../lib/engine'
import { state } from '../lib/workspace'
import profiles from '../examples/coffeebar-0683-profiles.json'

const rows = Array.from({ length: 10 }, (_, i) => ({
  player_key: 'demo-' + i,
  logins_30d: 0,
  webhook_allowed: true,
  email_allowed: true,
}))
const allow = new Set(rows.map((x) => x.player_key))
test('0683 simulated profiles produce distinct model inputs with identical login history', () => {
  const policy = flowPolicy('ProfileCheck')
  assert.equal(profiles.length, rows.length)
  const vectors = rows.map((row, i) => {
    const { features, x } = transform(policy, { ...row, ...profiles[i] })
    for (const key of ['order_count', 'member_progress', 'total_paid_cents'])
      assert.equal(typeof features[key], 'number')
    return JSON.stringify(x)
  })
  assert.equal(new Set(vectors).size, rows.length)
})

test('0683 separates email creatives, shares eligibility and keeps no_action', () => {
  const p = flowPolicy('R1')
  const ids = (email_allowed: boolean, webhook_allowed: boolean) =>
    candidates(p, { email_allowed, webhook_allowed, logins_30d: 0 }).actions.map((x) => x.id)
  assert.deepEqual(ids(true, true), ['webhook', 'email', 'gift_email', 'no_action'])
  assert.deepEqual(ids(false, true), ['webhook', 'no_action'])
  assert.deepEqual(ids(true, false), ['email', 'gift_email', 'no_action'])
  assert.deepEqual(ids(false, false), ['no_action'])
})
test('0683 binds once per run, rejects incomplete scope and never records delivery', () => {
  const db = new Store('test', ':memory:')
  try {
    const result = decide0683(db, 'R1', rows, allow)
    assert.deepEqual(decide0683(db, 'R1', rows, allow), result)
    assert.deepEqual(result.groups.flatMap((g) => g.accounts).sort(), Array.from(allow).sort())
    const work = state(db, result.binding)
    assert.equal(work.batches.length, 1)
    assert.equal(work.batches[0].id, result.batch)
    assert.equal(work.decisions.length, 0)
    assert.throws(() => decide0683(db, 'R2', rows.slice(1), allow))
    assert.throws(() => decide0683(db, 'R2', [rows[1], ...rows.slice(1)], allow))
    assert.throws(() =>
      decide0683(
        db,
        'R2',
        rows.map((r) => ({ ...r, logins_30d: -1 })),
        allow,
      ),
    )
    assert.equal(db.all('binding').length, 1)
    assert.deepEqual(decide0683(db, 'R1', rows, allow), result)
  } finally {
    db.db.close()
  }
})
