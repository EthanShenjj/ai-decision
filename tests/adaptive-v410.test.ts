import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, digest } from '../lib/store'
import { example, type Binding, type Policy } from '../lib/domain'
import { commercialDemo, demoProgram } from '../lib/commercial-demo'
import { adaptiveCommercialExperiment } from '../lib/coffeebar-v310'
import { launch } from '../lib/release-demo'
import { manualAction, manualLock, importManual } from '../lib/baseline41'
import { prepare, finish } from '../lib/service'
import { assignmentIssues, modelContract } from '../lib/confirmation'
import { buildExperimentReport } from '../lib/experiment-report'
import { tick } from '../lib/commercial-worker'
import { flowDraft } from '../lib/operations41'
import { verifiedFlow41 } from '../lib/hermes-reconciliation'
import { syncFlow } from '../lib/commercial-flow'
import { hierarchy, adaptiveDraw, ladderPlan, chooseBlend } from '../lib/adaptive41'
import { fitValueModel, type ValueSample } from '../lib/value-model'
import { learningSchedule } from '../lib/value-routing'

function setup(t: TestContext, edit?: (p: Policy) => void) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const p = demoProgram()
  p.experiment!.optimization!.intelligence!.program!.adaptive = true
  edit?.(p)
  const b = launch(s, p)
  const submit = (player_key: string, cart = true) =>
    s.tx(() => {
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: {
            ...example(p),
            player_key,
            menu_allowed: true,
            cart_allowed: cart,
            member_allowed: true,
          },
        },
        1,
        'test',
      )
      if (job.d) finish(s, job, 'accepted')
      return job
    })
  const load = (body: unknown) => s.tx(() => importManual(s, b, body))
  return { p, s, b, submit, load }
}
const rows = (n: number, tag = 'user') =>
  Array.from({ length: n }, (_, i) => ({
    player_key: tag + i,
    action_id: ['cart', 'member', 'normal', 'no_action'][i % 4],
  }))
