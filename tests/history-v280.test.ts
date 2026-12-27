import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  day,
  hour,
  v265Defaults,
  v280Defaults,
  type Binding,
  type Decision,
  type Policy,
} from '../lib/domain'
import { ingest, settle } from '../lib/feedback'
import { trainingHistory250 } from '../lib/history-v250'
import { winner } from '../lib/history-v280'
import { importFutureNets, refreshLearning } from '../lib/learning'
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
        v250: { ...(intelligent ? v280Defaults : v265Defaults), donorId },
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

test('V2.8 pools compatible sources, rechecks withdrawals and stops borrowing against local evidence', (t) => {
  const f = setup(t)
  const { s, time, launch, read, feedback } = f
  const a = launch(campaign('priorA', false))
  const b = launch(campaign('priorB', false))
  const other = campaign('expensive', false)
  other.revenue!.costs![0].channelCents = 10
  const c = launch(other)
  const rows = [a, b, c].map((x) => seed(f, x))
  time(7)
  feedback(a, 'a', rows[0])
  feedback(b, 'b', rows[1])
  feedback(c, 'c', rows[2])
  const fresh = launch(campaign('fresh'))
  const status = () => s.model(fresh.id).history250!
  assert.deepEqual(status().autoSources, ['priorA', 'priorB'])
  assert.equal(status().donorN, 32)
  assert.equal(s.model(fresh.id).n, 0)
  assert.deepEqual(s.model(fresh.id).manifest, [])
  const manual = launch(campaign('manual', true, 'priorA'))
  assert.equal(s.model(manual.id).history250?.donorN, 16)
  assert.deepEqual(s.model(manual.id).history250?.autoSources, [])
  const dispute = read(a, 'priorA0e')
  s.put('decision', dispute.player, { ...dispute, conflict: true }, a.id)
  refreshLearning(s, a)
  assert.deepEqual(status().autoSources, ['priorB'])
  assert.deepEqual(status().rejectedSources, ['priorA'])
  s.put('decision', dispute.player, dispute, a.id)
  refreshLearning(s, a)
  assert.equal(status().donorN, 32)
  const incompatible = campaign('priorA', false)
  incompatible.revenue!.costs![0].channelCents = 50
  launch({ ...incompatible, run: 'R02' })
  assert.equal(s.model(manual.id).history250?.donorN, 0)
  assert.deepEqual(status().autoSources, ['priorB'])
  const reverse = seed(f, fresh, true)
  time(14)
  feedback(fresh, 'own', reverse)
  assert.equal(status().donorN, 0)
  assert.equal(s.model(fresh.id).n, 16)
})

test('V2.8 transfer checks matched organic value when attribution windows differ', (t) => {
  const f = setup(t)
  const p = campaign('window', false)
  const b = f.launch(p)
  const orders = seed(f, b)
  f.time(7)
  f.feedback(b, 'short', orders)
  p.actions[0].attributionHours = 12
  const rows = f.s.all('decision', b.id)
  assert.equal(winner(p, rows, 8), undefined)
  for (const d of rows) if (d.eval.action === 'no_action') d.controlCents = { email: 900 }
  assert.equal(winner(p, rows, 8), 'no_action')
})

test('V2.8 tied source directions produce an empty prior', (t) => {
  const f = setup(t)
  const { s, time, launch, feedback } = f
  const a = launch(campaign('yes', false))
  const b = launch(campaign('against', false))
  const rows = [seed(f, a), seed(f, b, true)]
  time(7)
  feedback(a, 'positive', rows[0])
  feedback(b, 'negative', rows[1])
  const target = launch(campaign('newTarget'))
  const status = s.model(target.id).history250!
  assert.equal(status.donorN, 0)
  assert.deepEqual(status.rejectedSources?.sort(), ['against', 'yes'])
})

test('V2.8 delayed labels require every account and exclude the short bill and day 90', (t) => {
  const { s, time, launch, decide, feedback, read } = setup(t)
  const b = launch(campaign('retention'))
  const a = decide(b, 'payer')
  const c = decide(b, 'control', 'no_action')
  time(7)
  feedback(b, 'short', [payment(a.player, 'early', 500)])
  const previous = read(b, 'payer')
  time(91 * 24)
  feedback(
    b,
    'partial',
    [
      { ...payment(a.player, 'repeat', 800, 6), coupon_cost_cents: 40, gift_cost_cents: 20 },
      payment(a.player, 'outside', 1000, 90 * 24),
    ],
    false,
  )
  const status = () => s.model(b.id).history250!
  assert.equal(status().automaticN, 0)
  const certify = (d: Decision) => {
    const r = ingest(
      s,
      {
        binding_id: b.id,
        source_id: b.config.source,
        population_id: b.config.population,
        event_name: b.config.event,
        batch_id: 'target_' + d.player,
        coverage_start: new Date(d.end).toISOString(),
        coverage_end: new Date(d.at + 90 * day).toISOString(),
        is_complete: true,
        events: [],
      },
      d.id,
    )
    assert.equal(r.accepted, 0)
    settle(s)
  }
  certify(a)
  assert.equal(status().automaticN, 0)
  certify(c)
  assert.equal(status().automaticN, 2)
  const values = () => trainingHistory250(s, [b], s.all('decision', b.id), new Map(), s.now())!.future
  assert.equal(values().get(a.id), 740)
  assert.equal(values().get(c.id), 0)
  const old = status().signature
  feedback(b, 'late', [payment(a.player, 'missing', 60, 40 * 24)])
  assert.equal(values().get(a.id), 800)
  assert.notEqual(status().signature, old)
  assert.deepEqual(read(b, 'payer'), previous)
  importFutureNets(s, [label(c, null)])
  assert.equal(status().maturedN, 0)
  importFutureNets(s, [label(c, 0), label(a, -100)])
  assert.equal(status().automaticN, 0)
  assert.equal(values().get(a.id), -100)
  importFutureNets(s, [label(a, null)])
  assert.equal(status().maturedN, 0)
})

test('V2.8 omits overlapping users and does not invent follow-up payments', (t) => {
  const { s, time, launch, decide, feedback } = setup(t)
  const b = launch(campaign('first'))
  const a = decide(b, 'repeat')
  const c = decide(b, 'control', 'no_action')
  time(7)
  feedback(b, 'short', [])
  decide(launch(campaign('other')), a.player)
  time(90 * 24)
  feedback(b, 'late', [payment(a.player, 'lateSale', 999, 60 * 24)])
  const values = trainingHistory250(s, [b], s.all('decision', b.id), new Map(), s.now())!.future
  assert.equal(values.has(a.id), false)
  assert.equal(values.get(c.id), 0)
})
