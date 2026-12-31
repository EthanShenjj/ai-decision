import { check, day, example, hour, type Policy } from './domain'
import { random } from './engine'
import { ingest, settle } from './feedback'
import { journeyPolicy } from './paths'
import { prepare, finish, publish, save } from './service'
import { Store, uid } from './store'

// Generate the whole example with an isolated clock. Only copy this experiment's
// rows back, so running the example cannot age or settle an existing campaign.
export function demoExperiment(s: Store) {
  check(s.env === 'simulation', 'SIMULATION_ONLY', '', 403)
  const existing = s.all('binding').find((b) => b.demoExperiment && !b.config.experiment?.confirmation)
  if (existing) return existing.id
  const demo = new Store('simulation', ':memory:')
  try {
    const id = uid('expDemo')
    const p: Policy = {
      ...journeyPolicy('contextual'),
      id,
      property: 'ai_' + id,
      source: id,
      population: id,
      name: '三组实验示例 · 会员复购',
      event: 'purchase',
      validHours: 144,
      experiment: { ai: 40, manual: 40, holdout: 20, priority: ['email', 'in_app'] },
      revenue: {
        capCents: 5000,
        costs: [
          { action: 'email', channelCents: 2, couponCents: 300 },
          { action: 'in_app', channelCents: 1 },
          { action: 'webhook', channelCents: 5 },
        ],
      },
    }
    const start = s.now() - 6 * day
    demo.put('clock', 'time', start)
    const draft = save(demo, p, 0)
    const b = publish(demo, id, draft.revision, example(p))
    const rng = random(307)
    const sample = example(p)
    for (let round = 0; round < 6; round++) {
      const at = demo.now()
      const events = []
      for (let i = 0; i < 120; i++) {
        const player = id + '_' + round + '_' + i
        const segment = i % 2 ? 'A' : 'B'
        const job = prepare(
          demo,
          b.id,
          {
            params: { run_id: p.run },
            custom_params: { ...sample, player_key: player, segment },
          },
          i + 1,
          'sample_' + round,
          false,
          { simulationSeed: Math.floor(rng() * 2 ** 32) },
        )
        check(job.d && !job.item.error, 'EXPERIMENT_DEMO_ERROR')
        finish(demo, job, 'accepted')
        // Simulate response to the selected action only, independently of group.
        const action = job.d.eval.action
        const best = segment === 'A' ? 'webhook' : 'in_app'
        const rate = action === best ? 0.4 : action === 'email' ? 0.21 : 0.12
        if (rng() < rate)
          events.push({
            event_id: 'pay_' + player,
            event_name: p.event,
            player_key: player,
            occurred_at: new Date(at + hour).toISOString(),
            amount_cents: 1500 + Math.floor(rng() * 25) * 100,
          })
      }
      demo.put('clock', 'time', at + day)
      ingest(demo, {
        source_id: id,
        population_id: id,
        event_name: p.event,
        batch_id: 'day_' + round,
        coverage_start: new Date(at).toISOString(),
        coverage_end: new Date(at + day).toISOString(),
        is_complete: true,
        events,
      })
      settle(demo)
    }
    s.put('draft', id, draft)
    s.put('binding', b.id, { ...b, demoExperiment: true })
    for (const d of demo.all('decision', b.id)) s.put('decision', d.player, d, b.id)
    for (const r of demo.all('request_item', b.id)) s.put('request_item', r.id, r, b.id)
    for (const m of demo.all('model', b.id)) s.put('model', m.id, m, b.id)
    for (const e of demo.all('event', id)) s.put('event', e.event_id, e, id)
    for (const r of demo.all('receipt', id)) s.put('receipt', r.batch_id, r, id)
    s.log('自动实验示例 · 6 批合成数据，仅用于演示', b.id)
    return b.id
  } finally {
    demo.db.close()
  }
}