const file = (b: Binding, n: number) => ({
  origin: 'csv',
  reference: 'CRM1',
  source_id: b.config.source,
  run_id: b.config.run,
  part: 1,
  final: true,
  total: n,
  rows: rows(n),
})
test('V4.1 manual pages are scope-bound, exact, idempotent and frozen before any assignment', (t) => {
  const { s, b, load, submit } = setup(t)
  const batch = file(b, 4)
  assert.equal(submit('user0').item.error, 'MANUAL_REQUIRED')
  assert.throws(() => load({ ...batch, run_id: 'elsewhere' }), /MANUAL_SCOPE/)
  assert.throws(() => load({ ...batch, total: 5 }), /MANUAL_TOTAL/)
  assert.throws(() => load({ ...batch, rows: [...rows(3), rows(1)[0]] }), /MANUAL_DUPLICATE/)
  assert.throws(
    () => load({ ...batch, rows: [...rows(3), { player_key: 'user3', action_id: 'push' }] }),
    /MANUAL_ACTION/,
  )
  const first = { ...batch, rows: rows(2), final: false }
  assert.equal(load(first).locked, false)
  assert.equal(submit('user0').item.error, 'MANUAL_REQUIRED')
  const second = { ...batch, part: 2, rows: batch.rows.slice(2) }
  assert.throws(() => load({ ...second, part: 3 }), /MANUAL_SEQUENCE/)
  assert.throws(() => load({ ...second, rows: rows(2) }), /MANUAL_DUPLICATE/)
  const v = load(second)
  assert.equal(v.locked, true)
  assert.equal(load(first).version, v.version)
  assert.throws(() => load({ ...second, reference: 'other' }), /MANUAL_CONFLICT/)
  assert.throws(() => load({ ...second, part: 3 }), /MANUAL_FROZEN/)
  assert.equal(submit('missing').item.error, 'MANUAL_REQUIRED')
  assert.equal(submit('user0', false).item.error, 'MANUAL_INELIGIBLE')
  assert.equal(s.all('decision', b.id).length, 0)
  assert.equal(manualAction(s, b, 'user0')?.action, 'cart')
  assert.equal(submit('user0').d!.eval.assignment!.manualVersion, v.version)
})
test('V4.1 all three arms use pre-assignment BAU, including silence, without arm leakage', (t) => {
  const { s, b, load, submit } = setup(t, (p) => {
    p.experiment!.optimization!.users = 80
  })
  const batch = file(b, 80)
  load(batch)
  const ds = batch.rows.map((v) => {
    const d = submit(v.player_key).d!
    assert.equal(d.eval.assignment?.baseline, v.action_id)
    assert.ok(JSON.parse(d.eval.assignment!.stratum).length <= 3)
    if (d.eval.arm === 'holdout') assert.equal(d.eval.action, 'no_action')
    else assert.equal(d.eval.action, v.action_id)
    return d
  })
  assert.equal(new Set(ds.map((d) => d.eval.arm)).size, 3)
  assert.ok(ds.some((d) => d.eval.arm === 'manual' && d.eval.action === 'no_action'))
  assert.deepEqual(assignmentIssues(s, b, ds), [])
  const center = buildExperimentReport(s, b).center!
  assert.equal(center.operations?.matched, 80)
  assert.equal(center.operations?.avoided, null)
  assert.ok(center.pairs.every((x) => x.net == null && x.conversions == null))
  assert.ok(!JSON.stringify(center).includes('user0'))
  ds[0].eval.assignment!.manualVersion = 'wrong'
  assert.ok(assignmentIssues(s, b, ds).some((x) => x.includes('逐人策略')))
})
test('V4.1 worker wakes for frozen roster and late batches, persists failures and resumes after restart', async (t) => {
  const { s, b } = setup(t)
  s.root = mkdtempSync(join(tmpdir(), 'v41-jobs-'))
  t.after(() => rmSync(s.root, { recursive: true, force: true }))
  const dir = join(s.root, 'inbox', b.id)
  mkdirSync(dir, { recursive: true })
  const first = await tick(s)
  assert.equal(first[0].cycle.tier, 0)
  assert.equal((await tick(s)).length, 0)
  s.tx(() => importManual(s, b, file(b, 3)))
  assert.equal((await tick(s)).length, 1)
  assert.equal((await tick(s)).length, 0)
  writeFileSync(
    join(dir, 'job.json'),
    JSON.stringify({ id: 'repeat', kind: 'manual', run: b.config.run, body: file(b, 3) }),
  )
  s.put('clock', b.id, -99, 'inbox-stamp41')
  assert.equal((await tick(s))[0].inbox.accepted, 1)
  assert.equal(manualLock(s, b)?.count, 3)
  writeFileSync(join(dir, 'bad.json'), '{}')
  const err = (await tick(s, { force: true }))[0].cycle
  assert.equal(err.error, 'INVALID_BATCH')
  assert.equal(err.next - err.at, 60000)
  s.put('clock', 'time', err.next)
  const retry = (await tick(s))[0].cycle
  assert.equal(retry.failures, 2)
  assert.equal(retry.next - retry.at, 120000)
  rmSync(join(dir, 'bad.json'))
  s.put('clock', 'time', retry.next)
  const healed = (await tick(s))[0]
  assert.equal(healed.inbox.accepted, 0)
  assert.equal(healed.cycle.failures, 0)
  assert.ok(s.all('meta', 'history41:' + b.id).length >= 4)
})
test('V4.1 worker requests late evidence only, including finance for silent users', async (t) => {
  const { s, b, load, submit } = setup(t)
  s.root = mkdtempSync(join(tmpdir(), 'v41-recovery-'))
  t.after(() => rmSync(s.root, { recursive: true, force: true }))
  load(file(b, 24))
  const ds = rows(24).map((x) => submit(x.player_key).d!)
  const read = () => JSON.parse(readFileSync(join(s.root, 'outbox', b.id, 'recovery.json'), 'utf8'))
  await tick(s)
  assert.equal(read().finance.length, 0)
  s.put('clock', 'time', s.now() + 72 * 3600000)
  const [result] = await tick(s, { force: true })
  const pending = read()
  assert.equal(pending.finance.length, 24)
  assert.ok(pending.hermes.length > 0 && pending.hermes.length < 24)
  assert.deepEqual(
    new Set(pending.hermes),
    new Set(ds.filter((d) => d.eval.action !== 'no_action').map((d) => d.id)),
  )
  assert.equal(result.cycle.recovery, pending.hermes.length + 24)
  assert.ok(!JSON.stringify(pending).includes('user0'))
  assert.equal(s.all('decision', b.id).length, 24)
  assert.equal(result.release, undefined)
})
test('V4.1 flow draft has one split owner and fail-closed exits, detects changes to bound routes', async (t) => {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const p = adaptiveCommercialExperiment(),
    b = launch(s, p)
  const draft = flowDraft(b)
  assert.equal(draft.publish, false)
  assert.equal(draft.nodes.filter((x) => x.type === 'webhook_push').length, 1)
  assert.ok(draft.edges.some((e) => 'on' in e && e.on === 'failure' && e.target === 'end'))
  assert.ok(
    draft.edges.some((e) => 'equals' in e && e.equals === p.run + '|no_action' && e.target === 'end'),
  )
  const meta = { project_id: 1772, flow_uuid: '11_22', flow_name: p.run }
  const nodes = [
    { node_id: '1', type: 'webhook_push' },
    ...['normal', 'member', 'cart'].map((name, i) => ({
      node_id: String(i + 2),
      name,
      type: 'email_push',
    })),
  ]
  const call = async (args: string[]) =>
    args[2] === 'list' ? { items: [meta], total: 1 } : { flow: { ...meta, node_list: nodes } }
  const map = { flowUuid: '11_22', nodes: { 2: 'normal', 3: 'member', 4: 'cart' } }
  s.put('meta', 'flow', JSON.stringify(map), 'hermes:' + b.id)
  const synced = await syncFlow(s, b, call)
  assert.ok('pinned' in synced && synced.pinned === map.flowUuid)
  assert.equal(verifiedFlow41(s, b), true)
  assert.equal(verifiedFlow41(s, b, 'other'), false)
  nodes[2].node_id = '5'
  await assert.rejects(syncFlow(s, b, call), /DISCOVERY_CHANGED/)
  assert.equal(verifiedFlow41(s, b), false)
  assert.equal(JSON.parse(s.get('meta', 'flow', 'hermes:' + b.id)!).nodes['3'], 'member')
})
const ids = ['normal', 'member', 'cart', 'no_action']
const points = (n: number): ValueSample[] =>
  ids.flatMap((action, index) =>
    Array.from({ length: n }, (_, i) => ({
      batch: 0,
      candidates: ids,
      baseline: 'normal',
      action,
      features: { member_progress: i % 2 ? 20 : 80 },
      probeRate: 0.5,
      inclusion: 0.125,
      converted: true,
      netCents: index * 100 + (i % 2 ? 0 : 50),
      grossCents: 200,
      revenueCents: 210,
    })),
  )
