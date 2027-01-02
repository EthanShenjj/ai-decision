import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store, digest } from '../lib/store'
import { example, hour, day, schema, type Binding, type Decision } from '../lib/domain'
import { autonomousCoffeebarExperiment, optimizedCoffeebarExperiment } from '../lib/coffeebar-v310'
import { capacityPlan } from '../lib/exploration'
import { knowledgeValid, posterior, initializeKnowledge, type Knowledge } from '../lib/knowledge'
import { guardRisk, importSafety, riskState, refreshExposure } from '../lib/live-risk'
import { drift, shadowModel, nextPolicy, parallelReport } from '../lib/parallel-learning'
import { refreshValueModel } from '../lib/value-learning'
import { buildExperimentReport } from '../lib/experiment-report'
import { checkExperimentConflict, lockPlan } from '../lib/confirmation'
import { prepare, finish, pause, webhook } from '../lib/service'
import { launch, simulateDay } from '../lib/release-demo'
import { runAutonomyDemo } from '../lib/autonomy-demo'
import { learningAuditCheck } from '../lib/value-routing'
import type { ValueSample } from '../lib/value-model'

function fixture(t: TestContext, n = 100) {
  const p = autonomousCoffeebarExperiment('pilot_test')
  p.source = p.property = p.id = 'sandbox380'
  p.population = p.run
  p.hours = 12
  p.validHours = 168
  const e = p.experiment!
  e.economics = { sendCostCents: 5, aiCostCents: 3 }
  e.confirmation!.refundHours = 6
  Object.assign(e.optimization!.autonomy!, {
    batchCap: 2,
    openUsers: n,
    openCents: 10000,
    unitCents: 100,
    optouts: 2,
  })
  const s = new Store('simulation', ':memory:')
  s.bindingId = () => 'B38GuardFixture'
  t.after(() => s.db.close())
  s.put('clock', 'time', Date.UTC(2026, 0, 1))
  const b = launch(s, p)
  const input = (player_key: string) => ({
    params: { run_id: p.run },
    custom_params: {
      ...example(p),
      player_key,
      member_progress: 85,
      login_count_30d: 1,
      cart_allowed: true,
      menu_allowed: true,
      member_allowed: true,
    },
  })
  const request = (id: string, preview = false) =>
    s.tx(() => prepare(s, b.id, input(id), 1, 'call', preview))
  const current = () => s.get('binding', b.id)!
  return { p, s, b, input, request, current }
}

test('1772 step capacity is independent of learning supply and has no retroactive effect', () => {
  const p = autonomousCoffeebarExperiment()
  assert(!optimizedCoffeebarExperiment().experiment!.optimization!.autonomy)
  assert.equal(p.run, 'CB0682_V38_R01')
  const plan = capacityPlan(p, 3171, 8)
  assert.equal(plan.expectedSmallest, 15.855)
  assert.equal(plan.needed, 6000)
  assert.equal(plan.cycles, 3)
  assert.equal(plan.enrolled, 300)
  assert.equal(plan.minHours, 720)
  assert.equal(plan.matureHours, 240)
  assert.equal(plan.localShortfall, 40874)
  assert(!plan.feasible)
  assert(!p.experiment!.economics)
  const limits = p.experiment!.optimization!.autonomy!
  limits.openCents = limits.unitCents - 1
  assert(!schema.safeParse(p).success)
  limits.openCents = 1000
  p.experiment!.economics = { sendCostCents: 100, aiCostCents: 1 }
  assert(!schema.safeParse(p).success)
})

const candidates = ['cart', 'no_action'],
  key = JSON.stringify(candidates)
const sample: ValueSample = {
  batch: 1,
  candidates,
  baseline: 'cart',
  action: 'cart',
  features: { score: 1 },
  probeRate: 0.2,
  inclusion: 0.1,
  converted: true,
  netCents: 110,
}
const evidence: Knowledge = {
  binding: 'demo',
  version: 'v',
  ledger: 1,
  end: 0,
  layers: 1,
  signature: 'x',
  stats: { [key]: { cart: { ess: 200, mean: 100, se: 1 }, no_action: { ess: 50, mean: 80, se: 1 } } },
}

