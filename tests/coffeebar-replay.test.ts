import { test } from 'node:test'
import assert from 'node:assert/strict'
import { referenceReplay1772, replay1772, replayStart } from '../lib/coffeebar-replay'
import { day } from '../lib/domain'

test('1772 replay keeps assignment, protection and training independent of future login labels', () => {
  const prior = Array.from({ length: 120 }, (_, i) => ({
    features: { login_count_30d: (i % 7) + 1, active_days_30d: 1, days_since_login: 12 },
    hit: false,
  }))
  const none = replay1772(prior)
  const all = replay1772(prior.map((r) => ({ ...r, hit: true })))
  assert.equal(none.hits, 0)
  assert.equal(all.hits, prior.length)
  assert.equal(all.training, all.arms[0].assigned)
  assert.equal(all.baseline + all.explore, all.training)
  assert.equal(all.arms[1].assigned, all.arms[1].actions.normal)
  assert.equal(all.arms[2].assigned, all.arms[2].actions.no_action)
  for (const [i, arm] of all.arms.entries()) {
    assert.ok(arm.assigned > 0)
    assert.deepEqual(arm.actions, none.arms[i].actions)
  }
})

test('1772 anonymous reference exports no fabricated arm conversion rates, enforces limit and target', async (t) => {
  const end = replayStart + 3 * day
  t.mock.method(Date, 'now', () => end + day)
  const prev = process.env
  process.env = {
    ...prev,
    TA_CLUSTER_HOST: 'https://web-ta-demo.thinkingdata.cn',
    TA_CLUSTER_PROJECT_ID: '1772',
    TA_CLUSTER_ENABLED: 'yes',
    TA_CLUSTER_ENTITY_ID: '1',
    TA_CLUSTER_ACCOUNTS: 'demo-a',
  }
  t.after(() => {
    process.env = prev
  })
  const data = (n: number) => async () => ({
    has_more: false,
    returned_rows: 2,
    rows: [
      [2, 1, 11, 0, n - 1, n, end],
      [2, 1, 11, 1, 1, n, end],
    ],
  })
  const result = await referenceReplay1772(data(80))
  assert.equal(result.hits, 1)
  assert.equal(result.ready, 80)
  assert.equal(result.withHistory, 80)
  assert.ok(result.arms.every((arm) => !('converted' in arm) && !('conversion' in arm)))
  await assert.rejects(referenceReplay1772(data(10001)), /TA_REFERENCE_LIMIT/)
  process.env.TA_CLUSTER_PROJECT_ID = '1'
  await assert.rejects(referenceReplay1772(data(80)), /TA_TARGET_CHANGED/)
})
