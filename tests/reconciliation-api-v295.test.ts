import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { POST } from '../app/api/v1/[...path]/route'

test('local cost API uses event auth, isolates sources and environments, rolls back and safely retries', async (t) => {
  const vars = {
    DECISION_DIR: mkdtempSync(join(tmpdir(), 'decision-reconciliation-')),
    ADMIN_TOKEN: 'ledger-admin',
    HERMES_TOKEN: 'ledger-hook',
    FEEDBACK_TOKEN: 'ledger-events',
    TA_TEST_ENABLED: 'no',
    NEXT_PUBLIC_NETLIFY_SIMULATION: '0',
  }
  const previous = Object.keys(vars).map((k) => [k, process.env[k]] as const)
  t.after(() => {
    for (const [k, value] of previous)
      if (value == null) delete process.env[k]
      else process.env[k] = value
  })
  Object.assign(process.env, vars)
  async function post(
    body: unknown,
    expected: number,
    token = vars.FEEDBACK_TOKEN,
    path = 'reconciliations',
    env = 'test',
  ) {
    const req = new Request('http://localhost/api/v1/' + path + '?env=' + env, {
      method: 'POST',
      headers: {
        host: 'localhost',
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(body),
    })
    const response = await POST(req, { params: Promise.resolve({ path: path.split('/') }) })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    if (expected >= 400) {
      assert.ok(result.request_id)
      assert.equal(result.retryable, false)
    }
    return result
  }
  const entry = {
    sourceId: 'ledger295',
    eventId: 'order-295',
    revision: 1,
    refundCents: 0,
    fulfillmentCents: 175,
    otherCents: 5,
  }
  const batch = [entry]
  for (const token of ['', vars.HERMES_TOKEN, vars.ADMIN_TOKEN])
    assert.equal((await post(batch, 401, token)).code, 'AUTH_REQUIRED')
  await post(batch, 401, vars.FEEDBACK_TOKEN, 'reconciliations/preview')
  await post({ entries: batch }, 400)
  await post([], 400)
  await post([{ ...entry, discount: 4 }], 400)
  await post([{ ...entry, fulfillmentCents: 0.5 }], 400)
  assert.equal((await post(batch, 400)).code, 'RECONCILIATION_PAYMENT_INVALID')
  const receipt = await post(
    {
      source_id: entry.sourceId,
      population_id: 'customers',
      batch_id: 'ledger295-test',
      event_name: 'purchase',
      coverage_start: '2024-01-01T00:00:00Z',
      coverage_end: '2024-01-02T00:00:00Z',
      is_complete: true,
      events: [
        {
          event_id: entry.eventId,
          player_key: 'ledger-user',
          event_name: 'purchase',
          occurred_at: '2024-01-01T12:00:00Z',
          amount_cents: 1000,
        },
      ],
    },
    200,
    vars.FEEDBACK_TOKEN,
    'feedback',
  )
  assert.equal(receipt.accepted, 1)
  assert.equal(
    (await post([entry, { ...entry, sourceId: 'otherLedger' }], 400)).code,
    'RECONCILIATION_PAYMENT_INVALID',
  )
  const updated = { updated: 1, duplicate: 0, stale: 0 }
  assert.deepEqual(await post(batch, 200), updated)
  assert.deepEqual(await post(batch, 200), { updated: 0, duplicate: 1, stale: 0 })
  assert.equal((await post([{ ...entry, otherCents: 9 }], 409)).code, 'RECONCILIATION_CONFLICT')
  const revision = { ...entry, revision: 2, refundCents: 1000 }
  assert.equal(
    (await post([{ ...revision, refundCents: 1001 }], 400)).code,
    'RECONCILIATION_REFUND_INVALID',
  )
  assert.deepEqual(await post([revision], 200), updated)
  assert.deepEqual(await post(batch, 200), { updated: 0, duplicate: 0, stale: 1 })
  assert.equal(
    (await post(batch, 400, '', 'reconciliations', 'simulation')).code,
    'RECONCILIATION_PAYMENT_INVALID',
  )
  process.env.NEXT_PUBLIC_NETLIFY_SIMULATION = '1'
  assert.equal((await post(batch, 403, '', 'reconciliations', 'simulation')).code, 'LOCAL_ONLY')
})
