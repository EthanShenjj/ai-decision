import { optimizedCoffeebarExperiment } from './coffeebar-v310'
import { day, example, check, hour, type Binding, type Policy } from './domain'
import { financeControl, importFinance, type FinanceStatementInput } from './experiment-finance'
import { buildExperimentReport } from './experiment-report'
import { ingest } from './feedback'
import { importHermes } from './hermes-reconciliation'
import { champion } from './competition'
import { prepare, save, publish, finish } from './service'
import { coverageBucket, releaseCommand, reviewReleases } from './rollout'
import { Store } from './store'

// Stable salts make the sandbox reproducible without changing live assignment.
class RehearsalStore extends Store {
  private counter = 0
  override bindingId() {
    return 'B37Sandbox' + String(++this.counter).padStart(7, '0')
  }
}

export function runReleaseDemo(inspect?: (s: Store, live: Binding) => void) {
  const s = new RehearsalStore('simulation', ':memory:')
  try {
    s.put('clock', 'time', Date.UTC(2026, 0, 1))
    const rounds = []
    for (const variant of [1, 2]) {
      const p = optimizedCoffeebarExperiment('pilot_' + variant)
      p.id = 'race370'
      p.source = p.property = 'sandbox370'
      p.population = p.run
      p.hours = 12
      p.validHours = 72
      const e = p.experiment!
      Object.assign(e, {
        ai: 50,
        manual: 25,
        holdout: 25,
        economics: { aiCostCents: 3, sendCostCents: 5 },
      })
      e.coldStart!.explorePercent = 50
      e.confirmation!.refundHours = 6
      const pilot = launch(s, p)
      for (const [i, n] of [1350, 850, 1800].entries()) simulateDay(s, pilot, 'train' + i, n, variant)
      const learned = buildExperimentReport(s, pilot).adaptiveLearning!
      check(
        learned.layers.some((l) => l.passed),
        'DEMO_INSUFFICIENT',
      )
      p.run = p.population = 'confirm_' + variant
      p.validHours = 168
      e.coldStart!.explorePercent = 5
      Object.assign(e.confirmation!, {
        mode: 'commercial',
        candidateBinding: pilot.id,
        baselineReference: 'sandbox',
        commercial: {
          sdCents: 100,
          manualGapCents: 80,
          holdoutGapCents: 80,
          manualMarginCents: 0,
          holdoutMarginCents: 0,
        },
      })
      const confirmation = launch(s, p)
      simulateDay(s, confirmation, 'confirm', 900, variant)
      s.put('clock', 'time', confirmation.end)
      const q = buildExperimentReport(s, confirmation).confirmation!
      check(q.status === 'positive' && q.snapshot, 'DEMO_CONFIRMATION_FAILED')
      const live = releaseCommand(s, confirmation.id, {
        op: 'approve',
        operator: 'sandbox',
        reason: '合成验证',
        run: 'sandbox_release_' + variant,
        snapshot: q.snapshot,
        cap: 100,
        stepHours: 24,
        minPerArm: 30,
        budgetCents: 50000,
        stepBudgetCents: 15000,
        lossCents: 3000,
        validHours: 168,
      })
      if (variant === 1) {
        s.put('clock', 'time', live.end)
        reviewReleases(s)
      } else {
        inspect?.(s, live)
        for (const step of levelsForDemo) {
          const current = s.get('binding', live.id)!
          check(current.rollout?.percent === step, 'DEMO_STAGE_FAILED')
          simulateDay(s, current, 'stage' + step, 360, step === 100 ? 0 : variant)
        }
      }
      const r = s.get('binding', live.id)!.rollout!
      rounds.push({
        pilot: pilot.id,
        confirmed: confirmation.id,
        model: learned.model,
        probes: learned.training,
        shadow: learned.shadow.scored,
        contest: q.contest,
        baselines: q.statistics!.comparisons.slice(0, 2),
        release: r,
      })
    }
    const restored = champion(s, s.all('binding')[0].config)?.binding === rounds[0].confirmed
    check(restored && rounds[1].release.status === 'rolled_back', 'DEMO_ROLLBACK_FAILED')
    return { source: 'synthetic', restored, rounds }
  } finally {
    s.db.close()
  }
}
const levelsForDemo = [5, 20, 50, 100]
export function launch(s: Store, p: Policy) {
  return s.tx(() =>
    publish(s, p.id, save(s, p, s.get('draft', p.id)?.revision ?? 0).revision, example(p)),
  )
}
export function simulateDay(s: Store, b: Binding, tag: string, n: number, variant: number) {
  const p = b.config,
    start = s.now(),
    iso = (ms: number) => new Date(start + ms).toISOString()
  const receipts = [],
    events = [],
    rows: FinanceStatementInput[] = []
  let candidate = 0
  for (let i = 0; i < n; i++) {
    let player
    do {
      player = p.run + '_' + tag + '_' + candidate++
    } while (b.rollout && coverageBucket(b.id, player) >= b.rollout.percent)
    const job = prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: {
          ...example(p),
          player_key: player,
          member_progress: i % 2 ? 85 : 15,
          login_count_30d: 1,
          cart_allowed: true,
          member_allowed: true,
          menu_allowed: true,
        },
      },
      i + 1,
      'synthetic',
    )
    check(!job.item.error && job.d?.eval.arm, job.item.error ?? 'DEMO_ASSIGNMENT_FAILED')
    const d = job.d
    finish(s, job, 'accepted')
    const action = d.eval.action
    if (action !== 'no_action')
      receipts.push({
        receipt_id: 'r' + player,
        decision_id: d.id,
        player_key: player,
        run_id: p.run,
        action_id: action,
        route: d.route,
        message_id: 'm' + player,
        flow_uuid: 'sandbox',
        node_id: 'n' + action,
        delivery: 'sent',
        occurred_at: iso(1000),
      })
    const desired = variant === 1 ? 'member' : variant === 2 ? (i % 2 ? 'member' : 'cart') : 'normal'
    const hit = action === desired
    if (hit || i % 5 === 0)
      events.push({
        event_id: 'event' + player,
        player_key: player,
        event_name: p.event,
        occurred_at: iso(hour),
      })
    rows.push({
      decision_id: d.id,
      player_key: player,
      revision: 1,
      cost_cents: 10,
      orders: [
        {
          order_id: 'order' + player,
          paid_at: iso(2 * hour),
          amount_cents: (hit ? 520 : 100) + (i % 7),
          refunds: [],
        },
      ],
    })
  }
  s.put('clock', 'time', start + day)
  check(
    !importHermes(s, s.get('binding', b.id)!, { receipts, complete_through: iso(day) }).anomalies,
    'DEMO_RECEIPTS',
  )
  check(
    !ingest(s, {
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      batch_id: p.run + tag,
      coverage_start: iso(0),
      coverage_end: iso(12 * hour),
      is_complete: true,
      events,
    }).errors.length,
    'DEMO_LOGIN',
  )
  check(
    importFinance(s, b, {
      source_id: p.source,
      run_id: p.run,
      operator: 'sandbox',
      reason: '合成账单',
      batch_id: p.run + tag,
      currency: 'CNY',
      rows,
      control: financeControl(rows),
      complete_through: iso(day),
    }).status === 'accepted',
    'DEMO_FINANCE',
  )
}
