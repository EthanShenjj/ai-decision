import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { dateKey, example, hour, schema, type Decision, type Execution } from '../lib/domain'
import { verifiedCoffeebarExperiment, adaptiveCoffeebarExperiment } from '../lib/coffeebar-v310'
import { buildExperimentReport } from '../lib/experiment-report'
import { compatible, trainable } from '../lib/history'
import { importExecutions } from '../lib/execution'
import { importHermes, flowMap } from '../lib/hermes-reconciliation'
import { syncHermes } from '../lib/hermes-sync'
import { prepare, finish, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { experimentArm } from '../lib/experiment'
import { setup, start } from './payment-fixture'
import { replay1772 } from '../lib/coffeebar-replay'

const iso = (ms: number) => new Date(ms).toISOString()
const flowUuid = '0900_44444'
const nodes = { '1': 'normal', '2': 'member', '3': 'cart' }
function receipt(d: Decision, delivery: Execution['delivery'] = 'sent', offset = 1000) {
  return {
    receipt_id: d.id + '_' + delivery,
    decision_id: d.id,
    run_id: d.route.split('|')[0],
    player_key: d.player,
    route: d.route,
    action_id: d.eval.action,
    flow_uuid: flowUuid,
    node_id: '1',
    message_id: 'm_' + d.id,
    delivery,
    occurred_at: iso(d.at + offset),
  }
}
function fixture(t: TestContext) {
  const { s, time, launch, feedback } = setup(t)
  const p = verifiedCoffeebarExperiment()
  p.validHours = 1
  p.experiment!.coldStart!.explorePercent = 0
  const b = launch(p)
  let n = 0
  function assign(arm: 'ai' | 'holdout' | 'manual', write: 'rejected' | 'accepted' = 'accepted') {
    let player = ''
    do {
      player = 'p' + ++n
    } while (experimentArm(p.experiment!, b.id, player) !== arm)
    const job = prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: { ...example(p), player_key: player, menu_allowed: true },
      },
      n,
      'test',
    )
    finish(s, job, write)
    const d = s.get('decision', player, b.id)!
    assert.equal(d.eval.arm, arm)
    assert.equal(d.eval.action, arm === 'holdout' ? 'no_action' : 'normal')
    return d
  }
  return {
    s,
    b,
    assign,
    time,
    read: (d: Decision) => s.get('decision', d.player, b.id)!,
    report: () => buildExperimentReport(s, b),
    feed: (receipts: unknown[], until?: number) =>
      s.tx(() => importHermes(s, b, { receipts, complete_through: until && iso(start + until * hour) })),
    login: (d: Decision) =>
      feedback(b, 'logins', [
        { player_key: d.player, event_name: 'login', event_id: 'e1', occurred_at: iso(start + hour) },
      ]),
  }
}

