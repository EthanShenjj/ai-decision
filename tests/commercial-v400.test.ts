import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../lib/store'
import { example, hour, schema, type Binding } from '../lib/domain'
import { commercialCoffeebarExperiment } from '../lib/coffeebar-v310'
import { demoProgram, commercialDemo } from '../lib/commercial-demo'
import { cycleState } from '../lib/commercial-center'
import { businessPlan } from '../lib/commercial-plan'
import { importClicks, applyBatch, candidateDraft, runCycle } from '../lib/commercial-cycle'
import { tick } from '../lib/commercial-worker'
import { discoverFlow } from '../lib/commercial-flow'
import { launch } from '../lib/release-demo'
import { experimentArm, enrollmentKey } from '../lib/experiment'
import { prepare, finish } from '../lib/service'
import { financeControl } from '../lib/experiment-finance'
import { posterior, type Knowledge } from '../lib/knowledge'
import { fitJoint, jointDistribution } from '../lib/contextual-sampling'
import { buildExperimentReport } from '../lib/experiment-report'

test('V4 exact approved combinations, shared stock, manual source and uniform support', () => {
  const p = demoProgram()
  const program = p.experiment!.optimization!.intelligence!.program!
  const ids = p.actions.map((a) => a.id)
  assert.equal(schema.safeParse(p).success, true)
  const mass = jointDistribution(p, ids, [])
  assert.ok(Math.abs(Object.values(mass).reduce((a, b) => a + b) - 1) < 1e-12)
  assert.ok(ids.every((id) => mass[id] >= 0.4 / ids.length))
  assert.ok(mass.normal > mass.cart)
  program.manualReference = ''
  assert.equal(schema.safeParse(p).success, false)
  program.manualReference = 'baseline'
  Object.assign(program.bank[2], {
    channel: 'email',
    content: 'benefits',
    incentive: 'voucher',
    stock: 2000,
  })
  assert.equal(schema.safeParse(p).success, false)
  program.bank[2].content = 'special'
  program.bank[2].stock = 99
  assert.equal(schema.safeParse(p).success, false)
  const real = commercialCoffeebarExperiment()
  real.experiment!.optimization!.intelligence!.program!.bank[0].channel = 'push'
  assert.equal(schema.safeParse(real).success, false)
})

test('V4 1772 requires complete flow inventory, exact campaign and unique routes', async (t) => {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const p = commercialCoffeebarExperiment()
  const plan = businessPlan(p, 3171, 800 / 3171)
  assert.deepEqual(
    [plan.max, plan.mature, plan.target, plan.gap, plan.probes],
    [300, 200, 44045, 43745, 0],
  )
  const paused = structuredClone(p)
  paused.experiment!.coldStart!.explorePercent = 0
  assert.equal(businessPlan(paused, 3171, 800 / 3171).target, null)
  const b = launch(s, p)
  const item = { flow_uuid: '0123_123', project_id: 1772, flow_name: p.run }
  const node_list = [
    { node_id: '1', type: 'webhook_push' },
    ...p.experiment!.optimization!.intelligence!.program!.bank.map((v, i) => ({
      node_id: String(i + 2),
      name: v.action,
      type: 'email_push',
    })),
  ]
  const call = async (args: string[]) =>
    args[2] === 'list' ? { total: 1, items: [item] } : { flow: { ...item, node_list } }
  const got = await discoverFlow(b, call)
  assert.equal(got.matched, 1)
  assert.ok(got.fingerprint)
  assert.equal(Object.keys(got.map!.nodes).length, 3)
  node_list.push({ ...node_list[1], node_id: '20' })
  await assert.rejects(discoverFlow(b, call), /DISCOVERY_DUPLICATE_ROUTE/)
  node_list.pop()
  node_list.pop()
  await assert.rejects(discoverFlow(b, call), /DISCOVERY_INCOMPLETE/)
  await assert.rejects(
    discoverFlow(b, async () => ({ total: 2, items: [item] })),
    /DISCOVERY_PARTIAL/,
  )
  await assert.rejects(
    discoverFlow(b, async () => ({ total: 2, items: [item, item] })),
    /DISCOVERY_AMBIGUOUS/,
  )
  assert.equal(
    (await discoverFlow(b, async () => ({ total: 1, items: [{ ...item, flow_name: p.run + 'OTHER' }] })))
      .matched,
    0,
  )
})

