import { confirmationCoffeebarExperiment } from './coffeebar-v310'
import { check, day, hour, example } from './domain'
import { random } from './engine'
import { financeControl, importFinance, type FinanceStatementInput } from './experiment-finance'
import { ingest } from './feedback'
import { importHermes } from './hermes-reconciliation'
import { finish, prepare, publish, save } from './service'
import { Store } from './store'

// This is an accounting fixture. It exercises the same three independent
// input channels as a real confirmation without replaying any personal data.
export function confirmationDemo(target: Store) {
  check(target.env === 'simulation', 'SIMULATION_ONLY', '', 403)
  const prior = target
    .all('binding')
    .find(
      (b) =>
        b.demoExperiment && b.config.experiment?.confirmation && !b.config.experiment.adaptiveLearning,
    )
  if (prior) return prior.id
  const s = new Store('simulation', ':memory:')
  try {
    const p = confirmationCoffeebarExperiment('DEMO_V350')
    p.id = 'financeDemo350'
    p.source = 'demo350'
    p.population = 'demo350'
    p.property = 'ai_demo350'
    p.validHours = 168
    p.name = '三组财务对账 · 合成示例'
    p.experiment!.economics = { sendCostCents: 5, aiCostCents: 3 }
    p.experiment!.confirmation = {
      mode: 'commercial',
      baselineReference: '模拟人工规则 normal',
      holdoutBaselinePercent: 0.5,
      refundHours: 24,
      commercial: {
        manualMarginCents: 0,
        holdoutMarginCents: 0,
        sdCents: 150,
        manualGapCents: 80,
        holdoutGapCents: 80,
      },
    }
    const start = target.now() - 10 * day
    s.put('clock', 'time', start)
    const draft = save(s, p, 0)
    const initial = publish(s, p.id, draft.revision, example(p))
    // A fixed fixture ID makes the internal probe draws reproducible too.
    const b = { ...initial, id: 'B350DEMO000000001' }
    check(!target.get('binding', b.id), 'EXPERIMENT_DEMO_CONFLICT')
    s.db.prepare('UPDATE binding SET id=?,data=? WHERE id=?').run(b.id, JSON.stringify(b), initial.id)
    const iso = (t: number) => new Date(start + t * hour).toISOString()
    const randomDraw = random(350)
    const receipts = [],
      rows: FinanceStatementInput[] = [],
      events = []
    for (let i = 0; i < 1000; i++) {
      const player = 'demo350_' + i
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: {
            ...example(p),
            player_key: player,
            login_count_30d: 2 + (i % 4),
            menu_allowed: true,
            member_allowed: true,
            cart_allowed: true,
          },
        },
        i + 1,
        'demo350',
      )
      const d = job.d
      check(d?.eval.arm && !job.item.error, 'EXPERIMENT_DEMO_ERROR')
      finish(s, job, 'accepted')
      const a = d.eval.action,
        send = a !== 'no_action'
      const failed = send && i % 47 === 0
      if (send)
        receipts.push({
          receipt_id: 'sent_' + i,
          decision_id: d.id,
          player_key: player,
          run_id: p.run,
          action_id: a,
          route: d.route,
          message_id: 'msg_' + i,
          flow_uuid: 'demo350',
          node_id: 'node_' + a,
          delivery: failed ? 'failed' : 'sent',
          occurred_at: iso(0.01),
        })
      if (randomDraw() < (send && !failed ? 0.38 : 0.25))
        events.push({
          event_id: 'login_' + i,
          player_key: player,
          event_name: p.event,
          occurred_at: iso(2),
        })
      const paid = randomDraw() < (send && !failed ? 0.24 : 0.16)
      const refunds =
        i % 9 === 0 ? [{ refund_id: 'refund_' + i, occurred_at: iso(76), amount_cents: 100 }] : []
      rows.push({
        decision_id: d.id,
        player_key: player,
        revision: 1,
        cost_cents: paid ? 10 : 0,
        orders: paid
          ? [{ order_id: 'order_' + i, paid_at: iso(1), amount_cents: 250 + 50 * (i % 4), refunds }]
          : [],
      })
    }
    s.put('clock', 'time', target.now())
    const login = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      batch_id: 'demo350',
      coverage_start: iso(0),
      coverage_end: iso(72),
      is_complete: true,
      events,
    })
    check(!login.errors.length, 'EXPERIMENT_DEMO_ERROR')
    check(
      !importHermes(s, b, { receipts, complete_through: iso(96) }).anomalies,
      'EXPERIMENT_DEMO_ERROR',
    )
    const result = importFinance(s, b, {
      run_id: p.run,
      source_id: p.source,
      batch_id: 'demo350',
      operator: 'simulation',
      reason: '模拟账目',
      currency: 'CNY',
      complete_through: iso(96),
      rows,
      control: financeControl(rows),
    })
    check(result.status === 'accepted', 'EXPERIMENT_DEMO_ERROR')
    check(
      !target.get('draft', p.id) &&
        !target
          .all('binding')
          .some((x) => x.config.source === p.source || x.config.property === p.property),
      'EXPERIMENT_DEMO_CONFLICT',
    )
    // The fixture owns all copied namespaces. An existing workspace's clock,
    // activation history and feedback cannot be updated by running a demo.
    target.put('binding', b.id, { ...b, demoExperiment: true })
    for (const table of ['draft', 'decision', 'event', 'receipt', 'meta', 'clock', 'model'] as const) {
      const insert = target.db.prepare('INSERT INTO ' + table + ' (scope,id,data) VALUES (?,?,?)')
      for (const row of s.db.prepare('SELECT scope,id,data FROM ' + table).iterate()) {
        if (table === 'clock' && row.scope === '') continue
        insert.run(row.scope, row.id, row.data)
      }
    }
    target.log('V3.5 财务示例 · 全部为合成数据，无真实触达', b.id)
    return b.id
  } finally {
    s.db.close()
  }
}