test('discounted empirical priors shrink sparse means and withdraw after contradictory evidence', () => {
  const p = autonomousCoffeebarExperiment()
  const small = posterior(p, [evidence], [sample], 60 * day)[key]
  assert.equal(small.cart.prior, 10)
  assert.equal(small.cart.local, 1)
  assert(small.cart.mean > 100 && small.cart.mean < 110)
  const changed = posterior(p, [evidence], Array(20).fill({ ...sample, netCents: -50 }), 0)[key]
  assert(changed.cart.rejected)
  assert.equal(changed.cart.mean, -50)
  assert.equal(changed.cart.prior, 0)
  assert.equal(changed.no_action.prior, 20)
  assert.equal(posterior(p, [evidence, evidence], [], 0)[key].cart.prior, 20)
  p.experiment!.adaptiveLearning!.objective = 'conversion'
  assert.equal(posterior(p, [], [sample], 0)[key].cart.mean, 0.75)
})

test('drift detection monitors features, conversion and net value only after both slices have support', () => {
  const older = Array(40).fill(sample)
  const later = Array(40).fill({
    ...sample,
    batch: 2,
    features: { score: 7 },
    converted: false,
    netCents: 20,
  })
  assert.deepEqual(drift([...older, ...later.slice(0, 29)]), [])
  assert.deepEqual(
    drift([...older, ...later]).map((d) => d.feature),
    ['score', '#conversion', '#netCents'],
  )
})

test('admission enforces batch cap, idempotency, no reservation on preview, and open user cap', async (t) => {
  const { s, b, request, input } = fixture(t, 2)
  await assert.rejects(webhook(s, b.id, [input('a'), input('b'), input('c')]), /RISK_BATCH_LIMIT/)
  assert(!request('p', true).item.error)
  assert.equal(riskState(s, b).open, 0)
  const first = request('member1')
  assert(!first.item.error)
  finish(s, first, 'accepted')
  assert.equal(request('member1').d?.id, first.d?.id)
  assert(!request('member2').item.error)
  assert.equal(request('member3').item.error, 'RISK_CAPACITY')
  assert.equal(riskState(s, b).reserved, 200)
  assert.equal(s.all('decision', b.id).length, 2)
})

test('exposure clears only with mature observations, verified deliveries and settled balances', (t) => {
  const { s, b } = fixture(t, 60)
  simulateDay(s, b, 'paid', 60, 2)
  assert.equal(riskState(s, b).reserved, 0)
  const report = buildExperimentReport(s, b)
  assert(report.autonomy?.reconciled)
  assert(!report.autonomy?.commercial)
  const rows = s.all('decision', b.id)
  rows[0].ambiguous = true
  refreshExposure(s, b, rows)
  assert.equal(riskState(s, b).open, 60)
})

test('conversion guard waits for unambiguous outcomes and ignores future or unrelated hits', (t) => {
  const { s, b, p, current } = fixture(t)
  const rows: Decision[] = []
  // Use the isolated, settled ledger. Replace event outcomes, preserving receipt coverage.
  simulateDay(s, b, 'decline', 100, 2)
  s.db.exec('DELETE FROM event')
  for (const d of s.all('decision', b.id)) {
    rows.push(d)
    const manual = d.eval.arm === 'manual'
    s.put(
      'event',
      d.id,
      {
        event_id: d.id,
        event_name: p.event,
        player_key: d.player,
        population: p.population,
        occurred_at: d.at + hour,
        received: s.now() + (manual ? 0 : hour),
      },
      p.source,
    )
    if (!manual)
      s.put(
        'event',
        d.id + '_foreign',
        {
          event_id: d.id + '_foreign',
          event_name: p.event,
          player_key: d.player,
          population: 'other',
          occurred_at: d.at + hour,
          received: s.now(),
        },
        p.source,
      )
  }
  refreshExposure(
    s,
    b,
    rows.map((d) => (d.eval.arm === 'ai' ? { ...d, ambiguous: true } : d)),
  )
  assert(!current().paused)
  refreshExposure(s, b, rows)
  assert(current().paused)
  assert.match(riskState(s, b).stop!, /成熟转化率/)
})

