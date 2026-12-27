// Fixed randomized history for the attribution audit, then a disjoint
// policy test. Only event time, receipts and optional source references
// cross the boundary into the two in-memory workspaces.
import assert from 'node:assert/strict'
import {
  day,
  hour,
  initialWindow,
  schema,
  template,
  v251Defaults,
  v262Defaults,
  v265Defaults,
  v280Defaults,
  v295Defaults,
  v299Defaults,
  type Binding,
  type Decision,
  type Policy,
} from '../lib/domain'
import { choose, random } from '../lib/engine'
import { recordExecution } from '../lib/execution'
import { ingest, settle } from '../lib/feedback'
import { summarizeTouches, touchReader } from '../lib/multitouch'
import { costFor, pricing } from '../lib/profit'
import { Store } from '../lib/store'
import { pace } from './pay-comparison'

const channels = ['sms', 'email', 'push'] as const
type Channel = (typeof channels)[number]
type Action = Channel | 'no_action'
const arms: Action[] = [...channels, 'no_action']
const windows = { sms: 24, email: 72, push: 6, no_action: 72 }
const now = Date.UTC(2026, 8, 1)
const iso = (at: number) => new Date(at).toISOString()

function policy(integrated: boolean): Policy {
  return schema.parse({
    ...template,
    hours: 24,
    event: 'payment',
    features: [{ name: 'member', type: 'bool', max: 1, values: [], required: true }],
    actions: arms.map((id) => ({
      id,
      name: id,
      condition: '',
      ...(integrated && {
        attributionHours: windows[id],
        attributionFrom: id === 'no_action' ? 'decision' : 'delivered',
      }),
    })),
    ...(integrated && { multiTouch: { lookbackHours: 168 } }),
    revenue: {
      capCents: 5000,
      costs: [
        { action: 'sms', smsCents: 20 },
        { action: 'email', channelCents: 5 },
        { action: 'push', channelCents: 1 },
      ],
      payGuard: {
        referenceBps: 1600,
        maxDropBps: 100,
        autoCorrect: true,
        maxCorrectionLossBps: 2000,
        adaptiveCorrectionLimit: true,
      },
      uplift: {
        exploreBps: 200,
        minSamples: 60,
        v250: integrated ? v262Defaults : v251Defaults,
      },
    },
  })
}

