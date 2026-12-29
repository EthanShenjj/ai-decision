import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { projectStatus, syncCoffeebar } from '../lib/coffeebar-sync'
import { coffeebarExperiment, isCoffeebarExperiment } from '../lib/coffeebar-v310'
import { day, example, hour, type ExperimentArm } from '../lib/domain'
import { experimentArm } from '../lib/experiment'
import { buildExperimentReport } from '../lib/experiment-report'
import { publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'
import type { Command } from '../lib/ta'
import { taFeatureNames } from '../lib/ta-feature-schema'

const at = Date.parse('2026-12-25T17:00:00+08:00')
const receiver = 'https://receiver-ta-demo.thinkingdata.cn'
const arms: ExperimentArm[] = ['ai', 'manual', 'holdout']

function memory(t: TestContext) {
  const s = new Store('test', ':memory:')
  t.after(() => s.db.close())
  return s
}

// Fake both sides of the boundary. No real database, environment credentials,
// receiver, or external CLI is needed to go from a webhook to a settled report.
function fixture(t: TestContext) {
  let now = at
  t.mock.method(Date, 'now', () => now)
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0 }))
  const saved = process.env
  t.after(() => {
    process.env = saved
  })
  const s = memory(t)
  const p = coffeebarExperiment()
  p.experiment!.coldStart!.explorePercent = 0
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  const players = arms.map((arm) => {
    for (let i = 0; i < 10000; i++) {
      const id = 'demo-' + i
      if (experimentArm(p.experiment!, b.id, id) === arm) return id
    }
    throw Error('No fixture account for ' + arm)
  })
  process.env = {
    NODE_ENV: 'test',
    TA_PROFILE_PROJECT_ID: '1772',
    TA_PROFILE_ENABLED: 'yes',
    TA_PROFILE_RECEIVER: receiver,
    TA_PROFILE_APP_ID: 'a'.repeat(32),
    TA_PROFILE_RUN: p.run,
    TA_PROFILE_ACCOUNTS: players.join(','),
  }
  const row = (player_key: string) => ({
    params: { run_id: p.run },
    custom_params: {
      player_key,
      menu_allowed: true,
      member_allowed: true,
      cart_allowed: true,
      ...Object.fromEntries(taFeatureNames.map((name) => [name, 99])),
    },
  })
  const read: Command = async (args) => {
    const sql = JSON.parse(args[args.indexOf('--definition') + 1]).sql as string
    const rows =
      sql.includes('v_user_1772') && sql.includes('member_progress')
        ? players.map((_, i) => [i, 1, 10 + i, i ? null : 35, 1700, 6, 4, at - 8 * day])
        : s
            .all('decision', b.id)
            .filter((d) => sql.includes(d.id))
            .map((d) => {
              const hit = d.eval.arm !== 'manual'
              return [d.id, 1, Number(hit), hit ? at + hour : null, now - 1]
            })
    return { has_more: false, returned_rows: rows.length, rows }
  }
  return {
    s,
    p,
    b,
    players,
    row,
    send,
    read,
    advance: (hours: number) => {
      now = at + hours * hour
    },
  }
}

test('1772 rejects incompatible strategies and reserved populations before replacing a running experiment', (t) => {
  const s = memory(t)
  const p = coffeebarExperiment()
  for (const change of [
    { features: p.features.slice(0, -1) },
    { algorithm: 'thompson' },
    { mode: 'batch' },
    { population: 'outside' },
    { source: 'other' },
    { event: 'purchase' },
    { hours: 24 },
    { id: 'other', property: 'other' },
    { identityType: 'distinct_id' },
    { experiment: undefined },
    { experiment: { ...p.experiment, coldStart: undefined } },
  ])
    assert.throws(() => save(s, { ...p, ...change }, 0), /EXPERIMENT_PROFILE/)
  assert.equal(s.all('draft').length, 0)
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  assert.ok(isCoffeebarExperiment(b.config))
  assert.throws(() => publish(s, p.id, 1, example(p)), /RUN_REUSED/)
  const next = coffeebarExperiment('CB0682_V31_R02')
  // A draft saved before this release bypassed the current save-time checks.
  s.put('draft', next.id, { config: { ...next, hours: 24 }, revision: 2 })
  assert.throws(() => publish(s, next.id, 2, example(next)), /EXPERIMENT_PROFILE/)
  assert.deepEqual(s.all('binding'), [b])
  const nextDraft = save(s, next, 2)
  // Existing receipts from before V3.1 must not silently seed a new population.
  s.put(
    'receipt',
    'old',
    {
      source_id: next.source,
      population_id: next.population,
      batch_id: 'old',
      event_name: next.event,
      coverage_start: at - day,
      coverage_end: at,
      is_complete: true,
      at,
      errors: [],
      digest: 'legacy',
      accepted: 0,
      duplicate: 0,
    },
    next.source,
  )
  assert.throws(() => publish(s, next.id, nextDraft.revision, example(next)), /RUN_REUSED/)
  assert.deepEqual(s.all('binding'), [b])
})