test('test admission requires explicit risk acceptance and fresh safety watermark', (t) => {
  const { s, b } = fixture(t)
  const live = new Store('test', ':memory:')
  t.after(() => live.db.close())
  const now = live.now()
  let clock = now
  live.now = () => clock
  const sample = { ...b, start: now - hour, end: now + hour }
  live.put('binding', sample.id, sample)
  assert.throws(() => guardRisk(live, sample, 'p', false), /RISK_UNCONFIRMED/)
  sample.config.experiment!.optimization!.autonomy!.riskAccepted = true
  assert.throws(() => guardRisk(live, sample, 'p', false), /SAFETY_STALE/)
  const signal = {
    source_id: b.config.source,
    run_id: b.config.run,
    complete_through: new Date(now).toISOString(),
    signals: [],
  }
  live.tx(() => importSafety(live, sample, signal))
  assert.doesNotThrow(() => guardRisk(live, sample, 'p', false))
  clock += hour / 2 + 1
  assert.throws(() => guardRisk(live, sample, 'p', false), /SAFETY_STALE/)
  live.tx(() =>
    importSafety(live, sample, { ...signal, complete_through: new Date(clock).toISOString() }),
  )
  live.tx(() => importSafety(live, sample, signal))
  assert.equal(riskState(live, sample).through, clock)
  assert.doesNotThrow(() => guardRisk(live, sample, 'p', false))
  assert.throws(
    () =>
      live.tx(() =>
        importSafety(live, sample, { ...signal, complete_through: new Date(now + hour).toISOString() }),
      ),
    /SAFETY_WINDOW/,
  )
  assert.throws(() => s.tx(() => importSafety(s, b, { ...signal, run_id: 'wrong' })), /SAFETY_SCOPE/)
})

test('opt-outs are user-deduplicated across retries, suppress new campaigns and trip irreversible pause', (t) => {
  const { s, b, p, current, request } = fixture(t)
  const users: Decision[] = []
  for (let i = 0; users.length < 2 && i < 40; i++) {
    const job = request('member' + i)
    finish(s, job, 'accepted')
    if (job.d && job.d.eval.action !== 'no_action') users.push(job.d)
  }
  const now = new Date(s.now()).toISOString()
  const event = (index: number) => ({
    event_id: 'signal' + index,
    decision_id: users[index].id,
    player_key: users[index].player,
    occurred_at: now,
    kind: 'unsubscribe',
  })
  const ingest = (signals: ReturnType<typeof event>[]) =>
    s.tx(() =>
      importSafety(s, current(), { run_id: p.run, source_id: p.source, complete_through: now, signals }),
    )
  assert.throws(() => ingest([event(0), { ...event(1), decision_id: 'wrong' }]), /SAFETY_MISMATCH/)
  assert.equal(riskState(s, b).optouts, 0)
  assert.equal(ingest([event(0)]).accepted, 1)
  assert.equal(ingest([event(0), { ...event(0), event_id: 'different' }]).accepted, 0)
  assert.throws(() => ingest([{ ...event(0), kind: 'complaint' }]), /SAFETY_CONFLICT/)
  assert.throws(() => guardRisk(s, { ...b, id: 'later' }, users[0].player, false), /CONTACT_SUPPRESSED/)
  assert(!current().paused)
  assert(ingest([event(1)]).stop)
  assert(current().paused)
  assert.equal(riskState(s, current()).remaining, 0)
  assert.throws(() => pause(s, current(), false, 'override'), /SAFETY_STOP/)
})

test('delivery failure circuit breaker and uncertain receiver outcome stop new traffic', (t) => {
  const { s, b, current, request } = fixture(t)
  const job = request('m1')
  finish(s, job, 'unknown')
  assert(current().paused)
  assert.equal(request('m2').item.error, 'PAUSED')
  assert(riskState(s, b).stop)
  const f = fixture(t)
  const decisions = []
  for (let i = 0; i < 32; i++) {
    const job = f.request('u' + i)
    finish(f.s, job, 'accepted')
    const d = f.s.get('decision', 'u' + i, f.b.id)!
    if (d.eval.action !== 'no_action') {
      d.delivery = 'failed'
      d.hermes = { message: 'm' + i } as typeof d.hermes
      decisions.push(d)
    }
  }
  refreshExposure(f.s, f.b, decisions)
  assert.match(riskState(f.s, f.b).stop!, /失败率/)
})

