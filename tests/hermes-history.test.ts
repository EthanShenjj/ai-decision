import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import config from '../examples/coffeebar-0682.json'
import { day, hour, schema } from '../lib/domain'
import { checkHermesHistory } from '../lib/hermes-history'
import type { Command } from '../lib/ta'

const at = Date.parse('2026-12-25T15:03:01.471+08:00')
const ended = at + 3 * day
const now = ended + day
const runs = [
  {
    run: 'CB0682_LIVE_1225145057',
    id: 'De3ab19b17b964fbb',
    action: 'cart',
    delivery: 'failed',
    flow_uuid: '0692_8510010165',
    node_id: '7401',
    uuid: '0692_90808178',
  },
  {
    run: 'CB0682_LIVE_1225153121',
    id: 'D34c7a048ea7e4d6f',
    action: 'member',
    delivery: 'sent',
    flow_uuid: '0693_107113108119',
    node_id: '7427',
    uuid: '0693_531176665',
  },
] as const

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hermes-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = runs.map(({ run, id, action, delivery }, i) => {
    mkdirSync(join(root, run))
    const file = join(root, run, 'test.sqlite')
    const db = new DatabaseSync(file)
    try {
      db.exec('CREATE TABLE decision (scope, id, data); CREATE TABLE binding (scope, id, data)')
      const binding = { id: 'B', config: schema.parse({ ...config, run, validHours: 1 }) }
      db.prepare('INSERT INTO binding VALUES (?, ?, ?)').run('', 'B', JSON.stringify(binding))
      const player = 'fixture-' + i
      const d = {
        binding: 'B',
        id,
        player,
        at: at + i * hour,
        end: ended + i * hour,
        write: 'accepted',
        delivery,
        eval: { action },
        route: run + '|' + action,
      }
      db.prepare('INSERT INTO decision VALUES (?, ?, ?)').run('B', player, JSON.stringify(d))
    } finally {
      db.close()
    }
    return file
  })
  return { root, files }
}

function mock(
  options: { latest?: number | null; other?: boolean; extra?: boolean; wrongNode?: boolean } = {},
): Command {
  return async (args) => {
    const arg = (key: string) => args[args.indexOf(key) + 1]
    const command = args.slice(0, 3).join(' ')
    if (command === 'analysis adhoc run') {
      assert.equal(arg('--project-id'), '1772')
      const latest = options.latest === undefined ? now - 1 : options.latest
      return {
        has_more: false,
        returned_rows: 2,
        rows: [
          [runs[1].id, 1, 1, at + hour + 1, latest],
          [runs[0].id, 1, 0, null, latest],
        ],
      }
    }
    const i = runs.findIndex((r) => r.flow_uuid === arg('--flow-uuid'))
    assert.ok(i >= 0)
    const { flow_uuid, node_id, uuid } = runs[i]
    const id = options.wrongNode && i === 1 ? '0693_12345678' : uuid
    if (command === 'engage-flow flow get') {
      return {
        flow: {
          project_id: 1772,
          flow_uuid,
          status: 4,
          mapping_status: 8,
          node_list: [{ type: 'email_push', id, node_id }],
        },
      }
    }
    assert.equal(command, 'engage-flow node-user run')
    assert.equal(arg('--node-uuid'), id)
    assert.equal(arg('--start-time'), '2026-12-25')
    assert.equal(arg('--end-time'), '2026-12-25')
    const indicator = arg('--indicator-name')
    assert.ok(indicator === 'actualTrigger' || indicator === 'trigger')
    const rows = []
    if (i === 1 || indicator === 'actualTrigger') {
      rows.push({
        '#user_id': String(i + 1),
        '#account_id': options.other ? 'other-fixture' : 'fixture-' + i,
      })
      if (options.extra) rows.push({ '#user_id': '3', '#account_id': 'extra-fixture' })
    }
    return { total: rows.length, page_count: rows.length ? 1 : 0, rows }
  }
}

test('closed one-person runs are read-only and return no identities or raw query data', async (t) => {
  const { root, files } = fixture(t)
  const before = files.map((file) => readFileSync(file))
  const result = await checkHermesHistory(mock(), root, now)
  assert.deepEqual(result, {
    checked: now,
    rows: [
      {
        flow: '0692',
        action: 'cart',
        delivery: 'unknown',
        attempted: true,
        recorded: 'failed',
        matched: false,
        login: false,
      },
      { flow: '0693', action: 'member', delivery: 'sent', recorded: 'sent', matched: true, login: true },
    ],
  })
  assert.deepEqual(
    files.map((file) => readFileSync(file)),
    before,
  )
  for (const { run } of runs) assert.deepEqual(readdirSync(join(root, run)), ['test.sqlite'])
})

test('a zero requires a full window, grace period and login watermark', async (t) => {
  const { root } = fixture(t)
  for (const latest of [null, ended - 1]) {
    const { rows } = await checkHermesHistory(mock({ latest }), root, now)
    assert.equal(rows[0].login, null)
    assert.equal(rows[1].login, true)
  }
  for (const [time, expected] of [
    [ended + hour / 4 - 1, null],
    [ended + hour / 4, false],
  ] as const) {
    const { rows } = await checkHermesHistory(mock({ latest: ended }), root, time)
    assert.equal(rows[0].login, expected)
  }
})

test('do not match a different recipient, additional recipients or a changed email node', async (t) => {
  const { root } = fixture(t)
  for (const change of [{ other: true }, { extra: true }, { wrongNode: true }]) {
    const { rows } = await checkHermesHistory(mock(change), root, now)
    assert.equal(rows[1].matched, false)
    assert.equal(rows[1].delivery, 'unknown')
  }
})

test('validate both local snapshots before any external read and sanitize local errors', async (t) => {
  const { root, files } = fixture(t)
  let calls = 0
  const forbidden: Command = async () => {
    calls++
  }
  const db = new DatabaseSync(files[1])
  try {
    for (const statement of [
      "UPDATE binding SET data=json_set(data, '$.config.run', 'different')",
      "UPDATE binding SET data=json_set(data, '$.config.source', 'different')",
      "UPDATE decision SET data=json_set(data, '$.write', 'pending')",
      "UPDATE decision SET data=json_set(data, '$.route', 'other')",
      "UPDATE decision SET data=json_set(data, '$.id', 'different')",
      "UPDATE decision SET data='private-fixture-data'",
      'INSERT INTO decision SELECT * FROM decision',
    ]) {
      const before = db.prepare('SELECT data FROM decision').get()!
      const binding = db.prepare('SELECT data FROM binding').get()!
      db.exec(statement)
      await assert.rejects(checkHermesHistory(forbidden, root, now), {
        message: 'HERMES_HISTORY_INVALID',
      })
      db.exec('DELETE FROM decision WHERE rowid>1')
      db.prepare('UPDATE decision SET data=?').run(before.data)
      db.prepare('UPDATE binding SET data=?').run(binding.data)
    }
  } finally {
    db.close()
  }
  assert.equal(calls, 0)
})
