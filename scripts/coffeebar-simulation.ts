// Synthetic paired replay only. No TA access, Hermes callbacks, or disk-backed stores.
import assert from 'node:assert/strict'
import profiles from '../examples/coffeebar-0683-profiles.json'
import { hour, type Binding, type Policy, type Evaluation, type ExperimentArm } from '../lib/domain'
import { random } from '../lib/engine'
import { buildExperimentReport } from '../lib/experiment-report'
import { importHermes } from '../lib/hermes-reconciliation'
import { ingest, settle } from '../lib/feedback'
import { finish, prepare } from '../lib/service'
import { Store } from '../lib/store'

export const rounds = 10,
  size = 500
const start = Date.parse('2026-12-25T17:00:00+08:00')
export const probabilities: Record<string, Record<string, number>> = {
  low: { normal: 0.38, member: 0.09, cart: 0.15, no_action: 0.06 },
  high: { normal: 0.09, member: 0.38, cart: 0.15, no_action: 0.06 },
}

export type Scene = 'profile' | 'behavior' | 'missing' | 'noise' | 'harm' | 'sparse'
type Observation = {
  n: number
  arm: ExperimentArm
  converted: boolean
  audit?: Evaluation['coldStart']
}
function traits(scene: Scene, index: number) {
  if (scene === 'profile') return profiles[index]
  if (scene === 'missing') return {}
  // A deliberately informative pre-decision history. The synthetic high
  // progress group has more active days and last logged in more recently.
  return {
    login_count_30d: 2 + index * 2,
    active_days_30d: 1 + index,
    days_since_login: 21 - index,
  }
}

