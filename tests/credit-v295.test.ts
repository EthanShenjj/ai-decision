import assert from 'node:assert/strict'
import { test } from 'node:test'
import { creditFilter } from '../lib/credit-v265'
import { hour, schema, v280Defaults, v295Defaults } from '../lib/domain'
import { summarizeTouches } from '../lib/multitouch'
import { payment, policy, setup, start } from './payment-fixture'

test('same-price repeat screening protects explicit receipts and requires contemporaneous holdouts', (t) => {
  const { s, launch, decide, read, send, feedback, time } = setup(t)
  const p = policy('contextual')
  p.multiTouch = { lookbackHours: 168 }
  for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 5 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: v295Defaults },
  }
  const b = launch(schema.parse(p))
  decide(b, 'e', 'email')
  send(b, 'e', 0)
  decide(b, 'c', 'no_action')
  const orders = []
  for (const group of ['e', 'c']) {
    const template = read(b, group)
    for (let i = 0; i < 64; i++) {
      const player = group + i
      const id = 'test_' + player
      s.put('decision', player, { ...template, id, player }, b.id)
      if (group === 'e' && i < 40) orders.push(payment(player, player, 400, 1, id))
      if (group === 'c' && i < 24) orders.push(payment(player, player, 400, 1))
    }
  }
  time(8)
  assert.deepEqual(feedback(b, 'history', orders).errors, [])
  const at = start + 48 * hour
  const rows = s.all('decision', b.id)
  const events = s.all('event', b.config.source)
  const d = {
    ...read(b, 'e'),
    at,
    end: at + 6 * hour,
    rewards: [],
    executions: [{ at, received: at, delivery: 'delivered' as const }],
  }
  function screen(
    age: number,
    lag = 1,
    linked = false,
    balanced = true,
    responded = false,
    calibration = events,
  ) {
    const p = structuredClone(b.config)
    if (!balanced) p.revenue!.uplift!.v250 = v280Defaults
    const touch = summarizeTouches(at, 168, [{ at: at - age * hour, channel: 'email', responded }])
    const order = {
      ...events[0],
      event_id: 'purchase',
      player_key: d.player,
      decision_id: linked ? d.id : undefined,
      occurred_at: at + lag * hour,
    }
    return creditFilter([{ b, rows }], () => calibration)!({ ...d, eval: { ...d.eval, touch } }, p, [
      order,
    ])
  }
  assert.equal(screen(12)?.ambiguousTiming, 1)
  assert.deepEqual(screen(12, 1, true)?.withheld, [])
  assert.deepEqual(screen(12, 1, false, false)?.withheld, [])
  assert.deepEqual(screen(12, 1, false, true, true)?.withheld, [])
  assert.deepEqual(screen(25)?.withheld, [])
  assert.deepEqual(screen(12, 3)?.withheld, [])
  // Four spontaneous orders still occur around this payment. They are only
  // a small share of controls, while every explicit response peaks here.
  const dispersed = events.map((e) =>
    e.player_key.startsWith('c') && Number(e.player_key.slice(1)) >= 4
      ? { ...e, occurred_at: start + 4 * hour }
      : e,
  )
  assert.deepEqual(screen(12, 1, false, true, false, dispersed)?.withheld, [])
})