test('verified execution plans cannot inherit unverified training or accept legacy observations', (t) => {
  const { s, b, assign } = fixture(t)
  const d = assign('ai')
  assert.equal(d.requiresExecution, true)
  assert.equal(compatible(adaptiveCoffeebarExperiment(), b.config), false)
  const { player_key, receipt_id, delivery, occurred_at } = receipt(d)
  assert.throws(
    () => importExecutions(s, b, [{ player_key, receipt_id, delivery, occurred_at }]),
    /HERMES_RECEIPT_REQUIRED/,
  )
  assert.throws(
    () => importExecutions(s, b, { player_key: d.player, delivery: 'sent' }, true),
    /HERMES_RECEIPT_REQUIRED/,
  )
  const p = structuredClone(b.config)
  p.experiment!.verification!.targetPercent = 0.4
  assert.equal(schema.safeParse(p).success, false)
})
test('pending, overdue and late backfill rebuild the model, without excluding failures from ITT', (t) => {
  const { s, b, assign, time, report, read, feed, login } = fixture(t)
  const ai = assign('ai'),
    manual = assign('manual')
  assign('holdout')
  assert.equal(report().reconciliation?.pending, 2)
  time(0.5)
  assert.equal(report().reconciliation?.missing, 2)
  time(73)
  login(manual)
  assert.equal(s.model(b.id).n, 0)
  assert.ok(report().final)
  const send = receipt(ai)
  const delivered = receipt(ai, 'delivered', 2000)
  const outcome = feed([delivered, send, delivered, receipt(manual, 'failed')], 71)
  assert.equal(outcome.accepted, 3)
  assert.equal(outcome.duplicate, 1)
  assert.equal(read(ai).delivery, 'delivered')
  assert.equal(read(ai).executions?.length, 2)
  assert.equal(trainable(read(ai)), true)
  assert.equal(s.model(b.id).n, 1)
  assert.equal(report().reconciliation?.passed, false)
  feed([], 72)
  const r = report()
  assert.equal(r.reconciliation?.passed, true)
  assert.equal(r.reconciliation?.confirmed, 2)
  assert.equal(r.reconciliation?.sent, 0)
  assert.equal(r.reconciliation?.delivered, 1)
  assert.equal(r.reconciliation?.failed, 1)
  assert.equal(r.reconciliation?.noAction, 1)
  assert.equal(r.ready, 3)
  assert.equal(r.arms[1].converted, 1)
  assert.equal(r.arms[1].failed, 1)
  assert.equal(r.validation?.status, 'blocked')
  assert.equal(feed([send]).duplicate, 1)
  assert.equal(feed([{ ...send, message_id: 'changed' }]).anomalies, 1)
  assert.equal(read(ai).executionInvalid, true)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(report().reconciliation?.passed, false)
})
test('holdout attempts, wrong sends and non-existent decisions pause intake and remain auditable', (t) => {
  const { s, b, assign, time, feed, report } = fixture(t)
  const no = assign('holdout'),
    a = assign('ai'),
    bounced = assign('manual', 'rejected')
  time(0.1)
  const send = receipt(a)
  const misuse = { ...receipt(no), action_id: 'normal' }
  const result = feed([
    misuse,
    send,
    { ...send, receipt_id: 'next', message_id: 'another' },
    receipt(bounced),
    { ...send, receipt_id: 'unknown', player_key: 'stranger' },
  ])
  assert.equal(result.anomalies, 4)
  assert.ok(s.get('binding', b.id)?.paused)
  assert.equal(feed([misuse]).anomalies, 0)
  const r = report().reconciliation!
  assert.equal(r.writeFailed, 1)
  assert.equal(r.unauthorized, 1)
  assert.equal(r.unexpected, 2)
  assert.equal(r.conflicts, 1)
  assert.ok(!JSON.stringify(r).includes('stranger'))
})
test('foreign keys, impossible timestamps and message collisions cannot certify a send', (t) => {
  const { assign, time, feed, read, report } = fixture(t)
  const a = assign('ai'),
    other = assign('manual'),
    c = assign('ai'),
    d = assign('ai')
  time(1)
  assert.throws(() => feed([receipt(a), { ...receipt(other), occurred_at: 'invalid' }]))
  assert.throws(() => feed([], 3), /HERMES_COVERAGE_INVALID/)
  assert.equal(read(a).hermes, undefined)
  feed([
    receipt(a),
    { ...receipt(other), message_id: receipt(a).message_id },
    receipt(c, 'sent', -1),
    { ...receipt(d), run_id: 'BAD' },
  ])
  assert.equal(report().reconciliation?.conflicts, 4)
  assert.equal(read(d).hermes, undefined)
  assert.equal(read(c).hermes, undefined)
  assert.ok(read(a).executionInvalid && read(other).executionInvalid)
})
test('daily polling checks every route, handles interrupted reads, preserves unknowns and never creates a send timestamp', async (t) => {
  const s = new Store('test', ':memory:')
  const old = process.env.HERMES_EXECUTION_MAP
  t.after(() => {
    s.db.close()
    if (old === undefined) delete process.env.HERMES_EXECUTION_MAP
    else process.env.HERMES_EXECUTION_MAP = old
  })
  const p = verifiedCoffeebarExperiment()
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  const at = s.now() - 74 * hour
  const date = dateKey(at)
  for (const [id, arm] of [
    ['alice', 'ai'],
    ['bob', 'holdout'],
  ] as const) {
    const action = arm === 'ai' ? 'normal' : 'no_action'
    s.put(
      'decision',
      id,
      {
        player: id,
        id: 'D' + id,
        at,
        end: at + 72 * hour,
        write: 'accepted',
        binding: b.id,
        gaps: [],
        attempts: 1,
        rewards: [],
        route: p.run + '|' + action,
        requiresExecution: arm === 'ai',
        eval: { arm, action, model: 'M000', x: [], scores: [], features: {}, excluded: {} },
      },
      b.id,
    )
  }
  process.env.HERMES_EXECUTION_MAP = '{}'
  assert.throws(() => s.tx(() => flowMap(s, b)), /HERMES_MAP_REQUIRED/)
  process.env.HERMES_EXECUTION_MAP = JSON.stringify({ [p.run]: { flowUuid, nodes } })
  const report = () => buildExperimentReport(s, s.get('binding', b.id)!).reconciliation!
  let mode = 'extra'
  const run = () =>
    syncHermes(
      s,
      b,
      async () => assert.fail(),
      async (input) => {
        assert.equal(input.flowUuid, flowUuid)
        const first = input.date === date
        const hit = first && input.nodeId === '1'
        if (input.nodeId === '2' && mode === 'interrupt') throw Error('private')
        return {
          nodeUuid: flowUuid + '_' + input.nodeId,
          emailNodes: mode === 'extra' ? ['1', '2', '3', '4'] : Object.keys(nodes),
          sent: hit && mode !== 'pending' ? ['alice'] : [],
          failed: [],
          unconfirmed:
            hit && mode === 'pending'
              ? ['alice']
              : first && input.nodeId === '3' && mode === 'violate'
                ? ['bob']
                : [],
        }
      },
    )
  await run()
  assert.equal(report().error, 'HERMES_NODE_COVERAGE')
  mode = 'interrupt'
  await run()
  assert.equal(report().error, 'HERMES_SYNC_FAILED')
  assert.equal(report().confirmed, 0)
  mode = 'pending'
  await run()
  assert.equal(report().missing, 1)
  assert.equal(report().unconfirmed, 1)
  assert.equal(report().failed, 0)
  mode = 'sent'
  await run()
  await run()
  assert.equal(report().sent, 1)
  assert.ok(report().passed)
  assert.equal(report().duplicate, 0)
  assert.equal(s.get('decision', 'alice', b.id)?.executions, undefined)
  mode = 'violate'
  await run()
  assert.equal(report().unauthorized, 1)
  assert.ok(report().paused)
  assert.ok(!report().passed)
})
test('no-send 1772 replay refuses to learn from historical conversions or validate a lift', () => {
  const r = replay1772(
    Array.from({ length: 90 }, (_, i) => ({ features: { login_count_30d: 3 }, hit: i % 10 === 0 })),
    true,
    undefined,
    true,
  )
  assert.equal(r.training, 0)
  assert.equal(r.hits, 9)
  assert.equal(r.validation?.status, 'blocked')
  assert.equal(r.missingExecution! + r.noAction!, 90)
})

