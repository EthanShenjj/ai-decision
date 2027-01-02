import { Store } from './store'
import { hour, check, example, type Binding } from './domain'
import { intelligentCoffeebarExperiment } from './coffeebar-v310'
import { launch, simulateDay } from './release-demo'
import { prepare, finish } from './service'
import { riskState } from './live-risk'
import { ingest } from './feedback'
import { financeControl, importFinance, type FinanceStatementInput } from './experiment-finance'
import { importHermes } from './hermes-reconciliation'
import { knowledgeCatalog } from './knowledge'
import { learningSchedule } from './value-routing'
import { learningCapacity } from './intelligent-plan'
import { scoreValue } from './value-model'
import { buildExperimentReport } from './experiment-report'

class Demo extends Store {
  sequence = 0
  override bindingId() {
    return 'B39Sandbox' + String(++this.sequence).padStart(7, '0')
  }
}
function scenario(run: string) {
  const p = intelligentCoffeebarExperiment(run)
  p.source = p.property = 'sandbox390'
  p.id = 'demo390'
  p.population = run
  p.hours = 12
  p.validHours = 72
  const e = p.experiment!
  Object.assign(e, { ai: 50, manual: 25, holdout: 25, economics: { aiCostCents: 3, sendCostCents: 5 } })
  e.confirmation!.refundHours = 6
  e.coldStart!.explorePercent = 50
  Object.assign(e.optimization!.intelligence!, { loginCents: 5, payerCents: 10 })
  Object.assign(e.optimization!.autonomy!, {
    openUsers: 2000,
    openCents: 200000,
    unitCents: 100,
    riskAccepted: true,
  })
  return p
}
export function budgetDemo(inspect?: (s: Store, b: Binding) => void) {
  const s = new Demo('simulation', ':memory:')
  try {
    const start = Date.UTC(2026, 0, 1)
    s.put('clock', 'time', start)
    const p = scenario('budget39')
    const o = p.experiment!.optimization!
    Object.assign(o.autonomy!, { openUsers: 20, openCents: 1000 })
    o.intelligence!.refundReservePercent = 25
    const b = launch(s, p)
    const rows: FinanceStatementInput[] = [],
      receipts = []
    const iso = (h: number) => new Date(start + h * hour).toISOString()
    for (let i = 0; i < 10; i++) {
      const player_key = 'budget' + i
      const job = s.tx(() =>
        prepare(
          s,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: { ...example(p), player_key, menu_allowed: true },
          },
          1,
          'budget',
          false,
        ),
      )
      check(job.d?.eval.arm && !job.item.error, 'DEMO_ASSIGNMENT_FAILED')
      finish(s, job, 'accepted')
      const d = job.d
      if (d.eval.action !== 'no_action')
        receipts.push({
          receipt_id: 'r' + i,
          decision_id: d.id,
          player_key,
          run_id: p.run,
          action_id: d.eval.action,
          route: d.route,
          message_id: 'm' + i,
          flow_uuid: 'sandbox',
          node_id: 'n' + d.eval.action,
          delivery: 'sent',
          occurred_at: iso(1),
        })
      rows.push({ decision_id: d.id, player_key, revision: 1, cost_cents: 0, orders: [] })
    }
    const before = riskState(s, b)
    s.put('clock', 'time', start + 12 * hour)
    check(!importHermes(s, b, { receipts, complete_through: iso(12) }).anomalies, 'DEMO_RECEIPTS')
    check(
      !ingest(s, {
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: 'observe39',
        coverage_start: iso(0),
        coverage_end: iso(12),
        is_complete: true,
        events: [],
      }).errors.length,
      'DEMO_LOGIN',
    )
    const observed = riskState(s, b)
    const update = (n: number, revision: number) =>
      importFinance(s, b, {
        source_id: p.source,
        run_id: p.run,
        operator: 'sandbox',
        reason: '合成预算演练',
        batch_id: 'bill' + revision,
        currency: 'CNY',
        rows: rows.map((r) => ({ ...r, revision })),
        control: financeControl(rows),
        complete_through: iso(n),
      })
    check(update(12, 1).status === 'accepted', 'DEMO_FIRST_LEDGER')
    const interim = riskState(s, b)
    inspect?.(s, b)
    s.put('clock', 'time', start + 18 * hour)
    check(update(18, 2).status === 'accepted', 'DEMO_FINAL_LEDGER')
    return { before, observed, interim, final: riskState(s, b) }
  } finally {
    s.db.close()
  }
}

export function runIntelligenceDemo(inspect?: (s: Store, b: Binding, other: Binding) => void) {
  const s = new Demo('simulation', ':memory:')
  try {
    s.put('clock', 'time', Date.UTC(2026, 0, 1))
    const p = scenario('knowledge39')
    Object.assign(p.experiment!.optimization!, { users: 4000, ratePercent: 30 })
    const pilot = launch(s, p)
    for (const [i, n] of [1350, 850, 1800].entries()) simulateDay(s, pilot, 'train' + i, n, 2)
    const m = s.model(pilot.id)
    const layer = Object.values(m.valueModel!.strata)[0]
    const audit = buildExperimentReport(s, pilot)
    const q = scenario('cold39')
    q.id = 'sibling39'
    q.property = 'other39'
    q.validHours = 24
    q.experiment!.optimization!.autonomy!.openUsers = 500
    const initial = learningSchedule(q)
    q.experiment!.optimization!.intelligence!.seedAccepted = true
    const authorized = learningSchedule(q)
    q.experiment!.optimization!.intelligence!.seedAccepted = false
    const small = launch(s, q)
    const borrowed = learningSchedule(
      small.config,
      undefined,
      true,
      q.actions.length,
      !!small.knowledge?.length,
    )
    const initialized = s.model(small.id).n
    simulateDay(s, small, 'transfer', 500, 2)
    const report = buildExperimentReport(s, small)
    inspect?.(s, pilot, small)
    const learned = s
      .all('decision', pilot.id)
      .filter(
        (d) => d.eval.adaptiveLearning?.probe && d.eval.adaptiveLearning.sampler === 'contextual',
      ).length
    const scores = layer.ready
      ? [15, 85].map(
          (member_progress) =>
            scoreValue(
              p,
              layer,
              {
                ...example(p),
                member_progress,
                login_count_30d: 1,
                cart_allowed: true,
                menu_allowed: true,
                member_allowed: true,
              },
              'normal',
            ).recommended,
        )
      : []
    return {
      source: 'synthetic' as const,
      initial,
      authorized,
      borrowed,
      initialized,
      transferred: report.autonomy!.borrowed,
      catalog: knowledgeCatalog(s, small).length,
      forecast: learningCapacity(small.config, undefined, undefined, !!small.knowledge?.length),
      probes: m.n,
      contextual: learned,
      settled: audit.confirmation!.finance.summary.settled,
      scores,
      offline: layer.offline,
      passed: layer.passed,
      reasons: layer.reasons,
      budget: budgetDemo(),
    }
  } finally {
    s.db.close()
  }
}
