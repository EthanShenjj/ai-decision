import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, example, v250Defaults, type Decision, type Policy } from '../lib/domain'
import { choose } from '../lib/engine'
import { importFutureNets, previewLearning, refreshLearning } from '../lib/learning'
import { publish, save } from '../lib/service'
import { payment, policy, setup } from './payment-fixture'

function campaign(id: string, donorId?: string): Policy {
  const p = policy('contextual')
  return {
    ...p,
    id,
    run: 'R01',
    property: 'route_' + id,
    population: id + '_R01',
    validHours: 8760,
    actions: p.actions.filter((a) => a.id === 'email' || a.id === 'no_action'),
    features: p.features.filter((f) => f.name === 'segment' || f.name === 'email_allowed'),
    revenue: {
      capCents: 10000,
      costs: [{ action: 'email', channelCents: 5 }],
      payGuard: { referenceBps: 1000, maxDropBps: 100 },
      uplift: { exploreBps: 10000, minSamples: 2, v250: { ...v250Defaults, donorId } },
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

test('V2.5 late net import validates complete windows atomically and rebuilds descendants without resettling', (t) => {
  const { s, time, launch, decide, read, feedback } = setup(t)
  const p = campaign('returning')
  p.revenue!.uplift!.minSamples = 1
  const b = launch(p)
  const a = decide(b, 'alice', 'email')
  const c = decide(b, 'bob', 'no_action')
  time(7)
  feedback(b, 'short', [payment('alice', 'sale', 300)])
  const original = read(b, 'alice')
  const next = launch({ ...p, run: 'R02' })
  const previous = s.model(next.id)
  const future = () =>
    choose(next.config, example(next.config), s.model(next.id), 7).scores.find((x) => x.id === 'email')
      ?.uplift?.v250?.futureCents
  assert.equal(previous.inherited, 2)
  const rows = [label(a, -125), label(c, 0)]
  assert.throws(() => importFutureNets(s, rows), /FUTURE_NOT_MATURE/)
  time(90 * 24)
  assert.throws(() => importFutureNets(s, [rows[0], rows[0]]), /FUTURE_DUPLICATE/)
  assert.throws(
    () => importFutureNets(s, [rows[0], { ...rows[1], from: c.at }]),
    /FUTURE_WINDOW_INVALID/,
  )
  assert.throws(
    () => importFutureNets(s, [{ ...rows[0], bindingId: next.id }]),
    /FUTURE_DECISION_INVALID/,
  )
  assert.deepEqual(importFutureNets(s, rows), { updated: 2, bindings: 1 })
  const current = s.model(next.id)
  assert.equal(future(), -125)
  assert.notEqual(current.id, previous.id)
  assert.equal(current.history250?.maturedN, 2)
  assert.equal(current.n, previous.n)
  assert.deepEqual(current.manifest, previous.manifest)
  assert.deepEqual(importFutureNets(s, rows), { updated: 0, bindings: 0 })
  assert.equal(s.model(next.id).id, current.id)
  importFutureNets(s, [label(a, 1)])
  assert.equal(future(), 1)
  assert.notEqual(s.model(next.id).history250?.signature, current.history250?.signature)
  importFutureNets(s, [label(c, null)])
  assert.equal(s.model(next.id).history250?.maturedN, 0)
  assert.equal(future(), null)
  importFutureNets(s, [label(c, 0)])
  assert.equal(future(), 1)
  assert.deepEqual(read(b, 'alice'), original)
})

test('V2.5 incomplete assignment days are withheld even when both arms have sufficient labeled cases', (t) => {
  const { s, time, launch, decide, feedback } = setup(t)
  const b = launch(campaign('partial'))
  const rows = []
  for (let i = 0; i < 2; i++) {
    rows.push(label(decide(b, 'paid' + i, 'email'), 300))
    rows.push(label(decide(b, 'organic' + i, 'no_action'), 40))
  }
  const missing = decide(b, 'nonpayer', 'email')
  time(7)
  feedback(b, 'short', [])
  time(90 * 24)
  importFutureNets(s, rows)
  assert.equal(s.model(b.id).history250?.maturedN, 0)
  importFutureNets(s, [label(missing, 0)])
  assert.equal(s.model(b.id).history250?.maturedN, 5)
})

test('V2.5 censored or overlapping users never become 90-day training examples', (t) => {
  const { s, time, launch, decide, feedback } = setup(t)
  const p = campaign('repeat')
  const a = launch(p)
  const first = decide(a, 'visitor')
  time(7)
  feedback(a, 'settled', [])
  const second = decide(launch({ ...p, run: 'R02' }), 'visitor', 'no_action')
  time(91 * 24)
  assert.throws(() => importFutureNets(s, [label(first, 750)]), /FUTURE_OVERLAP/)
  assert.throws(() => importFutureNets(s, [label(second, 0)]), /FUTURE_NOT_TRAINABLE/)
  assert.equal(s.model(a.id).history250?.maturedN, 0)
})

test('V2.5 reuses a compatible V2.1 donor on first publication, freezes membership and respects resets', (t) => {
  const { s, time, launch, decide, feedback, read } = setup(t)
  const p = campaign('source')
  delete p.revenue!.uplift!.v250
  const source = launch(p)
  const member = decide(source, 'historical', 'email')
  const control = decide(source, 'control', 'no_action')
  time(7)
  feedback(source, 'settled', [payment('historical', 'prior', 1000)])
  const q = campaign('fresh', p.id)
  q.revenue!.uplift!.minSamples = 1
  const fresh = launch(q)
  const m = s.model(fresh.id)
  assert.equal(m.history250?.donorId, p.id)
  assert.equal(m.history250?.donorN, 2)
  assert.equal(m.n, 0)
  assert.equal(m.inherited, 0)
  assert.deepEqual(m.manifest, [])
  assert.ok(m.uplift)
  const email = choose(q, example(q), m, 12).scores.find((x) => x.id === 'email')
  assert.equal(email?.uplift?.v250?.donorWeight, 1)
  assert.equal(email?.uplift?.v250?.shortCents, 995)
  assert.equal(JSON.stringify(m).includes('historical'), false)
  const clone = launch(campaign('another', q.id))
  assert.equal(s.model(clone.id).history250?.donorN ?? 0, 0)
  const incompatible = campaign('different', p.id)
  incompatible.revenue!.costs![0].channelCents = 10
  assert.equal(s.model(launch(incompatible).id).history250?.donorN ?? 0, 0)
  const other = launch({ ...campaign('outside', p.id), source: 'different_source' })
  assert.equal(s.model(other.id).history250?.donorN ?? 0, 0)

  time(24)
  decide(source, 'late')
  time(31)
  feedback(source, 'late', [])
  assert.equal(s.model(fresh.id).history250?.donorN, 2)
  const disputed = read(source, 'historical')
  s.put('decision', disputed.player, { ...disputed, conflict: true }, source.id)
  refreshLearning(s, source)
  assert.equal(s.model(fresh.id).history250?.donorN, 1)
  s.put('decision', disputed.player, disputed, source.id)
  refreshLearning(s, source)
  assert.equal(s.model(fresh.id).history250?.donorN, 2)
  const continuation = launch({ ...q, run: 'R02' })
  assert.equal(s.model(continuation.id).history250?.donorN, 2)
  const { config, revision } = save(s, { ...q, run: 'R03' }, 2)
  const reset = publish(s, q.id, revision, example(config), {
    action: 'reset',
    reason: 'test',
    token: previewLearning(s, config).token,
  })
  assert.equal(s.model(reset.id).history250?.donorN ?? 0, 0)
  time(90 * 24)
  importFutureNets(s, [label(member, 1000), label(control, 0)])
  assert.equal(s.model(fresh.id).history250?.donorMaturedN, 0)
  const matured = launch(campaign('matured', p.id))
  assert.equal(s.model(matured.id).history250?.donorMaturedN, 2)
  time(180 * 24)
  refreshLearning(s, matured)
  assert.equal(s.model(matured.id).history250?.donorN, 0)
})
