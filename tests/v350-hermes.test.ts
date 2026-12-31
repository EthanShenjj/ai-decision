import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { confirmationCoffeebarExperiment } from '../lib/coffeebar-v310'
import { feedbackTasks, projectStatus, syncCoffeebar } from '../lib/coffeebar-sync'
import { dateKey, DomainError, example, hour, type Decision, type ExperimentArm } from '../lib/domain'
import { feedbackHealth, trackFeedback } from '../lib/feedback-monitor'
import {
  importHermes,
  reconcile,
  reconciliationReport,
  type NodeObservation,
} from '../lib/hermes-reconciliation'
import { syncHermes } from '../lib/hermes-sync'
import { publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'

const start = Date.UTC(2026, 4, 20)
const iso = (h: number) => new Date(start + h * hour).toISOString()
const flowUuid = '0350_1772'
const nodes = { '1': 'normal', '2': 'member', '3': 'cart' }

function fixture(t: TestContext) {
  const s = new Store('test', ':memory:')
  let now = start
  s.now = () => now
  const old = process.env.HERMES_EXECUTION_MAP
  t.after(() => {
    s.db.close()
    if (old === undefined) delete process.env.HERMES_EXECUTION_MAP
    else process.env.HERMES_EXECUTION_MAP = old
  })
  const p = confirmationCoffeebarExperiment()
  process.env.HERMES_EXECUTION_MAP = JSON.stringify({ [p.run]: { flowUuid, nodes } })
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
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
      route: p.run + '|' + action,
      attempts: 1,
      requiresExecution: arm !== 'holdout',
      awaitingSilenceCheck: arm === 'holdout',
      rewards: [],
      gaps: [],
    }
    s.put('decision', d.player, d, b.id)
    return d
  }
  const ai = assign('ai'),
    manual = assign('manual'),
    holdout = assign('holdout')
  const event = (d: Decision, delivery = 'sent', h = 0.1) => ({
    receipt_id: d.id + '_' + delivery,
    decision_id: d.id,
    run_id: p.run,
    player_key: d.player,
    route: d.route,
    action_id: 'normal',
    flow_uuid: flowUuid,
    node_id: '1',
    message_id: 'm_' + d.id,
    delivery,
    occurred_at: iso(h),
  })
  const daily = (d: Decision, offset = 0): NodeObservation => ({
    day: dateKey(start + hour * offset),
    flow_uuid: flowUuid,
    node_id: '1',
    player_key: d.player,
    action_id: 'normal',
    delivery: 'sent',
  })
  const certificate = (count: number, h = 72) => ({
    complete_through: iso(h),
    manifest: {
      run_id: p.run,
      flow_uuid: flowUuid,
      node_ids: Object.keys(nodes),
      complete_from: iso(0),
      receipt_count: count,
      final_page: true,
    },
  })
  const feed = (receipts: unknown[], seal?: unknown) =>
    s.tx(() => importHermes(s, b, { receipts, ...(seal ?? {}) }))
  const report = () => reconciliationReport(s, b, s.all('decision', b.id))
  const read = (d: Decision) => s.get('decision', d.player, b.id)!
  const time = (hours: number) => (now = start + hours * hour)
  return { s, b, ai, manual, holdout, event, daily, certificate, report, feed, read, time }
}

