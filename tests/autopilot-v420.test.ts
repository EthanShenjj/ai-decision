import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../lib/store'
import { autopilotDefaults, day, example, hour, type Binding } from '../lib/domain'
import { autonomousCommercialExperiment } from '../lib/coffeebar-v310'
import { demoProgram, commercialDemo } from '../lib/commercial-demo'
import { launch } from '../lib/release-demo'
import { fixtureManual, manualLock } from '../lib/baseline41'
import { prepare, finish } from '../lib/service'
import { decide42, plan42 } from '../lib/policy42'
import { chooseWindow42, importHistory42, responsePrior42, history42, timing42 } from '../lib/timing42'
import { pull42 } from '../lib/feed42'
import { permit42, recordPermit42 } from '../lib/permit42'
import { buildGraph42, provision42, inspectGraph42, activate42 } from '../lib/hermes42'
import { syncFlow } from '../lib/commercial-flow'
import { tick } from '../lib/commercial-worker'
import type { Command } from '../lib/ta'

function setup(t: TestContext, project = false) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const p = project ? autonomousCommercialExperiment() : demoProgram()
  if (!project)
    Object.assign(p.experiment!.optimization!.intelligence!.program!, {
      adaptive: true,
      autopilot: { ...autopilotDefaults, hours: [9] },
    })
  const b = launch(s, p)
  const submit = () =>
    s.tx(() => {
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: {
            ...example(p),
            player_key: 'user0',
            menu_allowed: true,
            cart_allowed: true,
            member_allowed: true,
          },
        },
        1,
        'test',
      )
      if (job.d) finish(s, job, 'accepted')
      return job
    })
  return { s, b, p, submit }
}
const person = { player_key: 'user0', action_id: 'normal' }

