import { learningCoffeebarExperiment } from './coffeebar-v310'
import { check, day, hour, example } from './domain'
import { random } from './engine'
import { financeControl, importFinance, type FinanceStatementInput } from './experiment-finance'
import { ingest } from './feedback'
import { importHermes } from './hermes-reconciliation'
import { finish, prepare, publish, save } from './service'
import { Store } from './store'

// Use an isolated clock and the public input contracts. The synthetic
// audience has two opposing preferences and occasional failed sends.
export function learningDemo(target: Store) {
  check(target.env === 'simulation', 'SIMULATION_ONLY', '', 403)
  const prior = target
    .all('binding')
    .find((b) => b.demoExperiment && b.config.experiment?.adaptiveLearning)
  if (prior) return prior.id
  const s = new Store('simulation', ':memory:')
  try {
    const p = learningCoffeebarExperiment('DEMO_V360')
    p.id = 'learningDemo360'
    p.name = '影子模型与持续学习 · 合成示例'
    p.property = 'ai_demo360'
    p.source = p.population = 'demo360'
    p.validHours = 72
    p.hours = 12
    const e = p.experiment!
    Object.assign(e, {
      ai: 60,
      manual: 25,
      holdout: 15,
      economics: { sendCostCents: 5, aiCostCents: 3 },
    })
    e.coldStart!.explorePercent = 50
    e.confirmation!.refundHours = 6
    const start = target.now() - 4 * day
    s.put('clock', 'time', start)
    const initial = publish(s, p.id, save(s, p, 0).revision, example(p))
    const b = { ...initial, id: 'B360DEMO000000001' }
    check(
      !target.get('binding', b.id) &&
        !target.get('draft', p.id) &&
        !target
          .all('binding')
          .some((x) => x.config.source === p.source || x.config.property === p.property),
      'EXPERIMENT_DEMO_CONFLICT',
    )
    s.db.prepare('UPDATE binding SET id=?, data=? WHERE id=?').run(b.id, JSON.stringify(b), initial.id)
    const rng = random(360)
    for (const [batch, n] of [1100, 700, 1400].entries()) {
      const at = start + day * batch
      const iso = (ms: number) => new Date(at + ms).toISOString()
      const receipts = [],
        events = [],
        rows: FinanceStatementInput[] = []
      for (let i = 0; i < n; i++) {
        const player = 'demo360_' + batch + '_' + i
        const prefersMember = i % 2 === 0
        const job = prepare(
          s,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: {
              ...example(p),
              player_key: player,
              member_progress: prefersMember ? 85 : 15,
              login_count_30d: 1,
              menu_allowed: true,
              member_allowed: true,
              cart_allowed: true,
            },
          },
          i + 1,
          'demo360',
        )
        const d = job.d
        check(d?.eval.arm && !job.item.error, 'EXPERIMENT_DEMO_ERROR')
        finish(s, job, 'accepted')
        const action = d.eval.action
        const send = action !== 'no_action'
        const failed = send && i % 67 === 0
        if (send)
          receipts.push({
            receipt_id: 'R' + player,
            decision_id: d.id,
            player_key: player,
            run_id: p.run,
            action_id: action,
            route: d.route,
            message_id: 'M' + player,
            flow_uuid: 'demo360',
            node_id: 'node_' + action,
            delivery: failed ? 'failed' : 'sent',
            occurred_at: iso(1000),
          })
        const matched = !failed && action === (prefersMember ? 'member' : 'cart')
        if (rng() < (matched ? 0.55 : 0.33))
          events.push({
            event_id: 'login_' + player,
            player_key: player,
            event_name: p.event,
            occurred_at: iso(hour),
          })
        const paid = rng() < (matched ? 0.94 : 0.81)
        const gross = matched ? 450 : !send || failed ? 90 : 100
        const refunds =
          i % 29 === 0
            ? [{ refund_id: 'refund_' + player, occurred_at: iso(14 * hour), amount_cents: 20 }]
            : []
        rows.push({
          decision_id: d.id,
          player_key: player,
          revision: 1,
          cost_cents: paid ? 10 : 0,
          orders: paid
            ? [{ order_id: 'order_' + player, paid_at: iso(2 * hour), amount_cents: gross, refunds }]
            : [],
        })
      }
      s.put('clock', 'time', at + day)
      const result = ingest(s, {
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: 'events_' + batch,
        coverage_start: iso(0),
        coverage_end: iso(12 * hour),
        is_complete: true,
        events,
      })
      check(!result.errors.length, 'EXPERIMENT_DEMO_ERROR')
      check(
        !importHermes(s, b, { receipts, complete_through: iso(day) }).anomalies,
        'EXPERIMENT_DEMO_ERROR',
      )
      const financial = importFinance(s, b, {
        source_id: p.source,
        run_id: p.run,
        operator: 'simulation',
        reason: '合成批次',
        batch_id: 'ledger_' + batch,
        currency: 'CNY',
        rows,
        control: financeControl(rows),
        complete_through: iso(day),
      })
      check(financial.status === 'accepted', 'EXPERIMENT_DEMO_ERROR')
    }
    target.put('binding', b.id, { ...b, demoExperiment: true })
    for (const table of ['draft', 'decision', 'event', 'receipt', 'meta', 'clock', 'model'] as const) {
      const insert = target.db.prepare('INSERT INTO ' + table + ' (scope,id,data) VALUES (?,?,?)')
      for (const row of s.db.prepare('SELECT scope,id,data FROM ' + table).iterate()) {
        if (table === 'clock' && row.scope === '') continue
        insert.run(row.scope, row.id, row.data)
      }
    }
    target.log('V3.6 影子学习示例 · 合成用户，未真实发送', b.id)
    return b.id
  } finally {
    s.db.close()
  }
}
