import {
  check,
  hour,
  example,
  sequenceDefaults,
  journeyDefaults,
  autopilotDefaults,
  type Policy,
  type Decision,
} from './domain'
import { Store } from './store'
import { launch } from './release-demo'
import { importManual } from './baseline41'
import { importHermes } from './hermes-reconciliation'
import { prepare, finish } from './service'
import { ingest } from './feedback'
import { financeControl, importFinance } from './experiment-finance'
import { runCycle } from './commercial-cycle'
import { buildExperimentReport } from './experiment-report'
import { touches44 } from './sequence44'

class Trial44 extends Store {
  override bindingId() {
    return 'B44Sequence000001'
  }
}
// Separate long-window synthetic trial. All groups have the same spontaneous
// rate. A second or third message may change outcomes only when actually sent.
export function demo44(template: Policy, n = 1000) {
  const s = new Trial44('simulation', ':memory:')
  try {
    const start = Date.UTC(2026, 0, 1)
    const at = (hours: number) => new Date(start + hours * hour).toISOString()
    s.put('clock', 'time', start)
    const p = structuredClone(template)
    p.run = p.population = 'sequence44'
    p.hours = 60
    p.validHours = 72
    const cfg = p.experiment!.optimization!.intelligence!.program!
    cfg.adaptive = true
    cfg.autopilot = {
      ...autopilotDefaults,
      gapHours: 12,
      hours: [8],
      journey: {
        ...journeyDefaults,
        sequence: { ...sequenceDefaults, gapHours: 12, maxSteps: 3, benchmarkPct: 20 },
      },
    }
    const b = launch(s, p)
    const keys = Array.from({ length: n }, (_, i) => 'demo44_' + i)
    importManual(s, b, {
      run_id: p.run,
      source_id: p.source,
      origin: 'simulation',
      reference: 'manual44',
      total: n,
      part: 1,
      final: true,
      rows: keys.map((player_key) => ({ player_key, action_id: 'normal', schedule: { send_hour: 8 } })),
    })
    for (let i = 0; i < 3; i++) {
      s.put('clock', 'time', start + i * 24 * hour)
      const receipts = []
      for (const key of keys) {
        if (i && !s.get('decision', key, b.id)?.steps44?.[i - 1]) continue
        const job = prepare(
          s,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: {
              ...example(p),
              player_key: key,
              member_progress: 50,
              login_count_30d: 1,
              cart_allowed: true,
              member_allowed: true,
              menu_allowed: true,
            },
          },
          1,
          'trial',
        )
        check(!job.item.error && job.d, job.item.error ?? 'V440_MISSING')
        finish(s, job, 'accepted')
        const d = job.d
        if (d.eval.action !== 'no_action')
          receipts.push({
            receipt_id: 'r' + d.id,
            decision_id: d.id,
            run_id: p.run,
            player_key: key,
            route: d.route,
            flow_uuid: 'sandbox',
            node_id: 'n' + d.eval.action,
            message_id: 'm' + d.id,
            action_id: d.eval.action,
            delivery: 'sent',
            occurred_at: at(i * 24),
          })
      }
      if (receipts.length) check(!importHermes(s, b, { receipts }).anomalies, 'V440_RECEIPTS')
    }
    s.put('clock', 'time', b.end)
    const people = s.all('decision', b.id)
    const success = (d: Decision, i: number) =>
      i % 100 < [10, 15, 26, 27][touches44(d).filter((x) => x.hermes?.sent).length]
    const events = people.flatMap((d, i) =>
      success(d, i)
        ? [{ event_id: 'login' + i, player_key: d.player, event_name: p.event, occurred_at: at(54) }]
        : [],
    )
    const rows = people.map((d, i) => ({
      decision_id: d.id,
      player_key: d.player,
      revision: 1,
      cost_cents: 0,
      orders: success(d, i)
        ? [{ order_id: 'order' + i, paid_at: at(55), amount_cents: 300, refunds: [] }]
        : [],
    }))
    check(!importHermes(s, b, { receipts: [], complete_through: at(72) }).anomalies, 'V440_SEAL')
    check(
      !ingest(s, {
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: p.run,
        coverage_start: at(0),
        coverage_end: at(60),
        is_complete: true,
        events,
      }).errors.length,
      'V440_EVENTS',
    )
    check(
      importFinance(s, b, {
        source_id: p.source,
        run_id: p.run,
        operator: 'sandbox',
        reason: '合成对账',
        batch_id: p.run,
        currency: 'CNY',
        rows,
        control: financeControl(rows),
        complete_through: at(72),
      }).status === 'accepted',
      'V440_BILLING',
    )
    runCycle(s, b.id)
    const r = buildExperimentReport(s, b)
    check(
      r.assigned === n && r.reconciliation?.passed && r.ready === n && r.center?.sequence,
      'V440_INCOMPLETE',
    )
    return r.center.sequence
  } finally {
    s.db.close()
  }
}
