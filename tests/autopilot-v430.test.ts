import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { digest, Store } from '../lib/store'
import { autopilotDefaults, example, hour, journeyDefaults } from '../lib/domain'
import { demoProgram, commercialDemo } from '../lib/commercial-demo'
import { journeyCommercialExperiment } from '../lib/coffeebar-v310'
import { buildGraph42 } from '../lib/hermes42'
import { fixtureManual, importManual } from '../lib/baseline41'
import { launch, simulateDay } from '../lib/release-demo'
import { finish, prepare } from '../lib/service'
import { buildExperimentReport } from '../lib/experiment-report'
import { runCycle } from '../lib/commercial-cycle'
import { shrink43, blend43 } from '../lib/learning43'
import { inventory43, verifyChannels43 } from '../lib/channels43'
import { operate43 } from '../lib/ops43'
import { seedHistory43 } from '../lib/continuous43'
import { sequenceDefaults } from '../lib/domain'
import { history42, chooseWindow42 } from '../lib/timing42'
import { permit42 } from '../lib/permit42'

function setup(t: TestContext, mode: 'split' | 'fixed' = 'fixed') {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const p = demoProgram()
  Object.assign(p.experiment!.optimization!.intelligence!.program!, {
    adaptive: true,
    autopilot: { ...autopilotDefaults, hours: [8, 9], journey: { ...journeyDefaults, schedule: mode } },
  })
  const b = launch(s, p)
  const keys = Array.from({ length: 80 }, (_, i) => 'user' + i)
  const lock = (send_hour?: number) =>
    s.tx(() =>
      importManual(s, b, {
        source_id: p.source,
        run_id: p.run,
        origin: 'csv',
        reference: 'locked',
        total: keys.length,
        part: 1,
        final: true,
        rows: keys.map((player_key) => ({
          player_key,
          action_id: 'normal',
          schedule:
            send_hour == null
              ? undefined
              : { send_hour, active_hour: 18, utc_offset: -6, weekly_max: 1, gap_hours: 36 },
        })),
      }),
    )
  const submit = (key: string) =>
    s.tx(() => {
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: {
            ...example(p),
            player_key: key,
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
  const manual = () => {
    lock(9)
    for (const k of keys) {
      const result = submit(k)
      if (result.d?.eval.arm === 'manual') return result.d
    }
    throw Error('no manual arm')
  }
  return { s, b, p, keys, submit, manual, lock }
}
test('V4.3 requires valid original timing, freezes at assignment and routes once on re-entry', (t) => {
  const { s, b, manual, lock, submit } = setup(t)
  assert.throws(() => lock(), /V430_MANUAL_TIME/)
  assert.throws(() => lock(20), /V430_MANUAL_SLOT/)
  const d = manual()
  assert.equal(d.dispatch43!.hour, 9)
  assert.equal(d.dispatch43!.gap, 36)
  assert.equal(d.dispatch43!.cap, 1)
  assert.equal(d.attempts, 0)
  assert.equal(submit(d.player).item.error, 'V430_SCHEDULED')
  const view = buildExperimentReport(s, b).center!.journey!
  assert.equal(view.arms.find((x) => x.arm === 'manual')!.waiting, 1)
  assert.equal(view.arms.find((x) => x.arm === 'manual')!.converted, null)
  assert.equal(s.db.prepare('SELECT 1 FROM contact_usage WHERE player=?').get(d.player), undefined)
  s.put('clock', 'time', s.now() + hour)
  const sent = submit(d.player)
  assert.equal(sent.item.error, undefined)
  assert.equal(sent.d!.id, d.id)
  assert.equal(sent.d!.at, d.at)
  assert.equal(sent.d!.dispatch43!.at, s.now())
  assert.equal(submit(d.player).item.error, 'V430_ALREADY_ROUTED')
  assert.equal(s.get('decision', d.player, b.id)!.attempts, 1)
})
for (const scenario of ['frequency', 'converted', 'missed'])
  test('V4.3 blocks pending dispatch after ' + scenario, (t) => {
    const { s, b, p, manual, submit } = setup(t)
    const d = manual()
    if (scenario === 'frequency')
      s.db
        .prepare(
          'INSERT INTO contact_usage(binding,player,kind,policy,action,at,day,cents) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run('other', d.player, p.identityType, 'other', 'normal', s.now(), '2026-01-01', 3)
    if (scenario === 'converted')
      s.put(
        'event',
        'one',
        {
          player_key: d.player,
          event_id: 'one',
          event_name: p.event,
          population: p.population,
          received: s.now() + 20,
          occurred_at: s.now() + 5,
        },
        p.source,
      )
    s.put('clock', 'time', s.now() + (scenario === 'missed' ? 2 : 1) * hour)
    if (scenario === 'missed') s.tx(() => runCycle(s, b.id))
    const later = submit(d.player)
    assert.equal(later.item.error, scenario === 'missed' ? 'PAUSED' : 'V430_WITHHELD')
    if (scenario === 'missed') assert.ok(s.get('meta', b.id, 'risk-stop'))
    const stored = s.get('decision', d.player, b.id)!
    assert.equal(stored.dispatch43?.exit, scenario)
    assert.equal(stored.attempts, 0)
    assert.equal(stored.write, 'withheld')
    assert.equal(stored.id, d.id)
    assert.equal(stored.awaitingSilenceCheck, true)
    assert.equal(buildExperimentReport(s, b).center!.journey!.arms.find((x) => x.arm === 'manual')!.n, 1)
  })
test('V4.3 nested trial includes every AI assignment and suppresses incomplete comparisons', (t) => {
  const { s, b, submit, keys, lock } = setup(t, 'split')
  lock(9)
  for (const key of keys) submit(key)
  const result = buildExperimentReport(s, b).center!.journey!
  const { a, o, diff } = result.study!
  assert.ok(a.n > 0 && o.n > 0)
  assert.equal(a.n + o.n, result.arms.find((x) => x.arm === 'ai')!.n)
  assert.equal(diff, null)
  assert.ok(s.all('decision', b.id).every((x) => x.eval.arm === 'ai' || !x.dispatch43!.study))
})
test('V4.3 rejects conflicting history, preserves exploration and emphasizes local active hours', () => {
  const ids = ['a', 'b', 'no_action']
  const v = shrink43(ids, { a: { n: 200, hits: 195 }, b: { n: 40, hits: 12 } }, 0.8, 12, {
    a: { n: 60, hits: 1 },
  })!
  assert.equal(v.rejected, 1)
  assert.equal(v.values.a, v.values.no_action)
  const weights = Object.values(
    blend43(ids, { a: 1, b: 0, no_action: 0 }, { a: 0, b: 1, no_action: 0 }, 500),
  )
  assert.ok(weights.every((x) => x > 0))
  assert.ok(Math.abs(weights.reduce((a, x) => a + x, 0) - 1) < 1e-10)
  const slots = Array.from({ length: 100 }, (_, i) =>
    chooseWindow42({
      cfg: { ...autopilotDefaults, hours: [8, 9] },
      group: 'all',
      records: [],
      now: 0,
      preferred: 8,
      seed: 'key' + i,
    }),
  )
  assert.ok(slots.every((x) => Math.abs(x.weight - (x.hour === 8 ? 0.6 : 0.4)) < 1e-10))
})
test('V4.3 real operations require explicit enablement. Local stop survives failed platform pause', async (t) => {
  const s = new Store('simulation', ':memory:')
  const prev = process.env.V430_OPERATIONS
  t.after(() => {
    s.db.close()
    if (prev == null) delete process.env.V430_OPERATIONS
    else process.env.V430_OPERATIONS = prev
  })
  const b = launch(s, journeyCommercialExperiment())
  s.env = 'test'
  const call = async () => {
    throw Error('unavailable')
  }
  process.env.V430_OPERATIONS = 'no'
  await assert.rejects(operate43(s, b, { op: 'create', approval: 'wrong' }, call), /WRITE_DISABLED/)
  process.env.V430_OPERATIONS = 'yes'
  s.put('meta', b.id, 'seal', 'flow-seal41')
  s.put('meta', 'flow', JSON.stringify({ flowUuid: '1_2', nodes: {} }), 'hermes:' + b.id)
  const pause = { op: 'pause', approval: digest(['pause', b.id, 'seal']) }
  await assert.rejects(operate43(s, b, pause, call), /unavailable/)
  assert.equal(JSON.parse(s.get('meta', b.id, 'permit42')!).state, 'off')
  let stopped = false
  const result = await operate43(s, b, pause, async (args) => {
    if (args[2] === 'manage') {
      assert.ok(args.includes('pause'))
      assert.equal(JSON.parse(args.at(-1)!)[0].flowId, '1')
      stopped = true
      return {}
    }
    return {
      flow: { flow_id: '1', project_id: 1772, flow_uuid: '1_2', mapping_status: stopped ? 7 : 6 },
    }
  })
  assert.ok('platformStopped' in result && result.platformStopped)
  assert.equal(permit42(s, b).active, false)
})
test('V4.3 excludes disabled and transactional senders', async () => {
  const catalog = await inventory43(async () => ({
    items: [
      { channel_id: 'a', channel_status: 1, channel_sub_biz_type: 'webhook' },
      { channel_id: 'b', channel_status: 0, channel_sub_biz_type: 'aws_ses_email', email: 'MARKETING' },
      { channel_id: 'c', channel_status: 1, channel_sub_biz_type: 'aws_ses_email', email: 'SERVICE' },
      { channel_id: 'd', channel_status: 1, channel_sub_biz_type: 'aws_ses_email', email: 'MARKETING' },
    ],
  }))
  assert.deepEqual(catalog.summary, { total: 4, enabled: 3, webhook: 1, marketing: 1 })
  const check = (channelId: string) =>
    verifyChannels43([{ type: 'email_push', config: { channelId } }], catalog)
  for (const k of ['a', 'b', 'c']) assert.throws(() => check(k), /V430_CHANNEL_DISABLED/)
  check('d')
})
test('V4.3 separated calibration, out-of-time evaluation, frozen confirmation and pre-period transfer', () => {
  const result = commercialDemo(
    (s, b, c) => {
      const draft = JSON.parse(s.get('meta', b.id, 'draft43')!)
      assert.equal(draft.experiment.confirmation.mode, 'commercial')
      assert.equal(draft.experiment.optimization.autonomy.riskAccepted, false)
      assert.equal(draft.experiment.confirmation.candidateBinding, b.id)
      assert.deepEqual(s.model(c.id).valueModel!.strata, s.model(b.id).valueModel!.strata)
      const next = { ...b, id: 'donorTarget', start: s.now(), end: s.now() + hour }
      next.config = { ...b.config, run: 'target43' }
      assert.ok(seedHistory43(s, next))
      assert.ok(history42(s, next)?.actions.normal)
      assert.equal(seedHistory43(s, next), undefined)
      assert.equal(s.all('decision', next.id).length, 0)
      const seq = structuredClone(next)
      seq.id = 'donorTarget44'
      seq.config.experiment!.optimization!.intelligence!.program!.autopilot!.journey!.sequence = {
        ...sequenceDefaults,
      }
      assert.ok(seedHistory43(s, seq))
      assert.equal(s.get('meta', seq.id, 'donor43'), b.config.run)
      assert.ok(history42(s, seq)?.actions.normal)
      assert.equal(s.model(seq.id).n, 0)
    },
    true,
    true,
    true,
  )
  const j = result.center.journey!
  assert.ok(j.confirmed && !result.center.approved)
  assert.equal(
    j.arms.reduce((n, x) => n + x.n, 0),
    1400,
  )
  assert.ok(j.effects.some((v) => v.action === 'cart' && v.n >= 5))
  assert.ok(result.offline! > 0)
  assert.ok(result.center.pairs[0].net! > 0)
})
test('V4.3 incremental training waits for a complete batch and flushes small tails at the deadline', (t) => {
  class FixedStore extends Store {
    override bindingId() {
      return 'B40Sandbox0000001'
    }
  }
  const s = new FixedStore('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const p = demoProgram()
  Object.assign(p.experiment!.optimization!.intelligence!.program!, {
    adaptive: true,
    autopilot: { ...autopilotDefaults, hours: [8], journey: { ...journeyDefaults, minBatch: 2000 } },
  })
  const b = launch(s, p)
  fixtureManual(
    s,
    b,
    ['one', 'two'].flatMap((tag) =>
      Array.from({ length: 120 }, (_, i) => ({
        player_key: p.run + '_' + tag + '_' + i,
        action_id: 'normal',
      })),
    ),
  )
  simulateDay(s, b, 'one', 120, 2)
  const train = () => s.tx(() => runCycle(s, b.id))
  const first = train()
  assert.ok(first.trained > 0)
  simulateDay(s, b, 'two', 120, 2)
  const next = train()
  assert.equal(next.model, first.model)
  assert.equal(JSON.parse(s.get('meta', b.id, 'learn43')!).waiting, true)
  s.put('clock', 'time', b.end)
  const closed = train()
  assert.ok(closed.trained > next.trained)
  assert.equal(train().model, closed.model)
})
test('V4.3 inspection verifies enabled channels, pins only a reviewed graph and rejects stale authorization', async (t) => {
  const s = new Store('simulation', ':memory:')
  const previous = process.env.V430_OPERATIONS
  t.after(() => {
    s.db.close()
    if (previous === undefined) delete process.env.V430_OPERATIONS
    else process.env.V430_OPERATIONS = previous
  })
  const b = launch(s, journeyCommercialExperiment())
  fixtureManual(s, b, [{ player_key: 'anon', action_id: 'normal' }])
  s.env = 'test'
  process.env.V430_OPERATIONS = 'yes'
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
  const fake = async (args: string[]) => {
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
  s.put('clock', 'watch', s.now(), 'worker43')
  assert.ok(permit42(s, b).online)
  await assert.rejects(run('start', 'stale'), /START_REVIEW/)
  await assert.rejects(run('start', pinned.hash), /INTAKE_BLOCKED/)
  enabled = 0
  await assert.rejects(run('inspect'), /CHANNEL_DISABLED/)
  assert.equal(permit42(s, b).bound, false)
})
