import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store, digest } from '../lib/store'
import { demo44 } from '../lib/demo44'
import { demoProgram } from '../lib/commercial-demo'
import { launch } from '../lib/release-demo'
import {
  autopilotDefaults,
  journeyDefaults,
  sequenceDefaults,
  hour,
  example,
  schema,
  type Decision,
} from '../lib/domain'
import { importManual, fixtureManual } from '../lib/baseline41'
import { audit44, deferClick44, next44 } from '../lib/sequence44'
import { finish, prepare } from '../lib/service'
import { importHermes, reconciliationReport } from '../lib/hermes-reconciliation'
import { sendCost } from '../lib/experiment-impact'
import { ingest } from '../lib/feedback'
import { importClicks, runCycle } from '../lib/commercial-cycle'
import { cadence44, cold44, continuation44, fitHurdle44 } from '../lib/learning44'
import { sequentialCommercialExperiment } from '../lib/coffeebar-v310'
import { buildGraph42 } from '../lib/hermes42'
import { permit42 } from '../lib/permit42'
import { operate43, supervise44 } from '../lib/ops43'
import { buildExperimentReport } from '../lib/experiment-report'

function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const p = demoProgram()
  p.hours = 60
  const seq = { ...sequenceDefaults, gapHours: 12, maxSteps: 3 }
  Object.assign(p.experiment!.optimization!.intelligence!.program!, {
    adaptive: true,
    autopilot: {
      ...autopilotDefaults,
      hours: [8],
      gapHours: 12,
      journey: { ...journeyDefaults, schedule: 'fixed', sequence: seq },
    },
  })
  const b = launch(s, p)
  const keys = Array.from({ length: 60 }, (_, i) => 'test' + i)
  function lock(next = 'member') {
    return s.tx(() =>
      importManual(s, b, {
        origin: 'csv',
        reference: 'locked',
        run_id: p.run,
        source_id: p.source,
        part: 1,
        total: keys.length,
        final: true,
        rows: keys.map((player_key) => ({
          player_key,
          action_id: 'normal',
          schedule: {
            send_hour: 8,
            followups: [
              { action_id: next, send_hour: 8 },
              { action_id: 'cart', send_hour: 8 },
            ],
          },
        })),
      }),
    )
  }
  function submit(player_key: string) {
    return s.tx(() => {
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: {
            ...example(p),
            player_key,
            menu_allowed: true,
            cart_allowed: true,
            member_allowed: true,
          },
        },
        1,
        'req',
      )
      finish(s, job, 'accepted')
      return job
    })
  }
  function manual() {
    lock()
    for (const key of keys) {
      const d = submit(key).d
      if (d?.eval.arm === 'manual') return d
    }
    throw Error('no manual group')
  }
  const read = (d: Decision) => s.get('decision', d.player, b.id)!
  function receipt(d: Decision, message_id = 'm' + d.id, delivery = 'sent') {
    return s.tx(() =>
      importHermes(s, b, {
        receipts: [
          {
            player_key: d.player,
            run_id: p.run,
            receipt_id: 'r' + d.id + delivery,
            decision_id: d.id,
            message_id,
            node_id: 'n' + d.eval.action,
            flow_uuid: 'local',
            route: d.route,
            action_id: d.eval.action,
            occurred_at: new Date(s.now()).toISOString(),
            delivery,
          },
        ],
      }),
    )
  }
  return { s, b, p, lock, submit, manual, read, receipt }
}

