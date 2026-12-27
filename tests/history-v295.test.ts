import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  day,
  hour,
  v295Defaults,
  v280Defaults,
  type Binding,
  type Decision,
  type Policy,
} from '../lib/domain'
import { importReconciliations } from '../lib/reconciliation-v295'
import { trainingHistory250 } from '../lib/history-v250'
import { corrections } from '../lib/ledger-v295'
import { importFutureNets } from '../lib/learning'
import { payment, policy, setup, start } from './payment-fixture'

function campaign(id: string, intelligent = true, donorId?: string): Policy {
  const p = policy('contextual')
  return {
    ...p,
    id,
    property: 'route_' + id,
    population: id + '_R01',
    validHours: 8760,
    actions: p.actions.filter((a) => ['email', 'no_action'].includes(a.id)),
    features: p.features.filter((f) => ['segment', 'email_allowed'].includes(f.name)),
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 5 }],
      payGuard: { referenceBps: 1000, maxDropBps: 100 },
      uplift: {
        exploreBps: 10000,
        minSamples: 2,
        v250: { ...(intelligent ? v295Defaults : v280Defaults), donorId },
      },
    },
  }
}

function label(d: Decision, futureNetCents: number | null) {
  return {
    bindingId: d.binding,
    decisionId: d.id,
    from: d.end,
    through: d.at + 90 * day,
    futureNetCents,
  }
}

function seed(f: ReturnType<typeof setup>, b: Binding, reverse = false) {
  const events = []
  for (let i = 0; i < 8; i++) {
    const key = b.config.id + i
    f.decide(b, key + 'e', 'email')
    f.decide(b, key + 'c', 'no_action')
    events.push(payment(key + (reverse ? 'c' : 'e'), key + 'p', 800, (f.s.now() - start) / hour + 1))
  }
  return events
}

const expense = (b: Binding, eventId: string, refundCents: number, revision = 1) => ({
  sourceId: b.config.source,
  eventId,
  revision,
  refundCents,
  fulfillmentCents: 20,
  otherCents: 10,
})

test('V2.9.5 matches transferable evidence by cell, resolves stale conflicts and withdraws revised orders', (t) => {
  const f = setup(t)
  const { s, launch, time, feedback } = f
  const old = launch(campaign('old', false))
  const lost = seed(f, old, true)
  time(7)
  feedback(old, 'oldHistory', lost)
  time(145 * 24)
  const recent = launch(campaign('recent', false))
  const won = seed(f, recent)
  time(145 * 24 + 7)
  feedback(recent, 'recentHistory', won)
  const fresh = launch(campaign('fresh'))
  const status = () => s.model(fresh.id).history250!
  assert.deepEqual(status().autoSources, ['recent'])
  assert.deepEqual(status().rejectedSources, ['old'])
  assert.equal(status().donorN, 16)
  // Late refunds revoke the accepted winner, never unfreeze its discarded rival.
  importReconciliations(
    s,
    won.map((e) => expense(recent, e.event_id, 800)),
  )
  assert.equal(status().donorN, 0)
  assert.deepEqual(status().autoSources, [])
  assert.ok(status().rejectedSources?.includes('recent'))
  importReconciliations(
    s,
    won.map((e) => expense(recent, e.event_id, 0, 2)),
  )
  assert.equal(status().donorN, 16)
})

test('V2.9.5 equal evidence abstains unless a compatible source is explicitly selected', (t) => {
  const f = setup(t)
  const { s, launch, time, feedback } = f
  const a = launch(campaign('donorA', false)),
    b = launch(campaign('donorB', false))
  const first = seed(f, a),
    second = seed(f, b, true)
  time(7)
  feedback(a, 'seed1', first)
  feedback(b, 'seed2', second)
  const fresh = launch(campaign('fresh'))
  assert.equal(s.model(fresh.id).history250!.donorN, 0)
  const manual = launch(campaign('manual', true, a.config.id))
  assert.equal(s.model(manual.id).history250!.donorN, 16)
})

test('V2.9.5 short-window revisions replace deductions atomically and preserve original labels', (t) => {
  const { s, time, launch, decide, feedback, read } = setup(t)
  const b = launch(campaign('short'))
  decide(b, 'a')
  decide(b, 'b')
  decide(b, 'c', 'no_action')
  decide(b, 'd', 'no_action')
  time(7)
  feedback(b, 'payment', [payment('a', 'purchaseA', 800), payment('b', 'purchaseB', 800)])
  const model = () => s.model(b.id)
  const treated = () => Object.values(model().uplift!)[0].email.value!.short.treated!
  const before = read(b, 'a')
  assert.ok(Math.abs(treated().net - 795) < 1e-8)
  const item = expense(b, 'purchaseA', 200)
  assert.equal(importReconciliations(s, [item]).updated, 1)
  assert.equal(model().history250!.reconciledN, 1)
  assert.equal(model().history250!.deductedCents, 230)
  assert.ok(Math.abs(treated().net - 680) < 1e-8)
  assert.equal(treated().pay, 1)
  const revision = model().id
  assert.equal(importReconciliations(s, [item]).duplicate, 1)
  assert.equal(model().id, revision)
  assert.throws(() => importReconciliations(s, [{ ...item, refundCents: 201 }]))
  assert.throws(() =>
    importReconciliations(s, [expense(b, 'purchaseA', 600, 2), expense(b, 'purchaseB', 801)]),
  )
  assert.throws(() => importReconciliations(s, [expense(b, 'missing', 0)]))
  assert.equal(model().id, revision)
  assert.equal(importReconciliations(s, [expense(b, 'purchaseA', 600, 2)]).updated, 1)
  assert.equal(importReconciliations(s, [item]).stale, 1)
  assert.equal(model().history250!.deductedCents, 630)
  assert.ok(Math.abs(treated().net - 480) < 1e-8)
  assert.deepEqual(read(b, 'a'), before)
  assert.equal(corrections(s, b.config, start + hour).event('purchaseA'), 0)
})

test('V2.9.5 independent 30 and 90 day maturity avoids repeated billing and respects manual overrides', (t) => {
  const { s, time, launch, decide, feedback } = setup(t)
  const b = launch(campaign('long'))
  const d = decide(b, 'a'),
    c = decide(b, 'b', 'no_action')
  const history = () => trainingHistory250(s, [b], s.all('decision', b.id), new Map(), s.now())!
  time(7)
  feedback(b, 'initial', [payment('a', 'early', 400)])
  time(30 * 24)
  feedback(b, 'earlyFollow', [{ ...payment('a', 'p1', 500, 29 * 24), coupon_cost_cents: 20 }])
  importReconciliations(s, [expense(b, 'early', 50), expense(b, 'p1', 50)])
  assert.equal(history().thirty.get(d.id), 400)
  assert.equal(history().thirty.get(c.id), 0)
  assert.equal(history().future.size, 0)
  time(91 * 24)
  feedback(b, 'lateFollow', [payment('a', 'p2', 600, 30 * 24), payment('a', 'outside', 1500, 90 * 24)])
  importReconciliations(s, [expense(b, 'p2', 120), expense(b, 'p1', 100, 2)])
  assert.equal(history().thirty.get(d.id), 350)
  assert.equal(history().future.get(d.id), 800)
  assert.equal(history().future.get(c.id), 0)
  importFutureNets(s, [label(d, 900), label(c, 0)])
  assert.equal(history().future.get(d.id), 900)
  assert.equal(history().thirty.size, 0)
  importFutureNets(s, [label(c, null)])
  assert.equal(history().future.size, 0)
  assert.equal(history().thirty.size, 0)
})
