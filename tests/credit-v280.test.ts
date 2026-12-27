import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { creditFilter } from '../lib/credit-v265'
import { hour, schema, v265Defaults, v280Defaults } from '../lib/domain'
import { trainable } from '../lib/history'
import { summarizeTouches, touchReader } from '../lib/multitouch'
import { financials } from '../lib/profit'
import { payment, policy, setup, start } from './payment-fixture'

function calibrated(t: TestContext) {
  const env = setup(t)
  const { s, time, launch, decide, send, feedback, read } = env
  const p = policy('contextual')
  p.multiTouch = { lookbackHours: 168 }
  for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 5, couponCents: 10 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: v280Defaults },
  }
  const b = launch(schema.parse(p))
  decide(b, 'e', 'email')
  decide(b, 'c', 'no_action')
  send(b, 'e', 0)
  const events = []
  for (const group of ['e', 'c']) {
    const row = read(b, group)
    for (let i = 0; i < 64; i++) {
      const player = group + i
      const id = 'decision' + player
      s.put('decision', player, { ...row, id, player }, b.id)
      if (group === 'e' && i < 40)
        events.push(payment(player, 'p' + player, 400, i < 24 ? 0.25 : i < 36 ? 0.75 : 4.25, id))
      if (group === 'c' && i < 24) events.push(payment(player, 'p' + player, 400, 2.25))
    }
  }
  time(8)
  assert.deepEqual(feedback(b, 'calibration', events).errors, [])
  return { ...env, b }
}

test('V2.8.0 compares shared-price orders on the correct clocks and preserves the full bill', (t) => {
  const { b, s, time, decide, send, feedback, read } = calibrated(t)
  time(48)
  for (const player of ['natural', 'delayed', 'regular', 'direct', 'mixed', 'other']) decide(b, player)
  decide(b, 'control', 'no_action')
  time(49)
  for (const player of ['natural', 'direct', 'mixed', 'other']) send(b, player, 48)
  for (const player of ['delayed', 'regular']) send(b, player, 49)
  time(56)
  const events = [
    payment('natural', 'background', 400, 50.25),
    payment('delayed', 'shifted', 400, 50.25),
    payment('regular', 'normal', 400, 51.25),
    payment('direct', 'linked', 400, 50.25, read(b, 'direct').id),
    payment('mixed', 'first', 400, 48.25),
    payment('mixed', 'second', 400, 50.25, read(b, 'mixed').id),
    payment('other', 'different', 401, 50.25),
    payment('control', 'holdout', 400, 50.25),
  ]
  assert.deepEqual(feedback(b, 'payments', events).errors, [])
  const row = read(b, 'natural')
  assert.equal(row.creditAudit?.windowHours, 6)
  assert.equal(row.creditAudit?.ambiguousTiming, 1)
  assert.equal(row.event, undefined)
  assert.equal(row.attribution?.method, 'unresolved')
  assert.equal(financials(b.config, row).netCents, 385)
  assert.ok(trainable(row))
  assert.equal(touchReader(s, b.config, s.now())('natural')?.channels.email.responses, 0)
  assert.equal(read(b, 'delayed').creditAudit?.ambiguousTiming, 1)
  assert.equal(read(b, 'regular').event, 'normal')
  assert.equal(read(b, 'direct').event, 'linked')
  assert.equal(read(b, 'mixed').event, 'second')
  assert.deepEqual(read(b, 'mixed').revenue?.eventIds, ['first', 'second'])
  assert.equal(read(b, 'mixed').revenue?.amountCents, 800)
  assert.equal(read(b, 'other').event, 'different')
  assert.equal(read(b, 'control').event, 'holdout')
  assert.equal(read(b, 'control').creditAudit, undefined)
  assert.equal(feedback(b, 'again', events).duplicate, events.length)
  assert.deepEqual(read(b, 'natural'), row)
  assert.equal(read(b, 'mixed').rewards.length, 1)
})

test('V2.8.0 requires mature same-price support and uses only prior unanswered channel overlap', (t) => {
  const { b, s, read } = calibrated(t)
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
  function evaluate(
    lag: number,
    channel = 'email',
    age = 0.5,
    responded = false,
    history = events,
    intelligent = true,
  ) {
    const p = structuredClone(b.config)
    if (!intelligent) p.revenue!.uplift!.v250 = v265Defaults
    const touch = summarizeTouches(at, 168, [{ at: at - age * hour, channel, responded }])
    const order = {
      ...events[0],
      event_id: 'current',
      player_key: d.player,
      decision_id: undefined,
      occurred_at: at + lag * hour,
    }
    return creditFilter([{ b, rows }], () => history)!({ ...d, eval: { ...d.eval, touch } }, p, [order])
  }
  assert.equal(evaluate(0.25)?.ambiguousTiming, 1)
  assert.deepEqual(evaluate(0.25, 'sms')?.withheld, [])
  assert.deepEqual(evaluate(0.25, 'email', 7)?.withheld, [])
  assert.deepEqual(evaluate(0.25, 'email', 0.5, true)?.withheld, [])
  const late = events.map((e) => (e.decision_id ? e : { ...e, received: at + hour }))
  // Only 41 holdouts remain eligible, below the V2.6.5 floor of 60.
  assert.equal(evaluate(2.25, 'sms', 0.5, false, late), undefined)
  // Removing five late receipts keeps 60 holdouts but only 19 same-price buyers.
  const sparse = events.map((e) => (/^c[0-4]$/.test(e.player_key) ? { ...e, received: at + hour } : e))
  assert.deepEqual(evaluate(2.25, 'sms', 0.5, false, sparse)?.withheld, [])
  assert.deepEqual(evaluate(2.25, 'sms', 0.5, false, events, false)?.withheld, [])
})