test('V4.4 逐人后续策略只在消息回执后执行，每人一次入组，按消息对账', (t) => {
  const { s, b, manual, read, submit, receipt } = setup(t)
  const d = manual()
  assert.equal(submit(d.player).item.error, 'V430_ALREADY_ROUTED')
  assert.equal(read(d).steps44, undefined)
  assert.equal(receipt(d).accepted, 1)
  assert.equal(receipt(d).duplicate, 1)
  assert.equal(submit(d.player).item.error, 'V430_SCHEDULED')
  for (const [i, action] of ['member', 'cart'].entries()) {
    s.put('clock', 'time', b.start + (i + 1) * 24 * hour)
    const job = submit(d.player)
    assert.equal(job.item.error, undefined)
    assert.equal(job.d!.eval.action, action)
    assert.equal(job.d!.parent44, d.id)
    assert.equal(job.d!.at, d.at)
    assert.equal(submit(d.player).item.error, 'V430_ALREADY_ROUTED')
    assert.equal(receipt(job.d!).accepted, 1)
  }
  const root = read(d)
  assert.equal(root.id, d.id)
  assert.equal(root.steps44!.length, 2)
  assert.equal(audit44(b, root), true)
  assert.equal(submit(d.player).item.error, 'V430_ALREADY_ROUTED')
  assert.equal(sendCost(root, 5), 15)
  runCycle(s, b.id)
  const links = JSON.parse(s.get('meta', b.id, 'backfill41')!).assignments
  const mapping = links.find((x: { root_decision_id: string }) => x.root_decision_id === root.id)
  assert.equal(mapping.account_ref, digest([b.config.run, d.player]))
  assert.equal(mapping.messages.length, 3)
  assert.equal(mapping.messages[1].decision_id, root.steps44![0].id)
  assert.equal(mapping.player_key, undefined)
  assert.equal(reconciliationReport(s, b, [root]).confirmed, 3)
  assert.equal(
    s.db.prepare('select count(*) as n from contact_usage where player=?').get(d.player)?.n,
    3,
  )
  assert.equal(buildExperimentReport(s, b).assigned, s.all('decision', b.id).length)
  root.steps44![0].eval.action = 'normal'
  assert.equal(audit44(b, root), false)
})
test('V4.4 已转化用户不会收到排队中的下一条，未发送部分不计费', (t) => {
  const { s, b, p, manual, receipt, read, submit } = setup(t)
  const d = manual()
  receipt(d)
  s.put('clock', 'time', b.start + 24 * hour)
  const iso = (ms: number) => new Date(b.start + ms).toISOString()
  ingest(s, {
    source_id: p.source,
    population_id: p.population,
    event_name: p.event,
    batch_id: 'one',
    coverage_start: iso(0),
    coverage_end: iso(hour * 24),
    is_complete: true,
    events: [{ event_id: 'win', player_key: d.player, event_name: p.event, occurred_at: iso(hour) }],
  })
  assert.equal(submit(d.player).item.error, 'V430_WITHHELD')
  assert.equal(read(d).steps44![0].dispatch43!.exit, 'converted')
  assert.equal(sendCost(read(d), 5), 5)
})
test('V4.4 消息 ID 不能跨步骤复用，点击按子消息验证', (t) => {
  const { s, b, p, manual, receipt, submit } = setup(t)
  const d = manual()
  receipt(d)
  s.put('clock', 'time', b.start + 24 * hour)
  const child = submit(d.player).d!
  assert.throws(
    () =>
      importClicks(s, b, {
        run_id: p.run,
        complete_through: new Date(s.now()).toISOString(),
        clicks: [
          {
            event_id: 'fake',
            decision_id: child.id,
            player_key: d.player,
            message_id: 'm' + d.id,
            occurred_at: new Date(s.now()).toISOString(),
          },
        ],
      }),
    /CLICK_MISMATCH/,
  )
  // Both the primary and the child are now disputed.
  assert.equal(receipt(child, 'm' + d.id).anomalies, 2)
  assert.equal(s.get('binding', b.id)!.paused, true)
})
test('V4.4 已失败消息取消后续，点击等待遵守原窗口', (t) => {
  const { s, b, manual, receipt, read } = setup(t)
  const d = manual()
  receipt(d)
  const child = read(d).steps44![0]
  child.dispatch43!.policy = 'adaptive'
  deferClick44(b, child, b.start + 20 * hour)
  assert.equal(child.dispatch43!.planned, b.start + 48 * hour)
  deferClick44(b, child, b.start + 47 * hour)
  assert.equal(child.write, 'withheld')
  receipt(d, 'm' + d.id, 'failed')
  assert.equal(read(d).steps44![0].write, 'withheld')
  s.put('clock', 'time', b.start + 40 * hour)
  runCycle(s, b.id)
  assert.equal(sendCost(read(d), 5), 5)
})
test('V4.4 锁定前拒绝无效动作和单人预算不足的多次策略', (t) => {
  const { p, lock } = setup(t)
  assert.throws(() => lock('unknown'), /V440_MANUAL_SEQUENCE/)
  p.experiment!.optimization!.autonomy!.unitCents = 13
  assert.equal(schema.safeParse(p).success, false)
})
test('V4.4 合成多步实验对账后按参与者核算，保留负增量和随机对照', () => {
  const v = demo44(demoProgram())
  assert.ok(v.ready && v.steps.every((x) => x.sent > 0) && !v.pending)
  assert.equal(
    v.arms.reduce((n, x) => n + x.n, 0),
    1000,
  )
  assert.ok(v.repeat.every((x) => x.delta != null))
  assert.ok(v.benchmark.a > 0 && v.benchmark.o > 0)
  for (const x of v.comparisons) assert.ok(Math.abs(x.gross! - x.refund! - x.cost! - x.net!) < 1e-6)
  const ai = v.arms.find((x) => x.arm === 'ai')!
  assert.equal(ai.cost, ai.contacts * 5 + ai.n * 3)
  assert.equal(v.arms.find((x) => x.arm === 'holdout')!.contacts, 0)
  assert.ok(v.comparisons.find((x) => x.against === 'manual')!.net! < 0)
})
test('V4.4 冷启动对冲突先验降权，稀疏样本缩小刷新批次', () => {
  const base = { a: 0.5, b: 0.5 }
  const stat = { mean: 100, prior: 20, local: 1, rejected: false }
  const pool = { a: stat, b: { ...stat, mean: -20 } }
  const a = cold44(['a', 'b'], base, pool, 1)
  assert.ok(a.a > a.b && a.b > 0 && Math.abs(a.a + a.b - 1) < 1e-9)
  assert.deepEqual(cold44(['a', 'b'], base, { ...pool, a: { ...stat, rejected: true } }, 0), base)
  assert.ok(cold44(['a', 'b'], base, pool, 1000).a < a.a)
  assert.deepEqual([cadence44(20, 10, 0), cadence44(20, 500, 10), cadence44(20, 500, 30)], [5, 10, 20])
})
test('V4.4 重复触达只使用有继续和停止双侧支持的成熟随机样本', () => {
  const rows = Array.from({ length: 44 }, (_, i) => ({
    batch: 0,
    features: {},
    converted: true,
    action: 'normal',
    baseline: 'normal',
    candidates: ['normal', 'no_action'],
    probeRate: 0.25,
    netCents: i % 2 ? 120 : 100,
    continuations: [
      { mode: 'probe' as const, index: 2, probability: 0.5, selected: !!(i % 2), group: 'all' },
    ],
  }))
  assert.deepEqual(continuation44(rows.slice(0, 20)), {})
  assert.equal(continuation44(rows)['2/all'].lower, 20)
  assert.deepEqual(continuation44(rows.map((r) => ({ ...r, netCents: null }))), {})
  const p = demoProgram()
  const train = rows.map((r) => ({ ...r, weight: 1, y: 95, revenueCents: 100, grossCents: 100 }))
  assert.equal(fitHurdle44(p, train, train, () => 95)?.weight, 0)
  assert.ok(fitHurdle44(p, train, train, () => 1)!.weight > 0)
})