function participant(s: Store, b: Binding, tag: string) {
  const p = b.config
  const ids = p.actions.map((a) => a.id)
  const key = enrollmentKey(p, b.id)
  let i = 0,
    player
  do {
    player = tag + i++
  } while (experimentArm(p.experiment!, key, player, JSON.stringify(ids)) !== 'manual')
  const job = s.tx(() =>
    prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: {
          ...example(p),
          player_key: player,
          menu_allowed: true,
          member_allowed: true,
          cart_allowed: true,
        },
      },
      1,
      'test',
    ),
  )
  assert.ok(job.d, job.item.error)
  s.tx(() => finish(s, job, 'accepted'))
  return job.d
}

test('V4 retries preserve choice, decrement shared incentive once, exclude all depleted actions', (t) => {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const p = demoProgram()
  const bank = p.experiment!.optimization!.intelligence!.program!.bank
  Object.assign(bank[0], { incentive: 'voucher', stock: 1 })
  bank[1].stock = 1
  const b = launch(s, p)
  const d = participant(s, b, 'user')
  assert.equal(d.eval.action, 'normal')
  assert.equal(participant(s, b, 'user').id, d.id)
  assert.equal(s.get('clock', 'voucher', 'stock:' + b.id), 1)
  const other = participant(s, b, 'next')
  assert.ok(!['normal', 'member'].includes(other.eval.action))
  assert.deepEqual(other.eval.usage?.depleted, ['voucher'])
  assert.equal(s.get('clock', 'voucher', 'stock:' + b.id), 1)
  const center = buildExperimentReport(s, b).center!
  assert.equal(center.counts.clicked, null)
  assert.ok(center.pairs.every((x) => x.net == null && x.roi == null && x.conversions == null))
  assert.deepEqual(
    center.bank.slice(0, 2).map((x) => x.remaining),
    [0, 0],
  )
})

test('V4 reprocesses out-of-order click, deduplicates finance, detects drift and respects cadence', async (t) => {
  const s = new Store('simulation', ':memory:')
  const root = mkdtempSync(join(tmpdir(), 'v400-worker-'))
  s.root = root
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const p = demoProgram()
  const b = launch(s, p)
  const dir = join(root, 'inbox', b.id)
  mkdirSync(dir, { recursive: true })
  const d = participant(s, b, 'receipt')
  const iso = (n: number) => new Date(d.at + n * hour).toISOString()
  s.put('clock', 'time', d.at + 24 * hour)
  const ids = { decision_id: d.id, player_key: d.player }
  const batch = { run_id: p.run, complete_through: iso(24) }
  const click = { ...ids, event_id: 'event', message_id: 'msg', occurred_at: iso(2) }
  const body = { ...batch, clicks: [click] }
  const add = (name: string, job: unknown) =>
    writeFileSync(join(dir, name + '.json'), JSON.stringify(job))
  add('1', { id: 'one', run: p.run, kind: 'clicks', body })
  add('2', {
    id: 'two',
    run: p.run,
    kind: 'hermes',
    body: {
      complete_through: batch.complete_through,
      receipts: [
        {
          ...ids,
          receipt_id: 'one',
          run_id: p.run,
          action_id: d.eval.action,
          route: d.route,
          message_id: 'msg',
          flow_uuid: 'sandbox',
          node_id: 'n1',
          delivery: 'sent',
          occurred_at: iso(1),
        },
      ],
    },
  })
  const rows = [{ ...ids, revision: 1, cost_cents: 0, orders: [] }]
  const bill = {
    id: 'three',
    run: p.run,
    kind: 'finance',
    body: {
      ...batch,
      source_id: p.source,
      operator: 'test',
      reason: 'test',
      batch_id: 'bill1',
      currency: 'CNY',
      rows,
      control: financeControl(rows),
    },
  }
  add('3', bill)
  const first = (await tick(s))[0]
  assert.equal(first.inbox.error, 'CLICK_MISMATCH')
  assert.equal(first.inbox.accepted, 2)
  assert.equal(first.cycle.pending, 1)
  assert.equal(first.cycle.candidate, undefined)
  assert.deepEqual(await tick(s), [])
  const second = (
    await tick(s, { force: true, approval: { binding: b.id, terms: { op: 'rollback' } } })
  )[0]
  assert.equal(second.releaseError, 'APPROVAL_REQUIRED')
  assert.equal(second.release, undefined)
  assert.equal(second.inbox.pending, 0)
  assert.equal(second.inbox.accepted, 1)
  assert.equal(s.tx(() => importClicks(s, b, body)).unique, 1)
  assert.throws(
    () => s.tx(() => importClicks(s, b, { ...body, clicks: [{ ...click, message_id: 'other' }] })),
    /CLICK_MISMATCH/,
  )
  assert.throws(
    () => s.tx(() => importClicks(s, b, { ...body, clicks: [{ ...click, occurred_at: iso(3) }] })),
    /CLICK_CONFLICT/,
  )
  assert.equal(
    s.tx(() => applyBatch(s, b, bill)),
    'duplicate',
  )
  const other = { ...bill, body: { ...bill.body, reason: 'changed' } }
  assert.throws(() => s.tx(() => applyBatch(s, b, other)), /JOB_CONFLICT/)
  add('3', other)
  assert.equal((await tick(s, { force: true }))[0].cycle.error, 'IMMUTABLE_BATCH')
})