test('V4.2 net action must clear silence and the individual baseline after costs and calibration error', () => {
  const run = (a: number, m: number, e = 0, fee = 0) =>
    decide42(
      autopilotDefaults,
      [
        { action: 'normal', value: m },
        { action: 'cart', value: a },
        { action: 'no_action', value: 0 },
      ],
      'normal',
      fee,
      { cart: e },
      false,
      0,
    )
  assert.equal(run(10, 2).action, 'cart')
  assert.equal(run(10, 2, 40).reason, 'retain')
  assert.equal(run(10, 2, 0, 8).reason, 'retain')
  assert.equal(run(-4, -10).reason, 'suppress')
  assert.equal(run(1, -10, 0, 1).action, 'no_action')
  assert.equal(run(6, 6).reason, 'retain')
  const options = [
    { action: 'normal', value: 0.08 },
    { action: 'cart', value: 0.09 },
    { action: 'no_action', value: 0 },
  ]
  assert.equal(
    decide42({ ...autopilotDefaults, fatigueCents: 20 }, options, 'normal', 0, {}, true, 0.025).reason,
    'retain',
  )
  assert.equal(
    decide42({ ...autopilotDefaults, fatigueCents: 20 }, options, 'normal', 0, {}, true, 0.005).reason,
    'switch',
  )
})
test('V4.2 constrained cold-start projection does not silently authorize hypothetical exposure', () => {
  const a = plan42(autonomousCommercialExperiment(), 3171, 800 / 3171, 1600 / 3171)
  assert.equal(a.enrolled, 300)
  assert.equal(a.mature, 200)
  assert.equal(a.current.probes, 0)
  assert.equal(a.seed.probes, 6.75)
  assert.equal(a.ceiling.probes, 40.5)
  assert.ok(a.ceiling.paid! < 1 && a.target! > 40000)
})
test('V4.2 balanced schedule preserves support and uses recent contact limits even across weeks', () => {
  const now = Date.UTC(2026, 0, 5)
  const cfg = { ...autopilotDefaults, hours: [9, 20], weeklyMax: 2 }
  const params = { cfg, now, group: 'low', seed: 'u', records: [] as number[] }
  const balanced = chooseWindow42(params)
  assert.equal(balanced.weight, 0.5)
  assert.equal(chooseWindow42({ ...params, table: { 'all/9': { n: 100, hits: 20 } } }).learned, false)
  const table = { 'all/9': { n: 100, hits: 0 }, 'all/20': { n: 100, hits: 90 } }
  const draws = Array.from({ length: 400 }, (_, i) =>
    chooseWindow42({ ...params, seed: 'person' + i, table }),
  )
  assert.ok(draws.filter((x) => x.hour === 20).length > 260)
  assert.ok(draws.some((x) => x.hour === 9 && x.gap > cfg.gapHours))
  assert.deepEqual(chooseWindow42(params), balanced)
  const delayed = chooseWindow42({ ...params, records: [now - hour, now - day, now - 8 * day] })
  assert.equal(delayed.recent, 2)
  assert.ok(delayed.due >= now + 6 * day)
})
test('V4.2 wait reserves neither an assignment nor a send. Retries keep the chosen hour', (t) => {
  const { s, b, submit } = setup(t)
  fixtureManual(s, b, [person])
  assert.equal(submit().item.error, 'V420_WAIT_FOR_SLOT')
  assert.equal(s.all('decision', b.id).length, 0)
  const window = timing42(s, b, person.player_key, {}).window
  assert.equal(window.hour, 9)
  assert.equal(window.due, s.now() + hour)
  s.put('clock', 'time', window.due)
  const first = submit()
  assert.ok(first.d, first.item.error)
  assert.equal(first.d.eval.usage?.window42?.hour, 9)
  assert.equal(s.all('decision', b.id).length, 1)
})
test('V4.2 pre-period response can only be a frozen, decayed exploration prior', (t) => {
  const { s, b } = setup(t)
  const v = {
    source_id: b.config.source,
    run_id: b.config.run,
    reference: 'period1',
    complete_through: new Date(b.start - 60 * day).toISOString(),
    cells: [
      { action_id: 'normal', hour: 9, sent: 20, converted: 1 },
      { action_id: 'cart', hour: 9, sent: 25, converted: 10 },
    ],
  }
  const load = (raw: unknown) => s.tx(() => importHistory42(s, b, raw))
  assert.throws(
    () => load({ ...v, complete_through: new Date(b.start + hour).toISOString() }),
    /HISTORY_SCOPE/,
  )
  assert.throws(() => load({ ...v, cells: [v.cells[0], v.cells[0]] }), /HISTORY_CELL/)
  assert.equal(load(v), load(v))
  assert.throws(() => load({ ...v, reference: 'change' }), /HISTORY_CONFLICT/)
  const h = history42(s, b)!
  assert.equal(h.decay, 0.5)
  const r = responsePrior42(['normal', 'cart', 'no_action'], h.actions, h.decay)!
  assert.ok(r.cart > r.no_action && r.no_action > r.normal)
  assert.equal(responsePrior42(['normal', 'member'], h.actions, h.decay), undefined)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(s.all('decision', b.id).length, 0)
  const other = setup(t)
  timing42(other.s, other.b, 'u', {})
  assert.throws(() => importHistory42(other.s, other.b, v), /HISTORY_FROZEN/)
})
test('V4.2 upstream cursor commits each accepted job once and stops before gaps or cross-run data', async (t) => {
  const { s, b } = setup(t)
  const job = {
    id: 'j1',
    kind: 'manual',
    run: b.config.run,
    body: {
      source_id: b.config.source,
      run_id: b.config.run,
      origin: 'csv',
      reference: 'crm1',
      total: 1,
      part: 1,
      final: true,
      rows: [person],
    },
  }
  const get = (sequence: number, run = job.run, url = 'https://example.invalid') =>
    pull42(s, b, url, 'x'.repeat(16), async (_, init) => {
      assert.equal(init!.redirect, 'error')
      const { binding, after } = JSON.parse(String(init!.body))
      return Response.json({ binding, after, run, more: false, items: [{ sequence, job }] })
    })
  await assert.rejects(get(1, job.run, 'http://example.invalid'), /V420_FEED_CONFIGURATION/)
  await assert.rejects(get(1, 'other'), /V420_FEED_SCOPE/)
  assert.equal(await get(1), 1)
  assert.equal(manualLock(s, b)?.count, 1)
  await assert.rejects(get(3), /V420_FEED_GAP/)
  assert.equal(s.get('clock', b.id, 'cursor42'), 1)
  assert.equal(await get(2), 0)
  assert.equal(s.get('clock', b.id, 'cursor42'), 2)
})

