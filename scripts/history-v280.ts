import assert from 'node:assert/strict'
import {
  day,
  initialWindow,
  schema,
  v265Defaults,
  v280Defaults,
  type Binding,
  type Decision,
  type Policy,
} from '../lib/domain'
import { random } from '../lib/engine'
import { ingest } from '../lib/feedback'
import { freezeDonor, trainingHistory250 } from '../lib/history-v250'
import { fitDecisions } from '../lib/learning'
import { costFor, pricing } from '../lib/profit'
import { Store } from '../lib/store'
import { pace } from './pay-comparison'
import { causalReplay, policies, start, type Member } from './value-trial'

const arms = ['sms', 'email', 'no_action'] as const
type Action = (typeof arms)[number]
type Scene = 'cold' | 'conflict' | 'long'
const features = { allowed: true, intent: 50, member: false }
const iso = (t: number) => new Date(t).toISOString()

function binding(id: string, at: number, intelligent: boolean): Binding {
  const base = policies('stable').v250
  base.revenue!.uplift!.v250 = intelligent ? v280Defaults : v265Defaults
  base.revenue!.uplift!.minSamples = 30
  const config = schema.parse({ ...base, id, population: id + '_R01', property: 'path_' + id })
  return {
    config,
    id,
    start: at,
    version: 1,
    revision: 1,
    end: start + 10 * day,
    paused: false,
  }
}

// Two follow-up purchases, at 20 and 60 days. Different treatment effects
// only in the long-value trial. The same prices apply in both policy arms.
function economics(p: Policy, scene: Scene, reversed = false) {
  const price = new Map(arms.map((a) => [a, pricing(p, a)]))
  return (a: Action, first: number, early: number, late: number) => {
    const sms = a === 'sms'
    const email = a === 'email'
    const rate = a === 'no_action' ? 0.1 : sms !== reversed ? 0.4 : 0.225
    const gross = first < rate ? (sms ? 1800 : email ? 1600 : 1500) : 0
    const costs = costFor(price.get(a)!, 1, Number(gross > 0))
    const repeat = scene === 'long' && email
    const by30 = early < (repeat ? 0.35 : 0.15) ? 1450 : 0
    const by90 = late < (repeat ? 0.4 : 0.1) ? 1450 : 0
    return { gross, costs, net: gross - costs.totalCents, by30, by90 }
  }
}

// Balanced randomized source logs with stratified draws. Only the single
// observed action and its settled reward enter the decision table. Delayed
// payments go through normal event ingestion, never directly into the fit.
function history(s: Store, b: Binding, scene: Scene, seed: number, reversed = false) {
  const rng = random(seed)
  const sample = economics(b.config, scene, reversed)
  const size = scene === 'long' ? 160 : 80
  const rows: Decision[] = []
  const events = []
  s.put('binding', b.id, b)
  function shuffled<T>(values: T[]) {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[values[i], values[j]] = [values[j], values[i]]
    }
    return values
  }
  const draws = () => shuffled(Array.from({ length: size }, (_, i) => (i + rng()) / size))
  const people = shuffled(Array.from({ length: size * arms.length }, (_, i) => b.id + '_' + i))
  for (const action of arms) {
    const first = draws(),
      early = draws(),
      late = draws()
    for (let i = 0; i < size; i++) {
      const player = people.pop()!
      const id = 'd_' + player
      const o = sample(action, first[i], early[i], late[i])
      const d: Decision = {
        id,
        player,
        binding: b.id,
        at: b.start,
        accepted: b.start,
        ...initialWindow(b.config, action, b.start),
        write: 'accepted',
        attempts: 1,
        route: b.config.run + '|' + action,
        rewards: [
          {
            at: b.start + day,
            value: o.gross / b.config.revenue!.capCents,
            amountCents: o.gross,
            costs: o.costs,
            netCents: o.net,
            model: 'settled',
          },
        ],
        eval: {
          action,
          features,
          x: [],
          model: 'random-history',
          scores: arms.map((id) => ({ id, mean: null, draw: 0 })),
          excluded: {},
          uplift: {
            action,
            candidates: [...arms],
            probability: 1 / arms.length,
            exploring: true,
            actualExploreRate: 1,
          },
        },
        gaps: [],
      }
      rows.push(d)
      s.put('decision', player, d, b.id)
      if (scene === 'long') {
        for (const age of [20, 60]) {
          if (!(age === 20 ? o.by30 : o.by90)) continue
          events.push({
            player_key: player,
            event_name: b.config.event,
            event_id: id + '_' + age,
            amount_cents: 1500,
            coupon_cost_cents: 50,
            occurred_at: iso(b.start + age * day),
          })
        }
      }
      if (i % 32 === 0) pace()
    }
  }
  if (scene === 'long') {
    const receipt = ingest(s, {
      binding_id: b.id,
      source_id: b.config.source,
      population_id: b.config.population,
      batch_id: 'followups',
      event_name: b.config.event,
      coverage_start: iso(b.start + day),
      coverage_end: iso(b.start + 90 * day),
      is_complete: true,
      events,
    })
    assert.deepEqual(receipt.errors, [])
  }
  return rows
}