export function simulate(
  p: Policy,
  scene: Scene,
  seed: number,
  observe?: (row: Observation) => void,
  synthetic?: { orderCents: number; purchaseRate: number },
) {
  assert.ok(
    Number.isSafeInteger(seed) && seed >= 0 && seed <= 1_000_000,
    'Expected a seed in [0, 1000000]',
  )
  if (scene === 'noise') assert.equal(size % profiles.length ** 2, 0)
  const s = new Store('simulation', ':memory:')
  try {
    // A production publish draws a fresh binding ID. Reuse one salt per seed
    // across all in-memory trials to hold every user's assignment fixed.
    const b: Binding = {
      id: 'B' + seed + '000000000001',
      version: 1,
      revision: 1,
      learningEpoch: 1,
      paused: false,
      config: p,
      start,
      end: start + p.validHours * hour,
    }
    s.put('binding', b.id, b)
    const selection = random(seed),
      response = random(seed + 100000)
    const purchases = random(seed + 200000)
    let expectedLift = 0,
      suppressed = 0
    const modes = { baseline: 0, explore: 0, released: 0 }
    function summary() {
      const report = buildExperimentReport(s, b)
      const [ai, manual, holdout] = report.arms
      assert.equal(report.assigned, report.ready)
      if (p.experiment?.verification) assert.ok(report.reconciliation?.passed)
      assert.equal(s.model(b.id).n, p.experiment?.uplift ? modes.explore : ai.assigned)
      assert.equal(manual.actions.normal, manual.assigned)
      assert.equal(holdout.noAction, holdout.assigned)
      return {
        ...(p.experiment?.verification && {
          impact: report.impact,
          expected: expectedLift / ai.assigned,
          suppressed,
          training: s.model(b.id).n,
        }),
        assigned: report.assigned,
        allocationP: report.allocationP,
        ai: ai.conversion!,
        manual: manual.conversion!,
        holdout: holdout.conversion!,
        delta: report.comparisons[0].delta!,
        interval: report.comparisons[0].interval,
        arms: report.arms.map(({ arm, assigned, converted, actions }) => ({
          arm,
          assigned,
          converted,
          actions,
        })),
        ...(p.experiment?.coldStart && { modes: { ...modes } }),
      }
    }

    let first!: ReturnType<typeof summary>
    for (let r = 0; r < rounds; r++) {
      const at = start + r * p.hours * hour
      const end = at + p.hours * hour
      s.put('clock', 'time', at)
      const events = [],
        receipts: unknown[] = []
      for (let i = 0; i < size; i++) {
        const n = r * size + i,
          index = n % profiles.length
        // In the noise test every true profile sees every behavior rank equally
        // often per batch, preserving the feature marginals but removing signal.
        const rank =
          scene === 'noise' ? (index + Math.floor(n / profiles.length) + seed) % profiles.length : index
        const player = 'syn' + n
        const job = prepare(
          s,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: {
              player_key: player,
              menu_allowed: true,
              member_allowed: true,
              cart_allowed: true,
              ...traits(scene, rank),
            },
          },
          i + 1,
          'round_' + r,
          false,
          { simulationSeed: Math.floor(selection() * 2 ** 32) },
        )
        assert.ok(job.d && !job.item.error, job.item.error)
        finish(s, job, 'accepted')
        const { arm, action, coldStart: audit } = job.d.eval
        if (p.experiment?.coldStart && arm === 'ai') {
          assert.ok(audit)
          if (!r || scene === 'missing') assert.notEqual(audit.mode, 'released')
          modes[audit.mode]++
        } else assert.equal(audit, undefined)
        // Draw once for each player even when their chosen path changes.
        // Only the selected path's outcome reaches the training pipeline.
        const group = profiles[index].member_progress < 50 ? 'low' : 'high'
        // Under harm, high-activity users often return without a message.
        const rates =
          scene === 'harm' && group === 'high'
            ? ({ normal: 0.24, member: 0.24, cart: 0.24, no_action: 0.55 } as Record<string, number>)
            : probabilities[group]
        const scale = scene === 'sparse' ? 0.005 / 0.235 : 1
        const rate = scale * rates[action]
        if (arm === 'ai') {
          expectedLift += rate - scale * rates.normal
          if (job.d.eval.conversionUplift?.mode === 'suppress') suppressed++
        }
        if (p.experiment?.verification && action !== 'no_action')
          receipts.push({
            player_key: player,
            action_id: action,
            decision_id: job.d.id,
            run_id: p.run,
            route: job.d.route,
            receipt_id: 'r' + n,
            message_id: 'm' + n,
            flow_uuid: 'synthetic',
            node_id: 'node_' + action,
            delivery: 'sent',
            occurred_at: new Date(at + 300000).toISOString(),
          })
        assert.ok(Number.isFinite(rate))
        const converted = response() < rate
        if (synthetic) {
          const order = purchases() < synthetic.purchaseRate
          const d = s.get('decision', player, b.id)!
          d.experimentRevenue = { cents: order && converted ? synthetic.orderCents : 0, checked: end }
          s.put('decision', player, d, b.id)
        }
        assert.ok(arm)
        observe?.({ n, arm, converted, audit })
        if (converted)
          events.push({
            player_key: player,
            event_name: p.event,
            event_id: 'login_' + player,
            occurred_at: new Date(at + hour).toISOString(),
          })
      }
      s.put('clock', 'time', end)
      const receipt = ingest(s, {
        source_id: p.source,
        population_id: p.population,
        batch_id: 'round_' + r,
        event_name: p.event,
        coverage_start: new Date(at).toISOString(),
        coverage_end: new Date(end).toISOString(),
        is_complete: true,
        events,
      })
      assert.deepEqual(receipt.errors, [])
      if (p.experiment?.verification) {
        const res = s.tx(() =>
          importHermes(s, b, { receipts, complete_through: new Date(end).toISOString() }),
        )
        assert.equal(res.anomalies, 0)
        assert.equal(res.accepted, receipts.length)
      } else settle(s)
      if (!r) first = summary()
    }
    const overall = summary()
    assert.equal(first.assigned, size)
    assert.equal(overall.assigned, size * rounds)
    return { first, overall }
  } finally {
    s.db.close()
  }
}
