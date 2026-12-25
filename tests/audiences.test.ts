import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { example, schema, DomainError } from '../lib/domain'
import { audiencePolicy } from '../lib/paths'
import { syncBatch } from '../lib/audiences'
import { binding, computeBatch, publish, save, pause } from '../lib/service'
import { TaClusters, type Command } from '../lib/ta'
import { Store } from '../lib/store'

const rows = [
  { player_key: 'a', email_allowed: true },
  { player_key: 'b', webhook_allowed: true },
]
function setup() {
  const s = new Store('test', ':memory:')
  const policy = audiencePolicy('thompson')
  function next(run: string) {
    const config = { ...policy, run }
    const draft = save(s, config, s.get('draft', config.id)?.revision ?? 0)
    return publish(s, config.id, draft.revision, example(config))
  }
  const b = next('run1')
  const target = {
    host: 'https://test.invalid',
    project: '1772',
    entity: '87176',
    accounts: new Set(['a', 'b']),
  }
  const groups = new Map<string, { id: number; remarks: string; ids: string[] }>()
  const writes: string[] = [],
    paths: string[] = []
  let corrupt = false
  const command: Command = async (args) => {
    const arg = (name: string) => args[args.indexOf('--' + name) + 1]
    const op = args[2]
    assert.equal(arg('project-id'), '1772')
    if (op === 'id-import-options')
      return {
        entity_column: '#user_id',
        match_mode: 'user_property',
        association_properties: [{ name: '#account_id' }],
      }
    if (op === 'list' && args[1] === 'user-cluster')
      return { has_more: false, items: [...groups].map(([cluster_name, g]) => ({ cluster_name, ...g })) }
    if (op === 'create-id' || op === 'update-id') {
      assert.equal(arg('association-property'), '#account_id')
      const file = arg('input-file')
      paths.push(file)
      const ids = readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter((id) => !id.startsWith('__empty_'))
      const key = arg('cluster-name')
      assert.equal(groups.has(key), op === 'update-id')
      writes.push(op)
      groups.set(key, { ids, remarks: arg('remarks'), id: groups.get(key)?.id ?? groups.size + 1 })
      return {}
    }
    if (op === 'get') {
      const [name] = JSON.parse(arg('cluster-names'))
      const g = groups.get(name)!
      return {
        result: {
          clusters: [
            {
              id: g.id,
              cluster_name: name,
              entity_id: 87176,
              project_id: 1772,
              users_num: g.ids.length,
              progress: 100,
              refresh_status: 'success',
            },
          ],
        },
      }
    }
    assert.equal(args[1], 'user-cluster-member')
    const key = arg('cluster-name')
    return {
      has_more: false,
      items: groups
        .get(key)!
        .ids.map((id) => ({ '#account_id': corrupt && key.endsWith('email') ? 'other' : id })),
    }
  }
  const ta = new TaClusters(target, command)
  return { s, b, next, ta, groups, writes, paths, corrupt: (v: boolean) => (corrupt = v) }
}

