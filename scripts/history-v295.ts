import assert from 'node:assert/strict'
import {
  day,
  initialWindow,
  schema,
  v295Defaults,
  v280Defaults,
  type Binding,
  type Decision,
  type PayPlan,
  type Policy,
} from '../lib/domain'
import { random } from '../lib/engine'
import { ingest } from '../lib/feedback'
import { freezeDonor, trainingHistory250 } from '../lib/history-v250'
import { fitDecisions } from '../lib/learning'
import { costFor, pricing } from '../lib/profit'
import { importReconciliations } from '../lib/reconciliation-v295'
import { Store } from '../lib/store'
import { pace } from './pay-comparison'
import { causalReplay, policies, start, type Member } from './value-trial'

const arms = ['sms', 'email', 'no_action'] as const
type Action = (typeof arms)[number]
type Scene =
  'cold' | 'conflict' | 'negative' | 'unmatched' | 'tie' | 'cost' | 'long' | 'delayed' | 'aligned'
type Joint = NonNullable<NonNullable<Policy['revenue']>['uplift']>['v250']
const valueScene = (scene: Scene) => scene === 'long' || scene === 'delayed' || scene === 'aligned'
const features = { allowed: true, intent: 50, member: false }
const iso = (t: number) => new Date(t).toISOString()

function binding(id: string, at: number, limit?: number): Binding {
  const base = policies('stable').v250
  base.revenue!.uplift!.v250 =
    limit != null ? { ...v295Defaults, shortLossBps: limit, thirtyLossBps: limit } : v280Defaults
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
    const repeat = valueScene(scene) && (scene === 'aligned' ? sms : email)
    const by30 = early < (repeat && scene !== 'delayed' ? 0.35 : 0.15) ? 1450 : 0
    const by90 = late < (repeat ? (scene === 'delayed' ? 0.6 : 0.4) : 0.1) ? 1450 : 0
    return {
      gross,
      costs,
      net: gross - costs.totalCents - (scene === 'cost' && sms && gross ? 1300 : 0),
      by30,
      by90,
    }
  }
}

// Balanced randomized source logs with stratified draws. Only the single
// observed action and its settled reward enter the decision table. Delayed
// payments go through normal event ingestion, never directly into the fit.
function history(s: Store, b: Binding, scene: Scene, seed: number, reversed = false) {
  const rng = random(seed)
  const sample = economics(b.config, scene, reversed)
  const mature = valueScene(scene)
  const size = mature ? 160 : 80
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
            netCents: o.gross - o.costs.totalCents,
            ...(scene === 'cost' && o.gross && { eventIds: [id + '_order'] }),
            model: 'settled',
          },
        ],
        eval: {
          action,
          features: scene === 'unmatched' ? { ...features, member: true } : features,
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
      if (scene === 'cost' && o.gross) {
        events.push({
          player_key: player,
          event_name: b.config.event,
          event_id: id + '_order',
          amount_cents: o.gross,
          occurred_at: iso(b.start + day / 2),
        })
      }
      if (mature) {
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
  if (mature || scene === 'cost') {
    const receipt = ingest(s, {
      binding_id: b.id,
      source_id: b.config.source,
      population_id: b.config.population,
      batch_id: 'followups',
      event_name: b.config.event,
      coverage_start: iso(mature ? b.start + day : b.start),
      coverage_end: iso(mature ? b.start + 90 * day : b.start + day),
      is_complete: true,
      events,
    })
    assert.deepEqual(receipt.errors, [])
    if (scene === 'cost') {
      const costs = events
        .filter((e) => e.amount_cents === 1800)
        .map((e) => ({
          sourceId: b.config.source,
          eventId: e.event_id,
          revision: 1,
          refundCents: 1000,
          fulfillmentCents: 300,
          otherCents: 0,
        }))
      const receipt = importReconciliations(s, costs)
      assert.equal(receipt.updated, costs.length)
      assert.equal(importReconciliations(s, costs).duplicate, costs.length)
    }
  }
  return rows
}

export function trial(scene: Scene, seed: number, limits: number[], candidate?: Joint) {
  const s = new Store('simulation', ':memory:')
  try {
    s.put('clock', 'time', start)
    const mature = valueScene(scene)
    const at = mature ? start - 91 * day : scene === 'cost' ? start - 2 * day : start
    const rounds = new Map<string, Decision[]>()
    if (!mature && scene !== 'cost') {
      const names = scene === 'negative' ? ['sourceA', 'sourceB', 'sourceC'] : ['sourceA', 'sourceB']
      for (const [i, id] of names.entries()) {
        const old = (scene === 'conflict' || scene === 'negative') && i > 0
        const b = binding(id, at - (old ? 145 : 7) * day)
        rounds.set(id, history(s, b, scene, seed + i, old || (scene === 'tie' && i === 1)))
      }
    }
    const base = binding('target', at)
    const rows = mature || scene === 'cost' ? history(s, base, scene, seed) : []
    rounds.set(base.id, rows)
    const diagnostics: Pick<PayPlan, 'valueGuard'> = {}
    const evaluate = (target: Binding, recordPlan = false) => {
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
        thirtyN: status.thirtyN ?? 0,
        reconciledN: status.reconciledN ?? 0,
        deductedCents: status.deductedCents ?? 0,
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
        const e = replay(m, i % 500 === 0)
        if (recordPlan && i === 0) diagnostics.valueGuard = e.payPlan?.valueGuard
        const a = e.action as Action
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
    const v280 = evaluate(base)
    const v295: Record<string, typeof v280> = {}
    for (const loss of limits) {
      const result = evaluate(binding('target', at, loss))
      v295[String(loss)] = result
      if (mature) {
        assert.equal(result.automaticN, rows.length)
        assert.equal(result.thirtyN, rows.length)
      }
      if (scene === 'cost') assert.equal(result.deductedCents, 32 * 1300)
      if (scene === 'cold') assert.equal(result.sources.length, 2)
      if (scene === 'conflict' || scene === 'negative') assert.deepEqual(result.sources, ['sourceA'])
      if (scene === 'tie') assert.equal(result.donorN, 0)
      if (scene === 'unmatched') assert.equal(result.sms + result.email, v280.sms + v280.email)
    }
    if (!candidate) return { seed, v280, v295 }
    const next = binding('target', at)
    next.config.revenue!.uplift!.v250 = candidate
    next.config = schema.parse(next.config)
    const outcome = evaluate(next, true)
    return { seed, v280, v295, candidate: outcome, guard: diagnostics.valueGuard }
  } finally {
    s.db.close()
    pace()
  }
}

export function runHistory(seed: number) {
  const compare = (scene: Scene) => {
    const { v280, v295 } = trial(scene, seed, [1000])
    return { v280, v295: v295['1000'] }
  }
  return {
    seed,
    cold: compare('cold'),
    conflict: compare('conflict'),
    negative: compare('negative'),
    unmatched: compare('unmatched'),
    tie: compare('tie'),
    cost: compare('cost'),
  }
}
export function runValue(seed: number, delayed = false) {
  return trial(delayed ? 'delayed' : 'long', seed, [0, 500, 1000, 1500, 2000])
}
