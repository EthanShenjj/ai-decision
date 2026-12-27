// Run this same file on both revisions. No application database, API calls or real events.
import assert from 'node:assert/strict'
import { example, hour, type Model, type Policy } from '../lib/domain'
import { choose, random } from '../lib/engine'
import { ingest, settle } from '../lib/feedback'
import { flowPolicy } from '../lib/flow-0683'
import { journeyPolicy, routeValue } from '../lib/paths'
import { publish, save } from '../lib/service'
import { Store } from '../lib/store'
import profiles from '../examples/coffeebar-0683-profiles.json'

const scenarios = ['amount', 'orders', 'progress', 'neutral', 'round', 'forced', 'drift'] as const
type Scenario = (typeof scenarios)[number]
const firstSeed = Number(process.argv[2] ?? 20261225),
  repeats = 10,
  testSize = 5000
assert.ok(Number.isSafeInteger(firstSeed) && firstSeed >= 0 && firstSeed <= 2 ** 32 - repeats)
const amounts = profiles.map((r) => r.total_paid_cents)
const low = Math.log1p(Math.min(...amounts)),
  high = Math.log1p(Math.max(...amounts))
const iso = (at: number) => new Date(at).toISOString()
function run(scenario: Scenario, seed: number) {
  const db = new Store('simulation', ':memory:')
  const rng = random(seed)
  const draw = () => Math.floor(rng() * 2 ** 32)
  const repeated = scenario === 'round' || scenario === 'drift'
  const global = repeated || scenario === 'forced'
  const policy: Policy = global ? journeyPolicy('thompson') : flowPolicy('R01')
  const cold = { id: 'M000', params: {} }
  const eligible = example(policy)
  function subject(forced = false, secondRound = false) {
    if (global) {
      const row = forced
        ? { webhook_allowed: false, email_allowed: false, in_app_allowed: false }
        : eligible
      if (forced) return { row, rates: [0, 0, 0, 0.6] }
      // Stress case: identical task definition but user preferences reverse.
      const reversed = scenario === 'drift' && secondRound
      return { row, rates: reversed ? [0.1, 0.12, 0.22, 0.06] : [0.1, 0.22, 0.12, 0.06] }
    }
    const u = rng(),
      progress = 5 + Math.floor(92 * rng()),
      orders = 1 + Math.floor(26 * rng())
    const row = {
      ...eligible,
      logins_30d: 0,
      member_progress: progress,
      order_count: orders,
      total_paid_cents: Math.round(Math.expm1(low + u * (high - low))),
    }
    const z =
      scenario === 'orders' ? (orders - 1) / 25 : scenario === 'progress' ? (progress - 5) / 91 : u
    return {
      row,
      rates:
        scenario === 'neutral'
          ? [0.12, 0.12, 0.12, 0.12]
          : [0.1, 0.24 - 0.16 * z, 0.08 + 0.16 * z, 0.06],
    }
  }
  function batch(run: string, size: number): Model {
    const p = { ...policy, run }
    const draft = save(db, p, db.get('draft', p.id)?.revision ?? 0)
    const b = publish(db, p.id, draft.revision, eligible)
    const at = db.now(),
      end = at + hour * p.hours
    const events = []
    // Fixed, symmetric cold-start draws generate the same logged actions in both
    // versions. Only the outcome for the chosen action is observable in training.
    for (let i = 0; i < size; i++) {
      const player = run + 'p' + i
      const { row, rates } = subject(scenario === 'forced' && i % 4 === 0, run === 'R02')
      const ev = choose(p, row, cold, draw())
      db.put(
        'decision',
        player,
        {
          id: 'D' + player,
          player,
          binding: b.id,
          at,
          end,
          eval: ev,
          write: 'accepted',
          attempts: 1,
          accepted: at,
          route: routeValue(p, ev.action),
          gaps: [[at, end]],
          rewards: [],
        },
        b.id,
      )
      if (rng() < rates[p.actions.findIndex((a) => a.id === ev.action)]) {
        events.push({
          event_id: 'E' + player,
          player_key: player,
          event_name: p.event,
          occurred_at: iso(at + hour),
        })
      }
    }
    db.put('clock', 'time', end)
    const receipt = ingest(db, {
      batch_id: run,
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      coverage_start: iso(at),
      coverage_end: iso(end),
      is_complete: true,
      events,
    })
    assert.deepEqual(receipt.errors, [])
    assert.equal(settle(db), size)
    return db.model(b.id)
  }
  try {
    db.put('clock', 'time', Date.UTC(2026, 0, 1))
    const first = db.tx(() => batch('R01', 4000))
    const model = repeated ? db.tx(() => batch('R02', 40)) : first
    let expected = 0
    for (let i = 0; i < testSize; i++) {
      const { row, rates } = subject(false, repeated)
      const ev = choose(policy, row, model, draw())
      expected += rates[policy.actions.findIndex((a) => a.id === ev.action)]
    }
    return { samples: model.n, expectedPct: Number(((100 * expected) / testSize).toFixed(5)) }
  } finally {
    db.db.close()
  }
}
const results = scenarios.map((scenario) => {
  const trials = Array.from({ length: repeats }, (_, i) => run(scenario, firstSeed + i))
  const values = trials.map((t) => t.expectedPct)
  assert.ok(trials.every((t) => t.samples === trials[0].samples))
  return {
    scenario,
    samples: trials[0].samples,
    meanPct: Number((values.reduce((s, v) => s + v, 0) / repeats).toFixed(4)),
    values,
  }
})
console.log(JSON.stringify({ source: 'synthetic-only', firstSeed, repeats, testSize, results }, null, 2))