test('1772 preflight, disabled or stale receivers and out-of-scope users cannot enroll', async (t) => {
  const { s, b, players, row, send } = fixture(t)
  const data = [row(players[0])]
  const env = process.env
  for (const change of [
    { TA_PROFILE_RUN: 'wrong' },
    { TA_PROFILE_APP_ID: '' },
    { TA_PROFILE_APP_ID: 'x'.repeat(32) },
    { TA_PROFILE_RECEIVER: receiver + '.invalid' },
    { TA_PROFILE_PROJECT_ID: 'other' },
    { TA_PROFILE_ENABLED: 'no' },
  ]) {
    process.env = { ...env, ...change }
    await assert.rejects(webhook(s, b.id, data), /TA_PROFILE_INACTIVE/)
  }
  process.env = { ...env, TA_PROFILE_ENABLED: 'no' }
  assert.deepEqual((await webhook(s, b.id, data, true)).data.fail_list, [])
  process.env = env
  const rejected = await webhook(s, b.id, [
    row('not-in-scope'),
    { ...data[0], params: { run_id: 'wrong' } },
  ])
  assert.deepEqual(rejected.data.fail_list, [
    { index: 1, message: 'TA_ACCOUNT_DENIED' },
    { index: 2, message: 'RUN_MISMATCH' },
  ])
  assert.equal(send.mock.callCount(), 0)
  assert.equal(s.all('decision').length, 0)
  assert.equal(buildExperimentReport(s, b).assigned, 0)
})

test('1772 routes all three arms through one webhook, deduplicates writes and learns only from AI after 72h', async (t) => {
  const { s, p, b, players, row, send, read, advance } = fixture(t)
  const batch = players.map(row)
  assert.equal((await syncCoffeebar(s, read))?.fresh, 3)
  assert.equal(projectStatus(s, b)?.active, 3)
  assert.deepEqual((await webhook(s, b.id, batch)).data.fail_list, [])
  const first = s.all('decision', b.id)
  assert.deepEqual(
    first.map((d) => d.eval.arm),
    arms,
  )
  assert.deepEqual(
    first.map((d) => d.eval.action),
    ['normal', 'normal', 'no_action'],
  )
  assert.equal(first[0].eval.coldStart?.reason, 'samples')
  assert.ok(first.slice(1).every((d) => !d.eval.coldStart))
  for (const [i, d] of first.entries()) {
    assert.equal(d.write, 'accepted')
    assert.deepEqual(d.eval.features, {
      menu_allowed: true,
      member_allowed: true,
      cart_allowed: true,
      order_count: 10 + i,
      member_progress: i ? null : 35,
      total_paid_cents: 1700,
      login_count_30d: 6,
      active_days_30d: 4,
      days_since_login: 8,
    })
    const [url, init] = send.mock.calls[i].arguments
    assert.equal(url, receiver + '/sync_json')
    const { data } = JSON.parse(String(init?.body))
    assert.equal(data['#account_id'], players[i])
    assert.deepEqual(data.properties, { [p.property]: p.run + '|' + d.eval.action })
  }
  advance(2)
  assert.equal(projectStatus(s, b)?.fresh, 0)
  assert.deepEqual((await webhook(s, b.id, batch)).data.fail_list, [])
  assert.equal(send.mock.callCount(), 3)
  assert.deepEqual(s.all('decision', b.id), first)
  assert.equal(buildExperimentReport(s, b).ready, 0)
  advance(73)
  const summary = await syncCoffeebar(s, read)
  assert.ok(summary && 'ready' in summary)
  assert.equal(summary.ready, 3)
  assert.equal(summary.hits, 2)
  assert.equal(summary.samples, 1)
  const report = buildExperimentReport(s, b)
  assert.deepEqual(
    report.arms.map((a) => [a.arm, a.assigned, a.converted]),
    [
      ['ai', 1, 1],
      ['manual', 1, 0],
      ['holdout', 1, 1],
    ],
  )
  assert.equal(s.model(b.id).manifest[0].split('@')[0], first[0].id)
  await syncCoffeebar(s, read)
  assert.equal(s.all('model', b.id).length, 1)
  assert.equal(s.all('event', p.source).length, 2)
})

test('expired TA snapshots cannot be filled by a caller, and profile read errors do not block feedback', async (t) => {
  const { s, b, players, row, read, advance } = fixture(t)
  await syncCoffeebar(s, read)
  advance(1)
  const [ai] = players
  assert.deepEqual((await webhook(s, b.id, [row(ai)])).data.fail_list, [])
  const d = s.get('decision', ai, b.id)!
  assert.equal(d.eval.coldStart?.reason, 'missing')
  assert.ok(taFeatureNames.every((key) => d.eval.features[key] === null))
  assert.ok(taFeatureNames.every((key) => !(key in s.all('request_item', b.id)[0].signals)))
  advance(74)
  const result = await syncCoffeebar(s, async (args) => {
    if (args.some((arg) => arg.includes('member_progress'))) throw Error('profile unavailable')
    return read(args)
  })
  assert.equal(result?.error, 'TA_FEATURE_FAILED')
  assert.equal(projectStatus(s, b)?.failure, 'TA_FEATURE_FAILED')
  assert.equal(buildExperimentReport(s, b).ready, 1)
  await syncCoffeebar(s, read)
  assert.equal(projectStatus(s, b)?.failure, undefined)
})

test('1772 serializes syncs and retries an incomplete login query without learning artificial zeros', async (t) => {
  const { s, b, players, row, read, advance } = fixture(t)
  const initial = syncCoffeebar(s, read)
  await assert.rejects(syncCoffeebar(s, read), /TA_BUSY/)
  await initial
  await webhook(s, b.id, players.map(row))
  advance(73)
  const partial = await syncCoffeebar(s, async (args) => {
    if (args.some((arg) => arg.includes('decision_key')))
      return { has_more: true, returned_rows: 0, rows: [] }
    return read(args)
  })
  assert.equal(partial?.error, 'LOGIN_QUERY_INCOMPLETE')
  assert.equal(projectStatus(s, b)?.fresh, 3)
  assert.equal(buildExperimentReport(s, b).ready, 0)
  assert.equal(s.all('receipt').length, 0)
  assert.equal(s.model(b.id).n, 0)
  await syncCoffeebar(s, read)
  assert.equal(buildExperimentReport(s, b).ready, 3)
  assert.equal(s.model(b.id).n, 1)
})
