import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { example, hour, type Policy, type Binding } from '../lib/domain'
import { choose } from '../lib/engine'
import { importExecutions } from '../lib/execution'
import { ingest, settle } from '../lib/feedback'
import { touchReader } from '../lib/multitouch'
import { journeyPolicy } from '../lib/paths'
import { finish, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
export const start = Date.UTC(2026, 6, 1)
const iso = (h: number) => new Date(start + h * hour).toISOString()
export function policy(algorithm: 'contextual' | 'thompson' = 'thompson'): Policy {
  return { ...journeyPolicy(algorithm), event: 'purchase', hours: 6, revenue: { capCents: 10000 } }
}
export function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const time = (h: number) => s.put('clock', 'time', start + h * hour)
  time(0)
  const launch = (p = policy()) =>
    publish(s, p.id, save(s, p, s.get('draft', p.id)?.revision ?? 0).revision, example(p))
  function decide(b: Binding, player: string, action = 'email') {
    const p = b.config,
      row = { ...example(p), player_key: player, amount_cents: 999999 }
    const touch = touchReader(s, p, s.now())(player)
    const model = s.model(b.id)
    let seed = 0
    while (seed < 2000 && choose(p, row, model, seed, undefined, touch).action !== action) seed++
    assert.ok(seed < 2000)
    const job = prepare(s, b.id, { params: { run_id: p.run }, custom_params: row }, 1, 'req', false, {
      simulationSeed: seed,
    })
    finish(s, job, 'accepted')
    assert.equal(job.item.error, undefined)
    return job.d!
  }
  const read = (b: Binding, player: string) => s.get('decision', player, b.id)!
  const send = (b: Binding, player: string, h: number, delivery = 'delivered') =>
    s.tx(() =>
      importExecutions(s, b, [
        {
          player_key: player,
          receipt_id: player + delivery,
          delivery,
          occurred_at: iso(h),
        },
      ]),
    )
  function feedback(b: Binding, batch_id: string, events: unknown[], is_complete = true) {
    const p = b.config
    return s.tx(() => {
      const receipt = ingest(s, {
        binding_id: b.id,
        source_id: p.source,
        population_id: p.population,
        batch_id,
        event_name: p.event,
        coverage_start: iso(0),
        coverage_end: new Date(s.now()).toISOString(),
        is_complete,
        events,
      })
      settle(s)
      return receipt
    })
  }
  return { s, time, launch, decide, read, send, feedback }
}
export function payment(
  player_key: string,
  event_id: string,
  amount_cents?: unknown,
  h = 1,
  decision_id?: string,
) {
  return { player_key, event_id, event_name: 'purchase', occurred_at: iso(h), amount_cents, decision_id }
}