test('V4.1 L0 to global to segment, downgrade on withdrawal, no fabricated coverage or eligibility', () => {
  const p = demoProgram()
  p.experiment!.optimization!.intelligence!.program!.adaptive = true
  assert.notEqual(modelContract(p), modelContract(demoProgram()))
  for (const [n, level] of [
    [2, 0],
    [6, 1],
    [24, 2],
    [3, 0],
  ]) {
    const m = hierarchy(p, ids, points(n))
    assert.equal(m.level, level)
    const x = adaptiveDraw(
      ids,
      { member_progress: 60 },
      Object.fromEntries(ids.map((id) => [id, 0.25])),
      'member',
      m,
      { cart: 0.85, member: 0.01 },
    )
    assert.ok(Math.abs(Object.values(x).reduce((a, b) => a + b, 0) - 1) < 1e-10)
    assert.ok(Object.values(x).every((v) => v >= 0.4 / ids.length))
    const layer = Object.values(fitValueModel(p, points(n)).strata)[0]
    assert.equal(layer.passed, false)
    assert.equal(learningSchedule(p, layer).releaseRate, 0)
  }
  const data = points(24)
  const m = hierarchy(p, ids, data)
  const test = data.map((r) => ({ ...r, weight: 1, y: 1 }))
  assert.equal(chooseBlend(m, test, () => [1, 1, 1, 1]).tier, 1)
  assert.equal(chooseBlend(m, test, () => [0, 1, 0, 0]).tier, 2)
  assert.equal(chooseBlend(m, test, () => [0, 0, 1, 0]).tier, 3)
  const plan = ladderPlan(adaptiveCommercialExperiment(), 3171, 800 / 3171)
  assert.ok(plan.steps.every((t) => !t.possible && t.days == null))
})
test(
  'V4.1 independent trial applies calibrated models, validates BAU and prevents synthetic authorization',
  { timeout: 180000 },
  () => {
    const r = commercialDemo((s, pilot, confirm) => {
      const ai = s.all('decision', confirm.id).filter((d) => d.eval.arm === 'ai')
      assert.ok(ai.some((d) => d.eval.adaptiveLearning?.candidate?.tier === 3))
      assert.ok(ai.every((d) => Number.isFinite(d.eval.adaptiveLearning?.candidate?.uncertainty)))
      const sample = ai[0]
      assert.notEqual(sample.eval.assignment!.manualVersion, manualLock(s, pilot)!.version)
      const original = digest(s.model(pilot.id))
      assert.equal(confirm.config.experiment!.confirmation!.candidateDigest, original)
    }, true)
    assert.ok(r.passed && r.blend?.tier === 3)
    assert.deepEqual(r.scores, ['cart', 'member'])
    const op = r.center.operations!
    assert.equal(op.matched, 1400)
    assert.equal(
      op.transitions.reduce((n, x) => n + x.n, 0),
      op.arms[0].n,
    )
    assert.ok(op.transitions.some((x) => x.from === 'no_action' && x.to !== 'no_action'))
    assert.ok(op.qualified && op.avoided != null && !r.center.approved)
    assert.ok(
      op.layers[0].weights.every((x) => Math.abs(x.weights.reduce((a, b) => a + b, 0) - 1) < 1e-10),
    )
  },
)