test(
  'V4 learns on exploration, confirms independently, forbids synthetic release and stale candidates',
  { timeout: 180000 },
  () => {
    const demo = commercialDemo((s, b, c) => {
      const v = cycleState(s, b)!.candidate!.version
      assert.equal(c.config.experiment!.confirmation!.candidateDigest, v)
      assert.notEqual(c.config.run, b.config.run)
      assert.throws(() => s.tx(() => candidateDraft(s, b, 'other')), /CANDIDATE_CHANGED/)
      const stale = structuredClone(c.config)
      stale.run = 'nextold'
      stale.population = 'parallel_nextold'
      const blocked = s.tx(() => runCycle(s, b.id, 1, 'retry'))
      assert.equal(blocked.candidate, undefined)
      assert.throws(() => launch(s, stale), /CANDIDATE_CHANGED/)
      assert.throws(() => s.tx(() => candidateDraft(s, b, v)), /CANDIDATE_CHANGED/)
    })
    assert.equal(demo.passed, true)
    assert.deepEqual(demo.scores, ['cart', 'member'])
    assert.ok(demo.offline && demo.manual && demo.joint)
    assert.equal(demo.manual + demo.joint, demo.probes)
    assert.equal(demo.confirmation, 'positive')
    assert.equal(demo.center.simulation, true)
    assert.equal(demo.center.approved, false)
    assert.equal(demo.center.counts.assigned, 1400)
    assert.equal(demo.center.counts.clicked, 30)
    assert.equal(demo.center.pairs.length, 2)
    assert.ok(demo.center.pairs.every((x) => x.net! > 0 && x.conversions! > 0))
  },
)

test('V4 overlapping eligibility discounts external evidence and rejects drift without fabricating local outcomes', () => {
  const p = demoProgram(),
    ids = p.actions.map((a) => a.id)
  const ctx = JSON.stringify(ids)
  const subset = JSON.stringify(['normal', 'no_action'])
  const cell = { mean: 10, se: 1, ess: 100, center: 10 }
  const source: Knowledge = {
    binding: 'historical',
    version: 'v',
    ledger: 1,
    end: 0,
    layers: 1,
    signature: 'locked',
    stats: { [subset]: { normal: cell, no_action: cell } },
  }
  const before = posterior(p, [source], [], 0)
  assert.equal(before[ctx].normal.prior, before[subset].normal.prior / 4)
  assert.equal(before[ctx].normal.local, 0)
  assert.equal(before[ctx].cart.prior, 0)
  const joint = fitJoint(p, ids, [], before[ctx])
  assert.equal(joint.head.ess, 0)
  const probs = Object.values(jointDistribution(p, ids, [], joint))
  assert.ok(probs.every((n) => Number.isFinite(n) && n >= 0.4 / ids.length))
  assert.ok(Math.abs(probs.reduce((a, b) => a + b) - 1) < 1e-10)
  const local = Array.from({ length: 12 }, (_, batch) => ({
    batch,
    candidates: ids,
    action: 'normal',
    baseline: 'normal',
    features: { member_progress: 90 },
    converted: true,
    probeRate: 0.25,
    netCents: 10,
  }))
  const shifted = posterior(p, [source], local, 0)
  assert.ok(shifted[ctx].normal.prior > 0 && shifted[ctx].normal.prior < before[ctx].normal.prior)
  const conflict = posterior(
    p,
    [source],
    local.map((r) => ({ ...r, netCents: -100 })),
    0,
  )
  assert.equal(conflict[ctx].normal.rejected, true)
  assert.equal(conflict[ctx].normal.prior, 0)
})