function native(b: Binding) {
  const p = b.config,
    actions = ['normal', 'cart', 'member']
  const materials = {
    run: p.run,
    entry: { entryControlLimits: {} },
    webhook: { meetBranchId: 'yes', notMeetBranchId: 'no', contentList: [p.run] },
    split: {
      branchList: [
        ...actions.map((x) => ({
          branchType: 1,
          branchId: x,
          targetDefinitionRequest: { field: p.property, value: p.run + '|' + x },
        })),
        { branchType: 2, branchId: 'other' },
      ],
    },
    emails: { normal: {}, cart: {}, member: {} },
  }
  const graph = buildGraph42(b, materials)
  const flow = {
    flow_uuid: '1_2',
    flow_name: p.run,
    flow_id: '1',
    mapping_status: 6,
    project_id: 1772,
    node_list: graph.nodes.map((n, i) => ({ ...n, node_id: String(i + 1) })),
    edge_list: graph.edges.map((e) => ({ ...e, source_branch_id: e.sourceBranchId })),
  }
  const calls: string[] = []
  const call: Command = async (args) => {
    const op = args[2]
    if (op === 'save') {
      const req = JSON.parse(args[args.indexOf('--req') + 1])
      calls.push(req.operation)
      if (req.operation === 'commit') assert.equal(req.confirmToken, 'fixture-confirm')
      return {
        result: {
          status: req.operation === 'build' ? 'ready_to_preview' : 'previewed',
          draft_id: 'abc',
          draft_version: 1,
          confirm_token: 'fixture-confirm',
          result: flow.flow_uuid,
        },
      }
    }
    calls.push(op)
    if (op === 'list') return { total: 1, items: [flow] }
    if (op === 'get') return { flow }
    if (op === 'manage') return {}
    if (op === 'schema') return { schema: {} }
    if (op === 'validate') return { validation: { valid: true } }
    throw Error(op)
  }
  return { materials, graph, flow, calls, call }
}
test('V4.2 Hermes validates paths and requires plan-specific approval before a single native draft', async (t) => {
  const { s, b } = setup(t, true)
  const { materials, graph, flow, calls, call } = native(b)
  const estimate = await provision42(s, b, materials, undefined, call)
  assert.equal(estimate.nodes, graph.nodes.length)
  await assert.rejects(provision42(s, b, materials, 'wrong', call), /V420_DRAFT_APPROVAL/)
  assert.equal(calls.length, 0)
  const result = await provision42(s, b, materials, estimate.hash, call)
  assert.equal(result.uuid, flow.flow_uuid)
  assert.deepEqual(calls.slice(-4), ['build', 'preview', 'commit', 'get'])
  await provision42(s, b, materials, estimate.hash, call)
  assert.equal(calls.filter((x) => x === 'commit').length, 1)
  const bad = structuredClone(flow)
  bad.edge_list.find((x) => x.source_branch_id === 'no')!.target = 'split'
  assert.throws(() => inspectGraph42(b, bad), /V420_FAIL_OPEN/)
  const wrong = structuredClone(materials)
  wrong.webhook.contentList = [b.config.run + 'OLD']
  assert.throws(() => buildGraph42(b, wrong), /V420_HOOK/)
  await assert.rejects(
    activate42(flow.flow_uuid, { id: '1', status: 0 }, call),
    /V420_HERMES_SUBMIT_REQUIRED/,
  )
  await activate42(flow.flow_uuid, { id: '1', status: 1 }, call)
  await activate42(flow.flow_uuid, { id: '1', status: 6 }, call)
  assert.equal(calls.filter((x) => x === 'manage').length, 1)
})
test('V4.2 lost create response cannot issue a second commit', async (t) => {
  const { s, b } = setup(t, true)
  const { materials, calls, call } = native(b)
  const { hash } = await provision42(s, b, materials, undefined, call)
  await assert.rejects(
    provision42(s, b, materials, hash, async (a) => {
      const response = await call(a)
      if (calls.at(-1) === 'commit') throw Error('network')
      return response
    }),
    /network/,
  )
  await assert.rejects(provision42(s, b, materials, hash, call), /V420_VERIFY_DRAFT_BEFORE_RETRY/)
  assert.equal(calls.filter((x) => x === 'commit').length, 1)
})
test('V4.2 worker heartbeat, locked roster, platform state, graph seal and operator stop all gate admission', async (t) => {
  const { s, b } = setup(t, true)
  const { flow, call } = native(b)
  const nodes = Object.fromEntries(
    flow.node_list.filter((x) => x.type === 'email_push').map((x) => [x.node_id, x.name]),
  )
  s.put('meta', 'flow', JSON.stringify({ flowUuid: flow.flow_uuid, nodes }), 'hermes:' + b.id)
  await syncFlow(s, b, call)
  const write = (state: 'armed' | 'starting' | 'off', hash = permit42(s, b).hash) =>
    s.tx(() => recordPermit42(s, b, hash, state))
  const orig = permit42(s, b).hash
  assert.throws(() => write('starting'), /V420_NOT_AUTHORIZED/)
  fixtureManual(s, b, [person])
  assert.throws(() => write('starting', orig), /V420_NOT_AUTHORIZED/)
  assert.throws(() => write('armed'), /V420_NOT_STARTED/)
  write('starting')
  assert.equal(write('armed').active, false)
  const beat = () => s.put('clock', 'watch', s.now(), 'worker42')
  beat()
  assert.equal(permit42(s, b).active, true)
  s.put('clock', 'time', s.now() + 120000)
  assert.equal(permit42(s, b).active, false)
  beat()
  flow.mapping_status = 7
  await syncFlow(s, b, call)
  assert.equal(permit42(s, b).active, false)
  flow.mapping_status = 6
  await syncFlow(s, b, call)
  assert.equal(permit42(s, b).active, true)
  s.put('meta', b.id, 'fixture', 'risk-stop')
  assert.equal(permit42(s, b).active, false)
  s.put('meta', b.id, '', 'risk-stop')
  assert.equal(write('off').active, false)
  write('starting')
  write('armed')
  flow.node_list.find((x) => x.type === 'email_push')!.config = { subject: 'changed' }
  await assert.rejects(syncFlow(s, b, call), /DISCOVERY_CHANGED/)
  assert.equal(permit42(s, b).active, false)
})
test('V4.2 worker health is durable and idle cycles do not auto-release', async (t) => {
  const { s, b } = setup(t)
  s.root = mkdtempSync(join(tmpdir(), 'v420-'))
  t.after(() => rmSync(s.root, { recursive: true, force: true }))
  const results = await tick(s, { only42: true, force: true })
  assert.equal(results.length, 1)
  assert.equal(results[0].release, undefined)
  assert.equal(s.all('meta', 'health42:' + b.id).length, 1)
  assert.deepEqual(await tick(s, { only42: true }), [])
})
test('V4.2 simulation exercises training, confirmation, per-arm reconciliation and attribution without authorizing rollout', () => {
  const result = commercialDemo(
    (s, pilot, c) => {
      const trained = s.model(pilot.id).valueModel!.timing42!
      assert.ok(trained['all/8'].n > 0)
      assert.deepEqual(s.model(c.id).valueModel?.timing42, trained)
    },
    true,
    true,
  )
  const center = result.center,
    auto = center.autonomous!
  assert.equal(result.passed, true)
  assert.equal(result.confirmation, 'positive')
  assert.equal(auto.active, false)
  assert.equal(center.approved, false)
  assert.equal(auto.booked, 1400)
  assert.ok(auto.counts.switch > 0 && auto.counts.retain > 0)
  assert.equal(
    Object.values(auto.counts).reduce((a, b) => a + b, 0),
    center.operations!.arms.find((a) => a.arm === 'ai')!.n,
  )
  assert.equal(
    auto.table.reduce((n, row) => n + row.assigned, 0),
    1400,
  )
  assert.ok(center.pairs[0].net! > 0)
})

