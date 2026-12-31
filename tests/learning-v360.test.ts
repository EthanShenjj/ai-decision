import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store, digest } from '../lib/store'
import { learningDemo } from '../lib/learning-demo'
import { financeControl, importFinance } from '../lib/experiment-finance'
import { assignmentIssues } from '../lib/confirmation'
import { buildExperimentReport } from '../lib/experiment-report'
import { settle } from '../lib/feedback'
import { example, schema, type Binding } from '../lib/domain'
import { prepare, finish, publish, save } from '../lib/service'
import { learningCoffeebarExperiment } from '../lib/coffeebar-v310'
import { learningSchedule } from '../lib/value-routing'
import { learningRows } from '../app/adaptive-learning'

function fixture(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 8, 5))
  const id = s.tx(() => learningDemo(s))
  const b = s.get('binding', id)!
  const rows = s.all('decision', id)
  const report = () => s.tx(() => buildExperimentReport(s, b))
  function revise(revision: number, batch_id: string, invalid = false) {
    const d = rows.find((d) => d.eval.adaptiveLearning?.probe)!
    const edits = [
      { decision_id: d.id, player_key: d.player, revision, cost_cents: 23 + revision, orders: [] },
    ]
    const control = financeControl(edits)
    if (invalid) control.cost_cents++
    return s.tx(() =>
      importFinance(s, b, {
        source_id: b.config.source,
        run_id: b.config.run,
        operator: 'audit',
        reason: '修订',
        batch_id,
        currency: 'CNY',
        rows: edits,
        control,
        complete_through: new Date(s.now()).toISOString(),
      }),
    )
  }
  return { s, b, id, rows, report, revise }
}

test('V3.6 one learning contract, explicit free pricing and frozen mode compatibility', () => {
  const p = learningCoffeebarExperiment(),
    e = p.experiment!
  assert.equal(learningSchedule(p).reason, 'no_price')
  e.economics = { sendCostCents: 0, aiCostCents: 0 }
  assert.equal(learningSchedule(p).stage, 'sampling')
  assert.equal(learningSchedule(p, undefined, false).reason, 'no_profile')
  e.coldStart!.adaptive = false
  assert(!schema.safeParse(p).success)
  e.coldStart!.adaptive = true
  e.confirmation!.baselineReference = 'audit'
  e.confirmation!.mode = 'conversion'
  assert(!schema.safeParse(p).success)
  e.adaptiveLearning!.objective = 'conversion'
  delete e.economics
  assert(schema.safeParse(p).success)
  assert.equal(learningSchedule(p).reason, 'unsupported')
  e.confirmation!.mode = 'pilot'
  assert.equal(learningSchedule(p).stage, 'sampling')
  const live = new Store('test', ':memory:')
  try {
    assert.throws(() => learningDemo(live), /SIMULATION_ONLY/)
  } finally {
    live.db.close()
  }
})

test('V3.6 three batches, time-split shadow, all assigned probes and immutable selection probabilities', (t) => {
  const { s, id, b, rows, report } = fixture(t)
  assert.equal(
    s.tx(() => learningDemo(s)),
    id,
  )
  const r = report().adaptiveLearning!
  assert.equal(r.history.length, 3)
  assert.equal(r.training, 690)
  assert.equal(r.pending, 0)
  assert.equal(r.adopted, 0)
  assert(r.layers[0].passed && r.layers[0].ess < r.training)
  assert.equal(r.layers[0].validation?.n, 120)
  assert.equal(r.layers[0].probeRate, 0.05)
  const probes = rows.filter((d) => d.eval.adaptiveLearning?.probe)
  assert(probes.some((d) => d.delivery === 'failed'))
  assert.equal(probes.length, r.training)
  assert.equal(r.shadow.scored, 809)
  assert.equal(r.shadow.diverged, 809)
  assert(learningRows(r).some((x) => x.includes(809)))
  assert.deepEqual(assignmentIssues(s, b, rows), [])
  for (const d of rows) {
    const a = d.eval.adaptiveLearning
    if (!a) {
      assert.notEqual(d.eval.arm, 'ai')
      continue
    }
    const total = Object.values(a.probabilities).reduce((sum, v) => sum + v, 0)
    assert(Math.abs(total - 1) < 1e-9)
    assert.equal(a.probability, a.probabilities[d.eval.action])
    assert.equal(a.inclusion, a.probeRate / Object.keys(a.probabilities).length)
    if (!a.probe) assert.equal(d.eval.action, a.baseline)
    if (a.stage === 'shadow') assert.equal(a.probeRate, 0.15)
  }
  s.tx(() => settle(s))
  assert.equal(s.model(id).id, 'M003')
  const damaged = rows.find((d) => d.eval.adaptiveLearning?.stage === 'shadow')!
  damaged.eval.adaptiveLearning!.inclusion = 1
  assert.match(assignmentIssues(s, b, rows).join(), /无法复算/)
  s.put('decision', damaged.player, damaged, id)
  assert.equal(report().confirmation?.status, 'blocked')
})

