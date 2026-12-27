import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../lib/store'
import { publish, save, webhook } from '../lib/service'
import { format } from '../lib/domain'
import policy from '../examples/coffeebar-0682.json'

const receiver = 'https://receiver-ta-demo.thinkingdata.cn'
const appid = 'a'.repeat(32)
const row = (player_key: string) => ({
  params: { run_id: policy.run },
  custom_params: {
    player_key,
    order_count: 15,
    menu_allowed: false,
    member_allowed: false,
    cart_allowed: false,
  },
})

function setup(env: 'test' | 'simulation' = 'test', changes = {}) {
  Object.assign(process.env, {
    TA_PROFILE_ENABLED: 'yes',
    TA_PROFILE_RECEIVER: receiver,
    TA_PROFILE_APP_ID: appid,
    TA_PROFILE_ACCOUNTS: 'demo-1,demo-2',
    TA_PROFILE_PROJECT_ID: '1772',
    TA_PROFILE_RUN: policy.run,
    TA_TEST_ENABLED: 'yes',
    TA_TEST_GATEWAY: 'https://gateway.invalid',
    TA_TEST_TOKEN: 'private',
  })
  const s = new Store(env, ':memory:')
  const { config, revision } = save(s, { ...policy, ...changes }, 0)
  const { id } = publish(s, config.id, revision, row('demo-1').custom_params)
  return { s, id }
}

test('0682 only sends user_set for allowed accounts, skips stale rows and accepted retries', async (t) => {
  const { s, id } = setup()
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0 }))
  const rows = [
    row('demo-1'),
    row('other'),
    { ...row('demo-2'), params: { run_id: 'OLD' } },
    row('demo-2'),
  ]
  const result = await webhook(s, id, rows)
  assert.deepEqual(result.data.fail_list, [
    { index: 2, message: 'WRITE_REJECTED' },
    { index: 3, message: 'RUN_MISMATCH' },
  ])
  await webhook(s, id, [row('demo-1')])
  assert.equal(send.mock.callCount(), 2)
  for (const [i, call] of send.mock.calls.entries()) {
    const [url, init] = call.arguments
    assert.equal(url, receiver + '/sync_json')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.deepEqual(init?.headers, { 'Content-Type': 'application/json' })
    const key = 'demo-' + (i + 1)
    const d = s.get('decision', key, id)!
    assert.equal(d.write, 'accepted')
    assert.deepEqual(JSON.parse(String(init?.body)), {
      appid,
      data: {
        '#account_id': key,
        '#time': format(d.at),
        '#type': 'user_set',
        properties: { ai_cb0682_route: 'CB0682_R01|no_action' },
      },
    })
  }
  s.db.close()
})

test('no network for preview, simulation, disabled, untrusted or mismatched profiles, even with a gateway', async (t) => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0 }))
  for (const env of ['test', 'simulation'] as const) {
    const { s, id } = setup(env)
    await webhook(s, id, [row('demo-1')], env === 'test')
    s.db.close()
  }
  for (const changes of [
    { TA_PROFILE_ENABLED: 'no' },
    { TA_PROFILE_RECEIVER: receiver + '.invalid' },
    { TA_PROFILE_PROJECT_ID: '1773' },
    { TA_PROFILE_APP_ID: '' },
    { TA_PROFILE_RUN: 'OLD' },
    { TA_PROFILE_ACCOUNTS: '' },
  ]) {
    const { s, id } = setup()
    Object.assign(process.env, changes)
    assert.equal((await webhook(s, id, [row('demo-1')])).data.fail_list[0].message, 'WRITE_REJECTED')
    s.db.close()
  }
  for (const changes of [
    { id: 'other' },
    { source: 'other' },
    { property: 'email' },
    { identityType: 'distinct_id' },
  ]) {
    const { s, id } = setup('test', changes)
    assert.equal((await webhook(s, id, [row('demo-1')])).data.fail_list[0].message, 'WRITE_REJECTED')
    s.db.close()
  }
  assert.equal(send.mock.callCount(), 0)
})

test('0682 distinguishes explicit receiver rejection from uncertain receipt', async (t) => {
  for (const [response, expected] of [
    [Response.json({ code: -1 }), 'rejected'],
    [Response.json({ code: 0 }, { status: 403 }), 'rejected'],
    [Response.json({ code: 0 }, { status: 408 }), 'unknown'],
    [Response.json({ code: 0 }, { status: 503 }), 'unknown'],
    [Response.json({ code: '0' }), 'unknown'],
    [new Response('bad'), 'unknown'],
    [null, 'unknown'],
  ] as const) {
    const { s, id } = setup()
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (!response) throw Error('timeout')
      return response
    })
    const result = await webhook(s, id, [row('demo-1')])
    assert.equal(result.data.fail_list.length, 1)
    assert.equal(s.get('decision', 'demo-1', id)?.write, expected)
    mock.mock.restore()
    s.db.close()
  }
})