test('ID cohorts replace previous membership, including empty paths, but never send', async () => {
  const { s, b, next, ta, writes, groups, paths } = setup()
  const data = await computeBatch(s, b, rows, 'first', false)
  const result = await syncBatch(s, b.id, data.id, ta)
  assert.equal(result.status, 'ready')
  assert.equal(result.attempt, 1)
  assert.deepEqual(
    [...groups.values()].map((g) => g.ids),
    [['b'], ['a']],
  )
  assert(paths.every((file) => !existsSync(file)))
  await syncBatch(s, b.id, data.id, ta)
  assert.equal(writes.length, 2)
  const v2 = next('run2')
  const second = await computeBatch(s, v2, [{ player_key: 'a', webhook_allowed: true }], 'second', false)
  await assert.rejects(syncBatch(s, b.id, data.id, ta), /PRECOMPUTE_EXPIRED/)
  const done = await syncBatch(s, v2.id, second.id, ta)
  assert.equal(done.status, 'ready')
  assert.deepEqual(writes, ['create-id', 'create-id', 'update-id', 'update-id'])
  assert.deepEqual(
    [...groups.values()].map((g) => g.ids),
    [['a'], []],
  )
  assert.equal(s.all('decision', v2.id)[0].delivery, undefined)
  s.db.close()
})
test('failed verification never activates partial membership and retry only verifies stamped groups', async () => {
  const { s, b, ta, corrupt, writes } = setup()
  const batch = await computeBatch(s, b, rows, 'one', false)
  corrupt(true)
  const first = await syncBatch(s, b.id, batch.id, ta)
  assert.equal(first.status, 'failed')
  assert.equal(first.error, 'TA_MEMBERS_MISMATCH')
  assert.deepEqual(
    first.groups.map((g) => g.verified),
    [true, false],
  )
  assert.equal(s.all('decision').length, 0)
  corrupt(false)
  const retry = await syncBatch(s, b.id, batch.id, ta)
  assert.equal(retry.attempt, 2)
  assert.equal(retry.status, 'ready')
  assert.equal(writes.length, 2)
  assert.equal(s.all('decision').length, 2)
  s.db.close()
})
test('scope, expiry, ownership and paused state block unsafe imports', async () => {
  const { s, b, ta, writes, groups } = setup()
  assert.throws(() => schema.parse({ ...b.config, mode: 'realtime' }))
  assert.throws(() => schema.parse({ ...b.config, identityType: 'distinct_id' }))
  const expired = await computeBatch(
    s,
    b,
    [{ ...rows[0], expires_at: '2000-01-01T00:00:00Z' }],
    'past',
    false,
  )
  await assert.rejects(syncBatch(s, b.id, expired.id, ta), /PRECOMPUTE_EXPIRED/)
  const foreign = await computeBatch(s, b, [{ player_key: 'outside' }], 'foreign', false)
  await assert.rejects(syncBatch(s, b.id, foreign.id, ta), /TA_ACCOUNT_DENIED/)
  assert.equal(binding(s, b.id).batch, undefined)
  const data = await computeBatch(s, b, rows, 'one', false)
  const { plan } = await import('../lib/audiences')
  const { digest } = await import('../lib/store')
  const name = plan(b, data, digest([b.id, b.config.id, b.config.algorithm]).slice(0, 14)).groups[0].name
  groups.set(name, { remarks: 'someone else', id: 1, ids: ['a'] })
  assert.equal((await syncBatch(s, b.id, data.id, ta)).error, 'TA_OWNERSHIP')
  pause(s, binding(s, b.id), true, 'test')
  await assert.rejects(syncBatch(s, b.id, data.id, ta), /PAUSED/)
  assert.equal(writes.length, 0)
  s.db.close()
})
test('another writer or a recreated cohort cannot be overwritten on the next round', async () => {
  const { s, b, ta, groups, next, writes } = setup()
  const first = await computeBatch(s, b, rows, 'one', false)
  const result = await syncBatch(s, b.id, first.id, ta)
  const group = groups.get(result.groups[0].name)!
  const original = { ...group }
  const v2 = next('run2')
  const second = await computeBatch(s, v2, rows, 'two', false)
  group.remarks = original.remarks.replace(first.id, 'other')
  assert.equal((await syncBatch(s, v2.id, second.id, ta)).error, 'TA_OWNERSHIP')
  group.remarks = original.remarks
  group.id = 1234
  assert.equal((await syncBatch(s, v2.id, second.id, ta)).error, 'TA_OWNERSHIP')
  assert.equal(writes.length, 2)
  s.db.close()
})
test('concurrent retries excluded, server recovers after transport error', async () => {
  const { s, b, ta } = setup()
  const data = await computeBatch(s, b, rows, 'one', false)
  const broken = new TaClusters(ta.target, async () => {
    throw new DomainError('TA_CLI_FAILED')
  })
  const first = syncBatch(s, b.id, data.id, broken)
  await assert.rejects(syncBatch(s, b.id, data.id, ta), /TA_BUSY/)
  assert.equal((await first).error, 'TA_CLI_FAILED')
  assert.equal((await syncBatch(s, b.id, data.id, ta)).status, 'ready')
  s.db.close()
})