test(
  'V3.8 verified transfer, shadow training while frozen, next-round lock and in-flight stop',
  { timeout: 180000 },
  () => {
    const result = runAutonomyDemo((s, b, step) => {
      const isolated = (fn: () => void) => {
        s.db.exec('SAVEPOINT fixture')
        try {
          fn()
        } finally {
          s.db.exec('ROLLBACK TO fixture; RELEASE fixture')
        }
      }
      if (step === 'prior') {
        const ref = b.knowledge![0]
        const previous = s.all('decision', ref.binding)[0]
        assert.throws(
          () => checkExperimentConflict(s, b, previous.player, s.now()),
          /EXPERIMENT_OVERLAP/,
        )
        isolated(() => {
          s.put('clock', 'version', ref.ledger + 1, 'experiment-finance:' + ref.binding)
          assert(!knowledgeValid(s, b))
          assert.throws(() => checkExperimentConflict(s, b, 'fresh', s.now()), /KNOWLEDGE_STALE/)
        })
        for (const change of ['property', 'source', 'disable', 'expired', 'price']) {
          const d: Binding = structuredClone(b)
          delete d.knowledge
          d.id = 'sparse_' + change
          if (change === 'source') d.config.source = 'other'
          if (change === 'property') d.config.property = 'other'
          if (change === 'expired') d.start += 181 * day
          if (change === 'disable') d.config.experiment!.optimization!.autonomy!.transfer = false
          if (change === 'price') d.config.experiment!.economics!.aiCostCents = 20
          initializeKnowledge(s, d)
          assert(!d.knowledge)
        }
      }
      if (step === 'parallel') {
        const parallel = parallelReport(s, b)!
        const before = digest(s.model(b.id))
        const rows = s.all('decision', b.id)
        refreshValueModel(s, b, rows)
        assert.equal(parallelReport(s, b)?.version, parallel.version)
        assert.equal(digest(s.model(b.id)), before)
        assert.throws(() => nextPolicy(s, b, 'wrong'), /SHADOW_NOT_READY/)
        const plan = nextPolicy(s, b, parallel.version!)
        assert(!plan.experiment!.optimization!.autonomy!.riskAccepted)
        isolated(() => {
          const next: Binding = {
            config: schema.parse(plan),
            id: 'next',
            version: 99,
            revision: 1,
            paused: false,
            start: b.end,
            end: b.end + plan.validHours * hour,
          }
          lockPlan(s, next)
          assert.equal(digest(s.model(next.id)), digest(shadowModel(s, b.id)))
          assert.equal(next.confirmationPlan?.candidateVersion, parallel.version)
          next.config.experiment!.confirmation!.candidateDigest = '0'.repeat(64)
          assert.throws(() => lockPlan(s, { ...next, id: 'bad' }), /SHADOW_NOT_READY/)
        })
        const small = s.all('binding').find((v) => v.knowledge?.length)!
        const probe = s.all('decision', small.id).find((d) => d.eval.adaptiveLearning?.probe)!
        assert(probe.eval.adaptiveLearning?.borrowed)
        assert(probe.eval.adaptiveLearning.probeRate <= 0.1)
        assert(learningAuditCheck(s, small.config, small.id)(probe))
      }
    })
    assert.equal(result.transfer.priorAsLocal, 0)
    assert.equal(result.transfer.local, result.transfer.borrowed)
    assert(result.transfer.local > 0 && !result.transfer.adopted)
    assert(result.parallel.frozen && result.parallel.qualified && result.parallel.scoredTotal > 0)
    assert.equal(result.commercial.users, result.commercial.settled)
    assert.equal(result.risk.status, 'rolled_back')
    assert.equal(result.risk.blocked, 1)
    assert.equal(result.risk.complaints, 1)
    assert.equal(result.risk.remainingCoverage, 0)
  },
)
