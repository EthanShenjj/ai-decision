import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { confirmationCoffeebarExperiment } from '../lib/coffeebar-v310'
import { planConfirmation } from '../lib/confirmation-plan'
import { loadSnapshot } from '../lib/confirmation-report'
import { confirmationDemo } from '../lib/confirmation-demo'
import { hour, example, schema, type Binding } from '../lib/domain'
import { buildExperimentReport } from '../lib/experiment-report'
import { financeControl, importFinance } from '../lib/experiment-finance'
import { ingest, settle } from '../lib/feedback'
import { importHermes } from '../lib/hermes-reconciliation'
import { finish, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { confirmationRows } from '../app/confirmation'

const start = Date.UTC(2026, 7, 1)
const iso = (at: number) => new Date(at).toISOString()
function fresh(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', start)
  return s
}
function fixture(t: TestContext) {
  const s = fresh(t)
  const id = s.tx(() => confirmationDemo(s))
  const b = s.get('binding', id)!
  return { s, b, report: () => s.tx(() => buildExperimentReport(s, b)) }
}
function activate(s: Store, b: Binding, player: string) {
  const job = prepare(
    s,
    b.id,
    {
      params: { run_id: b.config.run },
      custom_params: {
        ...example(b.config),
        player_key: player,
        login_count_30d: 1,
        menu_allowed: true,
        member_allowed: true,
        cart_allowed: true,
      },
    },
    1,
    'test',
  )
  if (!job.item.error) finish(s, job, 'accepted')
  return job
}

test('V3.5 validates independent conversion/finance targets, study duration and explicit zero costs', () => {
  const p = confirmationCoffeebarExperiment(),
    e = p.experiment!,
    c = e.confirmation!
  const plan = planConfirmation(e)!
  assert.equal(plan.manual.total, 254503)
  assert.equal(plan.holdout.total, 718750)
  assert.deepEqual(plan.minimum, { ai: 323434, manual: 114526, holdout: 71875 })
  c.mode = 'commercial'
  assert(!schema.safeParse(p).success)
  c.commercial = {
    sdCents: 100,
    manualMarginCents: 2,
    holdoutMarginCents: 0,
    manualGapCents: 10,
    holdoutGapCents: 10,
  }
  c.baselineReference = 'verified-1'
  e.economics = { sendCostCents: 0 }
  assert(!schema.safeParse(p).success)
  e.economics.aiCostCents = 0
  assert(schema.safeParse(p).success)
  assert(planConfirmation(e)!.total < 20000)
  p.validHours = 167
  assert(!schema.safeParse(p).success)
})

test('V3.5 original groups include failed sends and organic orders, three economic contrasts equal their CSV rows', (t) => {
  const { s, b, report } = fixture(t)
  const r = report(),
    q = r.confirmation!
  assert.equal(r.impact.revenueSource, 'finance')
  assert.equal(r.primary, 'stratifiedNetCents')
  assert.equal(r.comparisonMetric, 'conversion')
  assert.equal(r.final, true)
  assert.equal(q.finance.status, 'ready')
  assert.equal(q.finance.summary.settled, 1000)
  assert.equal(q.statistics!.replicates, 10000)
  assert.equal(q.pairs.length, 3)
  assert(q.arms[2].revenueCents! > 0 && q.arms[2].refundCents! > 0)
  assert.equal(q.arms[2].assigned, r.arms[2].noAction)
  assert(r.arms.some((v) => v.failed))
  const decisions = s.all('decision', b.id)
  for (const a of q.arms) {
    const arm = decisions.filter((d) => d.eval.arm === a.arm)
    assert.equal(a.assigned, arm.length)
    assert.equal(a.netCents, a.grossCents! - a.refundCents! - a.costCents!)
    assert.equal(
      a.costCents!,
      arm.filter((d) => d.delivery === 'sent').length * 5 +
        (a.arm === 'ai' ? a.assigned * 3 : 0) +
        arm.filter(
          (d) =>
            s.get('meta', d.id, 'experiment-finance:' + b.id) &&
            JSON.parse(s.get('meta', d.id, 'experiment-finance:' + b.id)!).orders > 0,
        ).length *
          10,
    )
  }
  const rows = confirmationRows(b.config.experiment!, [['全部入组', r]])
  for (const [i, j, k] of [
    [0, 1, 0],
    [0, 2, 1],
    [1, 2, 2],
  ]) {
    const a = q.arms[i],
      d = q.arms[j],
      pair = q.pairs[k]
    assert(Math.abs(pair.netCents! - (a.netCents! - (d.netCents! * a.assigned) / d.assigned)) < 1e-6)
    assert.equal(rows.filter((row) => row[1] === 10000)[k][5], (pair.netCents! * 10000) / pair.n)
  }
  assert(q.snapshot)
  assert.equal(report().confirmation!.snapshot, q.snapshot)
  assert.equal(
    s.tx(() => confirmationDemo(s)),
    b.id,
  )
  assert.equal(s.now(), start)
})

test('V3.5 correction creates a new immutable report and invalid ledger cannot certify a previous result', (t) => {
  const { s, b, report } = fixture(t)
  const before = report().confirmation!,
    d = s.all('decision', b.id).find((d) => d.eval.arm === 'ai')!
  const rows = [{ decision_id: d.id, player_key: d.player, revision: 2, cost_cents: 10000, orders: [] }]
  const update = {
    currency: 'CNY',
    run_id: b.config.run,
    source_id: b.config.source,
    batch_id: 'revision-test',
    operator: 'finance',
    reason: 'audit',
    complete_through: iso(s.now()),
    rows,
    control: financeControl(rows),
  }
  assert.equal(
    s.tx(() =>
      importFinance(s, b, {
        ...update,
        batch_id: 'invalid',
        control: { ...update.control, cost_cents: 1 },
      }),
    ).status,
    'blocked',
  )
  const blocked = report()
  assert(!blocked.final && blocked.outcomesComplete)
  assert.equal(blocked.confirmation!.status, 'blocked')
  assert.equal(blocked.impact.netCents, null)
  assert.equal(s.tx(() => importFinance(s, b, update)).status, 'accepted')
  assert.equal(s.tx(() => importFinance(s, b, update)).status, 'duplicate')
  const after = report().confirmation!
  assert(after.snapshot && after.snapshot !== before.snapshot)
  assert.equal(after.previous, before.snapshot)
  assert(after.arms[0].netCents! < before.arms[0].netCents!)
  assert.equal(
    loadSnapshot(s, b, before.snapshot!).confirmation!.arms[0].netCents,
    before.arms[0].netCents,
  )
  assert.throws(() => loadSnapshot(s, b, 'unknown'), /SNAPSHOT_NOT_FOUND/)
})

test('V3.5 missing complete ledger cannot look like zero revenue or a finalized commercial verdict', (t) => {
  const { s, b, report } = fixture(t)
  const missing = s.all('decision', b.id).find((d) => d.eval.arm === 'holdout')!
  s.db.prepare('DELETE FROM meta WHERE scope=? AND id=?').run('experiment-finance:' + b.id, missing.id)
  const r = report()
  assert(r.outcomesComplete && !r.final)
  assert.equal(r.confirmation!.status, 'waiting')
  assert.equal(r.confirmation!.arms[2].netCents, null)
  assert.equal(r.confirmation!.pairs[1].netCents, null)
  assert.equal(r.confirmation!.statistics, undefined)
  assert.equal(r.confirmation!.snapshot, undefined)
})

test('V3.5 protects assignment history, detects manual deviation, and rejects re-enrollment during the window', (t) => {
  const s = fresh(t),
    p = confirmationCoffeebarExperiment()
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  const jobs = Array.from({ length: 24 }, (_, i) => activate(s, b, 'person' + i))
  const d = jobs.find((j) => j.d?.eval.arm === 'manual')!.d!
  assert.equal(activate(s, b, d.player).d!.id, d.id)
  assert.equal(d.eval.action, 'normal')
  d.eval.action = 'cart'
  s.put('decision', d.player, d, b.id)
  assert(buildExperimentReport(s, b).confirmation!.reasons.some((reason) => reason.includes('人工路径')))
  const next = confirmationCoffeebarExperiment('next')
  const b2 = publish(s, next.id, save(s, next, 1).revision, example(next))
  assert.equal(activate(s, b2, d.player).item.error, 'EXPERIMENT_OVERLAP')
  const old = buildExperimentReport(s, s.get('binding', b.id)!)
  assert.equal(old.confirmation!.status, 'blocked')
})

test('V3.5 freezes a completed pilot model, excludes discovery members and blocks mature results on new receipt gaps', (t) => {
  const s = fresh(t),
    p = confirmationCoffeebarExperiment()
  p.validHours = 24
  p.experiment!.coldStart!.explorePercent = 50
  const b = publish(s, p.id, save(s, p, 0).revision, example(p))
  function batch(binding: Binding, n: number) {
    const prefix = binding.config.run
    const t = s.now()
    const ds = Array.from({ length: n }, (_, i) => activate(s, binding, prefix + '_' + i).d!)
    s.put('clock', 'time', t + 73 * hour)
    const events = ds
      .filter((_, i) => i % 3 === 0)
      .map((d) => ({
        event_id: 'ev_' + d.player,
        event_name: 'login',
        player_key: d.player,
        occurred_at: iso(t + hour),
      }))
    const coverage = ingest(s, {
      source_id: p.source,
      population_id: binding.config.population,
      event_name: 'login',
      batch_id: 'batch_' + prefix,
      coverage_start: iso(t),
      coverage_end: iso(t + 72 * hour),
      is_complete: true,
      events,
    })
    assert(!coverage.errors.length)
    const receipts = ds
      .filter((d) => d.requiresExecution)
      .map((d) => ({
        decision_id: d.id,
        player_key: d.player,
        receipt_id: d.id,
        message_id: 'M' + d.id,
        flow_uuid: 'flow_' + prefix,
        node_id: 'node_' + d.eval.action,
        action_id: d.eval.action,
        route: d.route,
        run_id: prefix,
        delivery: 'sent',
        occurred_at: iso(t + 1000),
      }))
    assert.equal(importHermes(s, binding, { receipts, complete_through: iso(s.now()) }).anomalies, 0)
    return ds
  }
  const members = batch(b, 1000)
  assert(s.model(b.id).n > 0)
  const next = confirmationCoffeebarExperiment('next')
  next.experiment!.confirmation = {
    ...next.experiment!.confirmation!,
    mode: 'conversion',
    candidateBinding: b.id,
    baselineReference: 'matched',
  }
  assert.throws(
    () =>
      s.tx(() => {
        s.db.prepare('DELETE FROM receipt WHERE scope=?').run(p.source)
        publish(s, next.id, save(s, next, 1).revision, example(next))
      }),
    /CONFIRMATION_CANDIDATE/,
  )
  const unsupported = structuredClone(next)
  unsupported.experiment!.uplift!.minPerAction = 500
  assert.throws(
    () => s.tx(() => publish(s, unsupported.id, save(s, unsupported, 1).revision, example(unsupported))),
    /CONFIRMATION_CANDIDATE/,
  )
  const b2 = publish(s, next.id, save(s, next, 1).revision, example(next))
  assert.equal(activate(s, b2, members[0].player).item.error, 'EXPERIMENT_OVERLAP')
  const prior = s.model(b2.id)
  assert.deepEqual(prior, s.model(b.id))
  batch(b2, 150)
  assert.deepEqual(s.model(b2.id), prior)
  for (let i = 0; i < 100; i++) if (activate(s, b2, 'late' + i).d!.requiresExecution) break
  s.put('clock', 'time', s.now() + hour)
  settle(s)
  const r = buildExperimentReport(s, b2)
  assert.equal(r.confirmation!.status, 'blocked')
  assert.equal(r.mature!.confirmation!.status, 'blocked')
  assert.equal(r.mature!.impact.conversions, null)
  assert.deepEqual(s.model(b2.id), prior)
})
