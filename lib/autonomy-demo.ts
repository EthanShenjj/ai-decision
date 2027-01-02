import { Store, digest } from './store'
import { check, example, type Binding } from './domain'
import { autonomousCoffeebarExperiment } from './coffeebar-v310'
import { launch, simulateDay } from './release-demo'
import { buildExperimentReport } from './experiment-report'
import { prepare, finish } from './service'
import { coverageBucket, releaseCommand } from './rollout'
import { importSafety, riskState } from './live-risk'
import { parallelReport, nextPolicy } from './parallel-learning'

class Sandbox extends Store {
  private serial = 0
  override bindingId() {
    return 'B38Sandbox' + String(++this.serial).padStart(7, '0')
  }
}
export function runAutonomyDemo(
  inspect?: (s: Store, b: Binding, step: 'prior' | 'parallel' | 'live') => void,
) {
  const s = new Sandbox('simulation', ':memory:')
  try {
    s.put('clock', 'time', Date.UTC(2026, 0, 1))
    const p = autonomousCoffeebarExperiment('pilot_1')
    p.source = p.property = 'sandbox380'
    p.id = 'demo380'
    p.population = p.run
    p.hours = 12
    p.validHours = 72
    const e = p.experiment!,
      o = e.optimization!,
      a = o.autonomy!
    Object.assign(e, {
      ai: 50,
      manual: 25,
      holdout: 25,
      economics: { aiCostCents: 3, sendCostCents: 5 },
    })
    Object.assign(a, { openUsers: 2000, openCents: 20000, unitCents: 10, riskAccepted: true })
    e.coldStart!.explorePercent = 50
    e.confirmation!.refundHours = 6
    const pilot = launch(s, p)
    for (const [i, n] of [1350, 850, 1800].entries()) simulateDay(s, pilot, 'train' + i, n, 2)
    const learned = buildExperimentReport(s, pilot).adaptiveLearning!
    check(
      learned.layers.some((l) => l.passed),
      'DEMO_INSUFFICIENT',
    )
    p.population = p.run = 'small_1'
    Object.assign(o, { users: 500, ratePercent: 0.25 })
    const small = launch(s, p)
    check(small.knowledge?.length === 1 && !s.model(small.id).n, 'DEMO_TRANSFER')
    const beforeLocal = s.model(small.id).n
    inspect?.(s, small, 'prior')
    simulateDay(s, small, 'small', 500, 2)
    const low = buildExperimentReport(s, small)
    check(low.autonomy!.borrowed > 0 && !low.final, 'DEMO_LOW')
    s.put('clock', 'time', small.end)
    delete o.users
    delete o.ratePercent
    p.population = p.run = 'confirm_1'
    p.validHours = 168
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
    const frozen = launch(s, p),
      champ = digest(s.model(frozen.id))
    for (const [i, n] of [1350, 850, 1800, 600].entries()) simulateDay(s, frozen, 'evaluation' + i, n, 2)
    s.put('clock', 'time', frozen.end)
    const report = buildExperimentReport(s, frozen),
      shadow = parallelReport(s, frozen)!
    check(champ === digest(s.model(frozen.id)) && shadow.versions >= 3, 'DEMO_FROZEN')
    const q = report.confirmation!
    check(q.status === 'positive' && q.snapshot, 'DEMO_COMMERCIAL')
    inspect?.(s, frozen, 'parallel')
    const next = shadow.next?.available ? nextPolicy(s, frozen, shadow.next.version!) : undefined
    const live = releaseCommand(s, frozen.id, {
      op: 'approve',
      operator: 'sandbox',
      reason: '合成风险验证',
      run: 'release_38',
      snapshot: q.snapshot,
      cap: 20,
      stepHours: 24,
      minPerArm: 30,
      budgetCents: 50000,
      stepBudgetCents: 10000,
      lossCents: 100,
      validHours: 168,
    })
    inspect?.(s, live, 'live')
    const attempted = []
    let blocked = 0
    let n = 0
    for (let i = 0; i < 11; i++) {
      let player
      do {
        player = 'live_member_' + ++n
      } while (coverageBucket(live.id, player) >= 5)
      const job = s.tx(() =>
        prepare(
          s,
          live.id,
          {
            params: { run_id: live.config.run },
            custom_params: {
              ...example(p),
              player_key: player,
              member_progress: 85,
              login_count_30d: 1,
              cart_allowed: true,
              menu_allowed: true,
              member_allowed: true,
            },
          },
          1,
          'canary',
        ),
      )
      if (i === 10) {
        check(job.item.error === 'RISK_CAPACITY', 'DEMO_RISK_CAP')
        blocked++
        break
      }
      check(!job.item.error && job.d, 'DEMO_PREPARE')
      finish(s, job, 'accepted')
      attempted.push(job.d)
    }
    const target = attempted.find((d) => d.eval.action !== 'no_action')!
    const at = new Date(s.now()).toISOString()
    const body = {
      source_id: p.source,
      run_id: live.config.run,
      complete_through: at,
      signals: [
        {
          kind: 'complaint',
          decision_id: target.id,
          event_id: 'complaint_001',
          player_key: target.player,
          occurred_at: at,
        },
      ],
    }
    const before = riskState(s, live)
    const signal = s.tx(() => importSafety(s, live, body))
    const duplicate = s.tx(() => importSafety(s, live, body))
    const stopped = s.get('binding', live.id)!
    check(
      signal.accepted === 1 && !duplicate.accepted && stopped.rollout?.status === 'rolled_back',
      'DEMO_BREAKER',
    )
    return {
      source: 'synthetic',
      pilot: learned.training,
      transfer: {
        sources: small.knowledge.length,
        priorAsLocal: beforeLocal,
        borrowed: low.autonomy!.borrowed,
        local: low.adaptiveLearning!.training,
        adopted: low.adaptiveLearning!.adopted,
      },
      parallel: {
        ...shadow,
        frozen: champ === digest(s.model(frozen.id)),
        draft: next?.run,
        scoredTotal: s.all('meta', 'parallel-scores:' + frozen.id).length,
      },
      commercial: { users: report.assigned, settled: q.finance.summary.settled, status: q.status },
      risk: {
        reserved: before.reserved,
        open: before.open,
        blocked,
        complaints: duplicate.complaints,
        status: stopped.rollout.status,
        remainingCoverage: stopped.rollout.percent,
      },
    }
  } finally {
    s.db.close()
  }
}