test('end-to-end lift is gated by complete execution coverage and is withdrawn after a late holdout violation', (t) => {
  const { s, time, launch, feedback } = setup(t)
  const p = verifiedCoffeebarExperiment()
  p.validHours = 1
  p.experiment!.verification = { baselinePercent: 20, targetPercent: 42.2, graceMinutes: 30 }
  p.experiment!.coldStart!.explorePercent = 0
  const b = launch(p)
  const left = { ai: 90, manual: 90, holdout: 20 }
  const attempts = [],
    events = []
  let control: Decision | undefined
  for (let i = 0; left.ai || left.manual || left.holdout; i++) {
    const player = 'cohort_' + i
    const arm = experimentArm(p.experiment!, b.id, player)
    if (!left[arm]) continue
    const job = prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: { ...example(p), player_key: player, menu_allowed: true },
      },
      i + 1,
      'test',
    )
    finish(s, job, 'accepted')
    const d = job.d!
    if (arm === 'holdout') control = d
    else attempts.push(receipt(d, arm === 'manual' && left[arm] === 1 ? 'blocked' : 'sent'))
    if (--left[arm] < { ai: 50, manual: 18, holdout: 5 }[arm])
      events.push({
        event_id: 'e' + i,
        player_key: player,
        event_name: 'login',
        occurred_at: iso(start + hour),
      })
  }
  time(73)
  feedback(b, 'all', events)
  const report = () => buildExperimentReport(s, b)
  assert.equal(report().validation?.status, 'blocked')
  const send = (receipts: unknown[]) =>
    s.tx(() => importHermes(s, b, { receipts, complete_through: iso(s.now()) }))
  assert.equal(send(attempts).accepted, 180)
  assert.equal(report().reconciliation?.blocked, 1)
  assert.equal(report().validation?.status, 'positive')
  assert.equal(report().arms[1].converted, 18)
  assert.equal(s.model(b.id).n, 90)
  send([{ ...receipt(control!), action_id: 'normal' }])
  assert.equal(report().validation?.status, 'blocked')
  assert.equal(report().assigned, 200)
})