test('V3.5 refuses activation when feedback credentials are absent or shared', async (t) => {
  const { s, b } = fixture(t)
  const initial = {
    ADMIN_TOKEN: process.env.ADMIN_TOKEN,
    FEEDBACK_TOKEN: process.env.FEEDBACK_TOKEN,
    HERMES_TOKEN: process.env.HERMES_TOKEN,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(initial)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.ADMIN_TOKEN = 'admin'
  process.env.HERMES_TOKEN = 'hook'
  for (const token of ['', 'admin', 'hook']) {
    process.env.FEEDBACK_TOKEN = token
    assert.equal(projectStatus(s, b)!.feedbackConfigured, false)
    await assert.rejects(webhook(s, b.id, []), /FEEDBACK_TOKEN_REQUIRED/)
  }
  process.env.FEEDBACK_TOKEN = 'separate'
  assert.equal(projectStatus(s, b)!.feedbackConfigured, true)
})

test('V3.5 daily lists can detect misuse but cannot certify silence, bill a send or mark a failure', async (t) => {
  const { s, b, ai, manual, holdout, event, report, read, time, certificate, feed } = fixture(t)
  time(73)
  const poll = () =>
    syncHermes(
      s,
      b,
      async () => assert.fail(),
      async ({ date, nodeId }) => ({
        nodeUuid: '0350_' + nodeId,
        emailNodes: Object.keys(nodes),
        sent: date === dateKey(start) && nodeId === '1' ? [ai.player] : [],
        failed: [],
      }),
    )
  assert.deepEqual(await poll(), { error: 'HERMES_OVERDUE' })
  assert.equal(report().messageLevel, true)
  assert.equal(report().confirmed, 0)
  assert.equal(report().missing, 2)
  assert.equal(report().unconfirmed, 1)
  assert.equal(report().failed, 0)
  assert.equal(report().coveredThrough, undefined)
  assert.equal(report().lastSync, undefined)
  assert.equal(report().lastPoll, s.now())
  assert.equal(read(ai).delivery, undefined)
  assert.equal(read(holdout).awaitingSilenceCheck, true)
  feed([event(ai), event(manual, 'failed')], certificate(2))
  assert.equal(report().passed, true)
  assert.equal(report().failed, 1)
  assert.equal(report().sent, 1)
  assert.equal(report().missing, 0)
  assert.equal(read(holdout).awaitingSilenceCheck, undefined)
  await poll()
  assert.equal(report().coveredThrough, start + 72 * hour)
})

test('V3.5 requires exact flow, all nodes, complete timestamps and complete pages for a message seal', (t) => {
  const { event, ai, report, time, feed, certificate } = fixture(t)
  time(73)
  const seal = certificate(1)
  assert.throws(() => feed([event(ai)], { complete_through: iso(72) }), /HERMES_MANIFEST_REQUIRED/)
  for (const bad of [
    { run_id: 'another' },
    { flow_uuid: '0350_2' },
    { node_ids: ['1', '1', '2'] },
    { node_ids: ['1', '2'] },
    { complete_from: iso(0.5) },
    { receipt_count: -1 },
    { final_page: false },
  ])
    assert.throws(() => feed([event(ai)], { ...seal, manifest: { ...seal.manifest, ...bad } }))
  assert.throws(() => feed([], certificate(0, 74)), /HERMES_COVERAGE_INVALID/)
  assert.equal(report().confirmed, 0)
  assert.equal(report().passed, false)
})

test('V3.5 incomplete batches and late extra message events revoke coverage until resealed', (t) => {
  const { s, b, ai, manual, holdout, event, feed, time, report, read, certificate } = fixture(t)
  time(73)
  const sent = event(ai)
  assert.equal(feed([sent, sent], certificate(2)).coverageError, 'HERMES_COUNT_MISMATCH')
  assert.equal(report().manifest?.receiptCount, 1)
  assert.equal(report().manifest?.sourceCount, 2)
  assert.equal(report().passed, false)
  assert.equal(read(holdout).awaitingSilenceCheck, true)
  assert.equal(feed([event(manual, 'blocked')], certificate(2)).accepted, 1)
  assert.equal(report().passed, true)
  const first = report().manifest?.checksum
  assert.equal(feed([sent], certificate(2)).duplicate, 1)
  assert.equal(report().manifest?.checksum, first)
  assert.equal(feed([event(ai, 'delivered', 2)]).coverageError, 'HERMES_RESEAL_REQUIRED')
  assert.equal(report().passed, false)
  assert.equal(s.get('clock', 'coverage', 'hermes:' + b.id), 0)
  assert.equal(feed([], certificate(3)).coverageError, undefined)
  assert.notEqual(report().manifest?.checksum, first)
  assert.equal(report().delivered, 1)
  assert.equal(report().passed, true)
  assert.equal(feed([event(holdout)], certificate(3)).anomalies, 1)
  assert.equal(report().unauthorized, 1)
  assert.ok(s.get('binding', b.id)?.paused)
  assert.equal(report().passed, false)
  assert.ok(!JSON.stringify(report()).includes(holdout.player))
})

test('V3.5 replaying an older complete file cannot clear a newer coverage error', (t) => {
  const { ai, manual, event, feed, time, report, certificate } = fixture(t)
  time(80)
  feed([event(ai), event(manual)], certificate(2))
  assert.equal(report().passed, true)
  feed([], certificate(3, 75))
  assert.equal(report().error, 'HERMES_COUNT_MISMATCH')
  feed([], certificate(2))
  assert.equal(report().passed, false)
  assert.equal(report().manifest?.through, start + 75 * hour)
  feed([event(ai, 'delivered', 74)], certificate(3, 75))
  assert.equal(report().passed, true)
})

test('V3.5 repeated sends, receipt collisions and daily evidence of silent contact pause the round', (t) => {
  const { s, b, ai, manual, holdout, event, feed, time, report, daily, certificate } = fixture(t)
  time(73)
  const send = event(ai)
  feed([send, event(manual)], certificate(2))
  const misuse = s.tx(() => reconcile(s, b, [daily(ai, 24), daily(holdout)], s.now()))
  assert.equal(misuse.anomalies, 2)
  assert.equal(report().unauthorized, 1)
  assert.equal(report().unexpected, 1)
  assert.equal(
    feed([{ ...send, receipt_id: 'second', message_id: 'second_message', occurred_at: iso(25) }])
      .anomalies,
    1,
  )
  assert.equal(feed([{ ...send, receipt_id: event(manual).receipt_id }]).anomalies, 2)
  assert.equal(report().conflicts, 2)
  assert.ok(report().paused)
  assert.equal(report().passed, false)
})

test('V3.5 materialized send vs failed-only receipt is unresolved until the missing event arrives', (t) => {
  const { s, b, ai, manual, event, daily, certificate, feed, report, time } = fixture(t)
  time(73)
  s.tx(() => reconcile(s, b, [daily(ai)], s.now()))
  feed([event(ai, 'failed', 1), event(manual)], certificate(2))
  assert.equal(report().conflicts, 1)
  assert.equal(report().passed, false)
  feed([event(ai)], certificate(3))
  assert.equal(report().conflicts, 0)
  assert.equal(report().passed, true)
})

test('1772 tracks independent failures, masks provider errors and raises a stale alert after two polls', async (t) => {
  const { s, b, time } = fixture(t)
  assert.ok(feedbackTasks(s, b).every((x) => x.status === 'waiting'))
  let tries = 0
  const next = await trackFeedback(s, 'payments', 'QUERY_FAILED', async () => {
    if (++tries === 1) throw new DomainError('TA_CLI_FAILED')
    return 'ok'
  })
  assert.equal(next, 'ok')
  assert.equal(feedbackHealth(s, 'payments').attempts, 2)
  time(0.5)
  assert.equal(feedbackHealth(s, 'payments').status, 'stale')
  assert.equal(feedbackHealth(s, 'payments').alert, true)
  const result = await syncCoffeebar(s, async () => {
    throw Error('SECRET_ACCOUNT')
  })
  assert.ok(result?.error)
  const tasks = projectStatus(s, b)!.tasks!
  assert.ok(tasks.some((t) => t.task === 'hermes' && t.error === 'HERMES_SYNC_FAILED' && t.alert))
  assert.ok(tasks.some((t) => t.task === 'payments' && t.status === 'ok' && !t.alert))
  assert.ok(!JSON.stringify(tasks).includes('SECRET_ACCOUNT'))
  assert.ok(!feedbackTasks(s, { ...b, paused: true }).some((t) => t.task === 'profiles'))
})

test('isolated worker detects V3.5, ignores links and signals partial failure without hiding successful polls', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'v350-feedback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of [dir, join(dir, 'v350-1772')]) {
    mkdirSync(path, { recursive: true })
    const db = new Store('test', join(path, 'test.sqlite'))
    db.db.close()
  }
  symlinkSync(join(dir, 'v350-1772'), join(dir, 'v360-1772'), 'dir')
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(require.resolve('tsx')).href,
        resolve('scripts/login-1772.ts'),
        ...args,
      ],
      { env: { ...process.env, DECISION_DIR: dir }, cwd: dir, encoding: 'utf8' },
    )
  const attempt = run([])
  assert.equal(attempt.status, 1)
  assert.match(attempt.stderr, /PARTIAL_FEEDBACK_FAILURE/)
  const status = run(['--launch-agent', '--status'])
  assert.equal(status.status, 0, status.stderr)
  const { tasks } = JSON.parse(status.stdout)
  assert.deepEqual(
    tasks.map((t: { task: string; status: string }) => [t.task, t.status]),
    [
      ['v350-1772', 'failed'],
      ['shared-logins', 'ok'],
    ],
  )
})