test('V3.6 corrected labels replace an equal-size candidate, retry is idempotent, disputed balances revoke evidence', (t) => {
  const { s, id, revise, report } = fixture(t)
  const initial = s.model(id)
  assert.equal(revise(2, 'correction').status, 'accepted')
  const corrected = s.model(id)
  assert.equal(corrected.n, initial.n)
  assert.notDeepEqual(corrected.manifest, initial.manifest)
  assert.equal(corrected.parent, initial.id)
  assert.deepEqual(s.get('model', initial.id, id), initial)
  assert.equal(revise(2, 'correction').status, 'duplicate')
  assert.equal(s.model(id).id, corrected.id)
  assert.equal(revise(3, 'dispute', true).status, 'blocked')
  assert.equal(s.model(id).n, 0)
  assert.match(report().adaptiveLearning!.reasons.join(), /账/)
  assert.equal(revise(3, 'restored').status, 'accepted')
  assert.equal(s.model(id).n, initial.n)
})

test('V3.6 only a completed non-demo donor can serve new users. Later corrections stop enrollment', (t) => {
  const { s, b, id, rows, revise } = fixture(t)
  const p = structuredClone(b.config)
  p.run = 'demo360confirm'
  p.population = 'demo360confirm'
  p.validHours = 168
  const e = p.experiment!
  e.coldStart!.explorePercent = 5
  Object.assign(e.confirmation!, {
    mode: 'commercial',
    baselineReference: 'audit',
    candidateBinding: id,
    commercial: {
      sdCents: 100,
      manualMarginCents: 0,
      holdoutMarginCents: 0,
      manualGapCents: 50,
      holdoutGapCents: 50,
    },
  })
  const start = () => s.tx(() => publish(s, p.id, save(s, p, 1).revision, example(p)))
  assert.throws(start, /CONFIRMATION_CANDIDATE/)
  // Exercise a real donor contract using an in-memory, fully reconciled fixture only.
  s.put('binding', id, { ...b, demoExperiment: undefined })
  const next = start()
  function enroll(binding: Binding, player: string) {
    const job = prepare(
      s,
      binding.id,
      {
        params: { run_id: p.run },
        custom_params: {
          ...example(p),
          player_key: player,
          member_progress: 85,
          login_count_30d: 1,
          cart_allowed: true,
          member_allowed: true,
          menu_allowed: true,
        },
      },
      1,
      'test',
    )
    if (!job.item.error) finish(s, job, 'accepted')
    return job
  }
  assert.equal(enroll(next, rows[0].player).item.error, 'EXPERIMENT_OVERLAP')
  const jobs = Array.from({ length: 30 }, (_, i) => enroll(next, 'new_' + i))
  assert(jobs.every((j) => !j.item.error))
  const ai = jobs.map((j) => j.d!).filter((d) => d.eval.arm === 'ai' && !d.eval.adaptiveLearning?.probe)
  assert(ai.length > 0)
  for (const d of ai) {
    const a = d.eval.adaptiveLearning!
    assert.equal(a.stage, 'confirmed')
    assert.equal(a.probeRate, 0.05)
    assert.equal(a.candidate?.recommended, d.eval.action)
  }
  const version = next.confirmationPlan!.candidateVersion
  s.tx(() => settle(s))
  assert.equal(digest(s.model(next.id)), version)
  assert.equal(revise(2, 'correction').status, 'accepted')
  assert.equal(digest(s.model(next.id)), version)
  assert.equal(enroll(next, 'late').item.error, 'CONFIRMATION_CANDIDATE')
  assert.match(assignmentIssues(s, next, s.all('decision', next.id)).join(), /修订/)
})