test('V4.4 预授权绑定版本与专属心跳，异常时失效且撤权后不重启', async (t) => {
  const s = new Store('simulation', ':memory:')
  const previous = process.env.V440_OPERATIONS
  t.after(() => {
    s.db.close()
    if (previous === undefined) delete process.env.V440_OPERATIONS
    else process.env.V440_OPERATIONS = previous
  })
  const policy = sequentialCommercialExperiment()
  policy.experiment!.economics = { aiCostCents: 3, sendCostCents: 5 }
  policy.experiment!.optimization!.autonomy!.riskAccepted = true
  const b = launch(s, policy)
  fixtureManual(s, b, [{ player_key: 'anon', action_id: 'normal' }])
  s.env = 'test'
  process.env.V440_OPERATIONS = 'yes'
  const p = b.config
  const bank = p.experiment!.optimization!.intelligence!.program!.bank
  const graph = buildGraph42(b, {
    run: p.run,
    entry: { entryControlLimits: {} },
    webhook: { channelId: 'hook', meetBranchId: 'yes', notMeetBranchId: 'no', contentList: [p.run] },
    split: {
      branchList: [
        ...bank.map(({ action }) => ({
          branchType: 1,
          branchId: action,
          targetDefinitionRequest: { field: p.property, value: p.run + '|' + action },
        })),
        { branchType: 2, branchId: 'else' },
      ],
    },
    emails: Object.fromEntries(bank.map(({ action }) => [action, { channelId: 'mail' }])),
  })
  const flow = {
    flow_uuid: '1_2',
    flow_id: '1',
    flow_name: p.run,
    project_id: 1772,
    mapping_status: 6,
    node_list: graph.nodes.map((n, i) => ({ ...n, node_id: String(i + 1) })),
    edge_list: graph.edges.map((e) => ({ ...e, source_branch_id: e.sourceBranchId })),
  }
  let enabled = 1
  const calls: string[] = []
  const fake = async (args: string[]) => {
    if (args[2] === 'manage') {
      const action = args[args.indexOf('--action') + 1]
      calls.push(action)
      flow.mapping_status = action === 'pause' ? 7 : 6
      return {}
    }
    if (args[0] === 'engage-setting')
      return {
        items: [
          { channel_id: 'hook', channel_status: 1, channel_sub_biz_type: 'webhook' },
          {
            channel_id: 'mail',
            channel_status: enabled,
            channel_sub_biz_type: 'aws_ses_email',
            email: 'MARKETING',
          },
        ],
      }
    if (args[2] === 'list') return { total: 1, items: [flow] }
    if (args[2] === 'get') return { flow }
    throw Error('remote writes forbidden')
  }
  const run = (op: string, approval?: string) => operate43(s, b, { op, approval }, fake)
  const scan = await run('inspect')
  assert.ok(scan.fingerprint && !scan.pinned && !scan.active)
  await assert.rejects(run('pin', 'stale'), /PIN_REVIEW/)
  const pinned = await run('pin', scan.fingerprint)
  assert.ok(pinned.bound && pinned.pinned && !pinned.active)
  s.put('clock', 'watch', s.now(), 'worker42')
  assert.ok(!permit42(s, b).online)
  s.put('clock', 'watch', s.now(), 'worker44')
  assert.ok(permit42(s, b).online)
  await assert.rejects(run('start', 'stale'), /START_REVIEW/)
  await assert.rejects(run('start', pinned.hash), /INTAKE_BLOCKED/)
  await assert.rejects(run('schedule', 'old'), /V440_SCHEDULE/)
  const queued = await run('schedule', pinned.authorization)
  assert.equal(queued.automation, 'queued')
  assert.equal(await supervise44(s, b, { pending: 0 }, fake), 'queued')
  assert.equal(await supervise44(s, b, { pending: 1 }, fake), 'expired')
  assert.equal(permit42(s, b).active, false)
  await run('stop')
  assert.equal(await supervise44(s, b, { pending: 0 }, fake), 'cancelled')
  const env = {
    TA_PROFILE_ENABLED: 'yes',
    TA_PROFILE_PROJECT_ID: '1772',
    TA_PROFILE_APP_ID: '0'.repeat(32),
    TA_PROFILE_RUN: p.run,
    TA_PROFILE_RECEIVER: 'https://receiver-ta-demo.thinkingdata.cn',
    TA_PROFILE_ACCOUNTS: 'anon',
    FEEDBACK_TOKEN: 'feedback-synthetic',
  }
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
    process.env[name] = value
  }
  s.put(
    'meta',
    digest('anon'),
    JSON.stringify({
      asOf: s.now(),
      availableAt: s.now(),
      historical: false,
      values: { login_count_30d: 0, active_days_30d: 0 },
    }),
    'ta_features_1772_v1',
  )
  s.put('clock', 'through', s.now(), 'exposure:' + b.id)
  s.put(
    'meta',
    b.id,
    JSON.stringify({
      at: s.now(),
      next: s.now() + 60000,
      model: 'M000',
      trained: 0,
      status: 'ok',
      pending: 0,
    }),
    'commercial-cycles',
  )
  flow.mapping_status = 1
  const fresh = await run('inspect')
  assert.deepEqual(fresh.blocked, ['执行授权'])
  await run('schedule', fresh.authorization)
  assert.equal(await supervise44(s, b, { pending: 0 }, fake), 'running')
  assert.ok(permit42(s, b).active)
  assert.equal(await supervise44(s, b, { pending: 0 }, fake), 'running')
  assert.equal(await supervise44(s, b, { pending: 0, error: 'lost feed' }, fake), 'paused')
  assert.deepEqual(calls, ['approve', 'pause'])
  assert.equal(permit42(s, b).active, false)
  enabled = 0
  await assert.rejects(run('inspect'), /CHANNEL_DISABLED/)
  assert.equal(permit42(s, b).bound, false)
})

test('V4.4 真实后续触达需要三类新鲜水位，过期不能放行', (t) => {
  const { s, b, p, manual, receipt, read } = setup(t)
  const d = manual()
  receipt(d)
  s.put('clock', 'time', b.start + 24 * hour)
  const root = read(d)
  const now = s.now()
  s.now = () => now
  s.env = 'test'
  assert.throws(() => next44(s, b, root, s.now()), /V440_STALE/)
  s.put('clock', 'coverage', s.now(), 'hermes:' + b.id)
  s.put('clock', 'through', s.now(), 'exposure:' + b.id)
  assert.throws(() => next44(s, b, root, s.now()), /V440_STALE/)
  s.env = 'simulation'
  const iso = (ms: number) => new Date(b.start + ms).toISOString()
  ingest(s, {
    source_id: p.source,
    population_id: p.population,
    event_name: p.event,
    batch_id: 'fresh',
    coverage_start: iso(0),
    coverage_end: iso(hour * 24),
    is_complete: true,
    events: [],
  })
  s.env = 'test'
  assert.equal(next44(s, b, root, s.now()).id, root.steps44![0].id)
  assert.throws(() => next44(s, b, root, s.now() + 6 * 60000), /V440_STALE/)
})