// The response times have long tails independent of configured windows.
// At most one order per player. A spontaneous order or a response to an
// earlier campaign can appear in the current window without being caused by it.
const deliveryFailure = { sms: 0.08, email: 0.14, push: 0.26 }
const medianHours = { sms: 5, email: 21, push: 1.7 }
const response = { sms: 0.15, email: 0.245, push: 0.195 }
const amount = { sms: 1450, email: 1680, push: 1380 }
export function person(rng: () => number) {
  const index = Math.floor(3 * rng())
  return {
    member: rng() < 0.45,
    prior: rng() < 0.48 ? channels[index] : undefined,
    age: rng() < 0.55 ? 4 : 20,
    failure: rng(),
    lag: rng(),
    organic: rng(),
    priorOrder: rng(),
    currentOrder: rng(),
    time: rng(),
    linked: rng() < 0.55,
    seed: Math.floor(rng() * 2 ** 32),
    assignment: arms[Math.floor(rng() * arms.length)],
  }
}
type Person = ReturnType<typeof person>
function outcome(u: Person, arm: Action) {
  const failed = arm !== 'no_action' && u.failure < deliveryFailure[arm]
  const lag = arm === 'no_action' || failed ? 0 : u.lag < 0.7 ? 0.25 : 4 + (u.lag - 0.7) * 60
  const delay = (id: Channel) => Math.min(168, -Math.log2(1 - u.time) * medianHours[id])
  // Organic and earlier-channel purchases are common to all potential arms.
  const order =
    u.organic < (u.member ? 0.11 : 0.06)
      ? { source: 'organic', cents: 1430, hours: u.time * 48 }
      : u.prior && u.priorOrder < 0.105
        ? { source: 'prior', cents: amount[u.prior], hours: delay(u.prior) }
        : arm !== 'no_action' && !failed && u.currentOrder < response[arm] * (u.prior === arm ? 0.2 : 1)
          ? { source: 'current', cents: amount[arm], hours: lag + delay(arm) }
          : undefined
  return { failed, lag, order }
}
function binding(s: Store, id: string, config: Policy, start = now - 2 * day) {
  const b: Binding = {
    id,
    config,
    version: 1,
    revision: 1,
    start,
    end: now + 90 * day,
    paused: false,
  }
  s.put('binding', id, b)
  return b
}
function auditCell() {
  return { n: 0, actual: 0, predicted: 0, tp: 0 }
}
function stats(c: ReturnType<typeof auditCell>) {
  return {
    ...c,
    accuracy: c.n ? (c.n - c.actual - c.predicted + 2 * c.tp) / c.n : null,
    precision: c.predicted ? c.tp / c.predicted : null,
    recall: c.actual ? c.tp / c.actual : null,
    f1: c.actual + c.predicted ? (2 * c.tp) / (c.actual + c.predicted) : null,
  }
}
export function replay(
  integrated: boolean,
  history: Person[],
  test: Person[],
  calibration: Person[] = [],
  adaptive = false,
  samePrice = false,
  intelligent = false,
  balanced = false,
  latest = false,
) {
  const s = new Store('simulation', ':memory:')
  try {
    const original = policy(integrated)
    if (adaptive)
      original.revenue!.uplift!.v250 = latest
        ? v299Defaults
        : balanced
          ? v295Defaults
          : intelligent
            ? v280Defaults
            : v265Defaults
    const p = schema.parse(original)
    const price = (cents: number) => (samePrice ? 1500 : cents)
    const prior = binding(
      s,
      'prior',
      schema.parse({
        ...p,
        id: 'prior',
        run: 'R00',
        property: 'earlier_path',
        revenue: { capCents: 5000 },
      }),
    )
    const warmAt = now - 14 * day
    const current = binding(s, 'current', p, calibration.length ? warmAt : prior.start)
    const testAt = now + 10 * day
    const truth = new Set<string>()
    let failures = 0,
      delayed = 0,
      repeats = 0,
      cross = 0,
      linked = 0
    function settleBatch(people: Person[], warmup: boolean) {
      const assigned = warmup ? warmAt : now
      const read = touchReader(s, p, assigned)
      const events = []
      const prefix = warmup ? 'cal' : ''
      for (const [i, u] of people.entries()) {
        const player = prefix + 'p' + i
        const { failed, lag, order } = outcome(u, u.assignment)
        const write = (b: Binding, action: Action, at: number, failed: boolean, lag: number) => {
          const id = prefix + b.id + i
          const d: Decision = {
            id,
            player,
            binding: b.id,
            at,
            accepted: at,
            ...initialWindow(b.config, action, at),
            write: 'accepted',
            attempts: 1,
            route: b.config.run + '|' + action,
            rewards: [],
            eval: {
              action,
              features: { member: u.member },
              x: [],
              model: 'random-history',
              scores: arms.map((id) => ({ id, mean: null, draw: 0 })),
              excluded: {},
              ...(b === current && {
                touch: read(player),
                uplift: {
                  action,
                  candidates: arms,
                  probability: 1 / arms.length,
                  exploring: true,
                  actualExploreRate: 1,
                },
              }),
            },
          }
          if (action !== 'no_action') {
            const stamp = at + Math.round(lag * hour)
            // Both versions receive terminal failures. Only the integrated
            // policy anchors its window to actual delivery.
            recordExecution(d, b, {
              delivery: failed ? 'failed' : 'delivered',
              at: stamp,
              received: stamp,
            })
          }
          s.put('decision', player, d, b.id)
        }
        if (u.prior) write(prior, u.prior, assigned - u.age * hour, false, 0)
        write(current, u.assignment, assigned, failed, lag)
        if (!warmup) {
          failures += Number(failed)
          delayed += Number(lag >= 4)
          if (u.prior && u.assignment !== 'no_action') {
            if (u.prior === u.assignment) repeats++
            else cross++
          }
        }
        if (order) {
          const source = order.source === 'organic' ? undefined : prefix + order.source + i
          if (!warmup && source) truth.add(source)
          if (!warmup && source && u.linked) linked++
          events.push({
            event_id: prefix + 'e' + i,
            player_key: player,
            event_name: p.event,
            occurred_at: iso(assigned + Math.round(order.hours * hour)),
            amount_cents: price(order.cents),
            ...(source && u.linked && { decision_id: source }),
          })
        }
        if (i % 32 === 0) pace()
      }
      const end = warmup ? prior.start : testAt
      s.put('clock', 'time', end)
      const receipt = ingest(s, {
        source_id: p.source,
        population_id: p.population,
        batch_id: prefix + 'history',
        event_name: p.event,
        coverage_start: iso(warmup ? warmAt : prior.start),
        coverage_end: iso(end),
        events,
        is_complete: true,
      })
      assert.deepEqual(receipt.errors, [])
      assert.equal(receipt.accepted, events.length)
      pace()
      settle(s)
      pace()
      return events.length
    }
    if (calibration.length) settleBatch(calibration, true)
    const orders = settleBatch(history, false)
    const model = s.model(current.id)
    assert.ok(model.n > 0 && model.uplift)
    if (integrated) assert.ok(model.reliability)
    const cells = { sms: auditCell(), email: auditCell(), push: auditCell(), all: auditCell() }
    const credited = new Set<string>()
    const windows: Record<string, number> = {}
    const screened = {
      ...(intelligent && { ambiguousTiming: 0 }),
      organic: 0,
      late: 0,
      financialCents: 0,
      orders: 0,
    }
    for (const b of [prior, current]) {
      for (const d of s.all('decision', b.id)) {
        if (d.player.startsWith('cal')) continue
        screened.financialCents += d.revenue?.amountCents ?? 0
        screened.orders += d.revenue?.eventIds.length ?? 0
        if (d.creditAudit) {
          if (intelligent)
            screened.ambiguousTiming =
              (screened.ambiguousTiming ?? 0) + (d.creditAudit.ambiguousTiming ?? 0)
          windows[d.eval.action] = d.creditAudit.windowHours
          for (const w of d.creditAudit.withheld) {
            assert.ok(d.revenue?.eventIds.includes(w.event))
            screened[w.reason]++
          }
        }
        if (b === current && integrated)
          assert.equal(d.eval.touch?.count, Number(!!history[Number(d.player.slice(1))].prior))
        if (d.event) {
          assert.ok(!credited.has(d.event))
          credited.add(d.event)
        }
        if (d.eval.action === 'no_action') continue
        assert.ok(!d.event || d.delivery !== 'failed')
        // Strict owner identity: a repeat on the same channel credited to
        // the wrong decision incurs both a false positive and a missed owner.
        for (const c of [cells[d.eval.action as Channel], cells.all]) {
          c.n++
          c.actual += Number(truth.has(d.id))
          c.predicted += Number(!!d.event)
          c.tp += Number(!!d.event && truth.has(d.id))
        }
      }
      pace()
    }
    assert.equal(cells.all.actual, truth.size)
    let paid = 0,
      net = 0
    const selected = { sms: 0, email: 0, push: 0, no_action: 0 }
    for (const [i, u] of test.entries()) {
      const touch = p.multiTouch
        ? summarizeTouches(
            testAt,
            p.multiTouch.lookbackHours,
            u.prior ? [{ at: testAt - u.age * hour, channel: u.prior, responded: false }] : [],
          )
        : undefined
      const e = choose(p, { member: u.member }, model, u.seed, undefined, touch, testAt)
      const action = e.action as Action
      assert.ok(arms.includes(action) && e.uplift && e.uplift.probability > 0)
      selected[action]++
      const { failed, order } = outcome(u, action)
      paid += Number(!!order)
      // All purchases in the same ten-day horizon, including unattributed
      // purchases. Earlier treatment costs are already sunk for both arms.
      net +=
        (order ? price(order.cents) : 0) -
        costFor(pricing(p, action), Number(!failed), Number(!!order)).totalCents
      if (i % 32 === 0) pace()
    }
    pace()
    return {
      byChannel: {
        sms: stats(cells.sms),
        email: stats(cells.email),
        push: stats(cells.push),
        all: stats(cells.all),
      },
      paid,
      net,
      selected,
      samples: model.n,
      ...(calibration.length && { windows, screened }),
      evidence: { failures, delayed, repeats, cross, linked, events: orders },
    }
  } finally {
    s.db.close()
  }
}

export function runAttribution(seed: number, pilot = false) {
  const historyRng = random(seed),
    testRng = random(seed ^ 0x6392ab5)
  const size = pilot ? 320 : 3200,
    testSize = pilot ? 400 : 4000
  const history = Array.from({ length: size }, () => person(historyRng))
  const test = Array.from({ length: testSize }, () => person(testRng))
  const v251 = replay(false, history, test)
  const v262 = replay(true, history, test)
  assert.deepEqual(v251.evidence, v262.evidence)
  for (const channel of channels) {
    assert.equal(v251.byChannel[channel].n, v262.byChannel[channel].n)
    assert.equal(v251.byChannel[channel].actual, v262.byChannel[channel].actual)
  }
  return { seed, size, testSize, v251, v262 }
}