test('V4.2 prior reservations made after initial scheduling delay all arms equally', (t) => {
  const { s, b, submit } = setup(t)
  fixtureManual(s, b, [person])
  assert.equal(timing42(s, b, person.player_key, {}).window.due, s.now() + hour)
  s.db
    .prepare(
      'INSERT INTO contact_usage(binding,player,kind,policy,action,at,day,cents) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(
      'other',
      person.player_key,
      b.config.identityType,
      'earlier',
      'normal',
      s.now(),
      '2026-01-01',
      1,
    )
  s.put('clock', 'time', s.now() + hour)
  const delayed = timing42(s, b, person.player_key, {}).window
  assert.equal(delayed.due, s.now() + day)
  assert.equal(submit().item.error, 'V420_WAIT_FOR_SLOT')
  assert.equal(s.all('decision', b.id).length, 0)
})
test('V4.2 lost topology invalidates the last successful worker check', async (t) => {
  const { s, b } = setup(t, true)
  const { flow, call } = native(b)
  const nodes = Object.fromEntries(
    flow.node_list.filter((x) => x.type === 'email_push').map((x) => [x.node_id, x.name]),
  )
  s.put('meta', 'flow', JSON.stringify({ flowUuid: flow.flow_uuid, nodes }), 'hermes:' + b.id)
  fixtureManual(s, b, [person])
  await syncFlow(s, b, call)
  assert.equal(permit42(s, b).bound, true)
  await assert.rejects(
    syncFlow(s, b, async () => {
      throw Error('unavailable')
    }),
    /unavailable/,
  )
  assert.equal(permit42(s, b).bound, false)
})