function trial(scene: Scene, seed: number) {
  const s = new Store('simulation', ':memory:')
  try {
    s.put('clock', 'time', start)
    const at = scene === 'long' ? start - 91 * day : start
    const rounds = new Map<string, Decision[]>()
    if (scene !== 'long') {
      for (const [i, id] of ['sourceA', 'sourceB'].entries()) {
        const b = binding(id, at - 7 * day, false)
        rounds.set(id, history(s, b, scene, seed + i, scene === 'conflict' && i === 1))
      }
    }
    const base = binding('target', at, false)
    const rows = scene === 'long' ? history(s, base, scene, seed) : []
    rounds.set(base.id, rows)
    const evaluate = (target: Binding) => {
      freezeDonor(s, target, [])
      s.put('binding', target.id, target)
      const extra = trainingHistory250(s, [target], rows, rounds, start)!
      const { status } = extra
      const p = target.config
      const snapshot = { id: 'fixed', ...fitDecisions(p, rows, undefined, undefined, undefined, extra) }
      const replay = causalReplay(p, snapshot, start)
      const rng = random(seed + 200)
      const outcome = economics(p, scene)
      const result = {
        n: 2000,
        paid: 0,
        net: 0,
        net30: 0,
        net90: 0,
        sms: 0,
        email: 0,
        no_action: 0,
        donorN: status.donorN,
        automaticN: status.automaticN ?? 0,
        sources: status.autoSources ?? [],
        rejected: status.rejectedSources ?? [],
      }
      pace()
      for (let i = 0; i < result.n; i++) {
        const m: Member = {
          features,
          segment: 'all',
          key: 'same',
          facts: {},
          ids: [...arms],
          seed: Math.floor(rng() * 2 ** 32),
        }
        const a = replay(m, i % 500 === 0).action as Action
        const value = outcome(a, rng(), rng(), rng())
        result[a]++
        result.paid += Number(value.gross > 0)
        result.net += value.net
        result.net30 += value.net + value.by30
        result.net90 += value.net + value.by30 + value.by90
        if (i % 128 === 0) pace()
      }
      return result
    }
    const v265 = evaluate(base)
    const v280 = evaluate(binding('target', at, true))
    assert.equal(v265.donorN + v265.automaticN, 0)
    if (scene === 'long') assert.equal(v280.automaticN, rows.length)
    if (scene === 'cold') assert.equal(v280.sources.length, 2)
    if (scene === 'conflict') {
      assert.equal(v280.donorN, 0)
      assert.equal(v280.rejected.length, 2)
    }
    return { v265, v280 }
  } finally {
    s.db.close()
    pace()
  }
}

export function runHistory(seed: number) {
  return {
    seed,
    cold: trial('cold', seed),
    conflict: trial('conflict', seed),
    long: trial('long', seed),
  }
}
