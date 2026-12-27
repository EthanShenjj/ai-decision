import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { hour, schema, v262Defaults, v265Defaults } from '../lib/domain'
import { creditFilter } from '../lib/credit-v265'
import { trainable } from '../lib/history'
import { resolveTouch, touchReader } from '../lib/multitouch'
import { financials } from '../lib/profit'
import { payment, policy, setup, start } from './payment-fixture'

test('V2.6.5 checks supplied references even with a single decision-time window', () => {
  const p = policy('contextual')
  p.revenue!.uplift = { exploreBps: 500, minSamples: 60, v250: v265Defaults }
  const d = { id: 'a', write: 'accepted' as const, at: start, end: start + 6 * hour }
  const one = [{ d, p, action: 'email' }]
  assert.equal(resolveTouch(one, 'a').method, 'direct')
  assert.equal(resolveTouch(one, 'other').method, 'unresolved')
  assert.equal(resolveTouch(one).method, 'unique')
  p.revenue!.uplift.v250 = v262Defaults
  assert.equal(resolveTouch(one, 'other').method, 'unique')
})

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
    uplift: { exploreBps: 10000, minSamples: 1, v250: v265Defaults },
  }
  const b = launch(schema.parse(p))
  decide(b, 'e', 'email')
  decide(b, 'c', 'no_action')
  send(b, 'e', 0)
  const events = []
  // Duplicate the two randomization snapshots with independent identities.
  for (const group of ['e', 'c']) {
    const row = read(b, group)
    for (let i = 0; i < 64; i++) {
      const player = group + i
      const id = 'decision' + player
      s.put('decision', player, { ...row, id, player }, b.id)
      if (group === 'e' && i < 40) events.push(payment(player, 'p' + player, 400, 1.25, id))
      if (group === 'c' && i < 24) events.push(payment(player, 'p' + player, 990, 2))
    }
  }
  time(8)
  assert.deepEqual(feedback(b, 'calibration', events).errors, [])
  assert.equal(read(b, 'e0').creditAudit, undefined)
  return { ...env, b }
}

test('V2.6.5 keeps calibrated organic and late orders in payment accounting but not response history', (t) => {
  const { b, s, time, decide, send, feedback, read } = calibrated(t)
  time(48)
  for (const player of ['regular', 'organic', 'late', 'direct', 'multiple']) {
    decide(b, player)
    send(b, player, 48)
  }
  decide(b, 'control', 'no_action')
  time(56)
  const events = [
    payment('regular', 'prompt', 400, 49),
    payment('organic', 'subscription', 990, 49),
    payment('late', 'tail', 400, 49.5),
    payment('direct', 'linked', 990, 53, read(b, 'direct').id),
    payment('multiple', 'automated', 990, 49),
    payment('multiple', 'clicked', 400, 50, read(b, 'multiple').id),
    payment('control', 'none', 990, 53),
  ]
  assert.deepEqual(feedback(b, 'next', events).errors, [])
  const organic = read(b, 'organic')
  assert.equal(organic.event, undefined)
  assert.equal(organic.attribution?.method, 'unresolved')
  assert.equal(organic.creditAudit?.windowHours, 1.5)
  assert.equal(organic.creditAudit?.linked, 40)
  assert.deepEqual(organic.creditAudit?.withheld, [{ event: 'subscription', reason: 'organic' }])
  assert.equal(organic.end, start + 54 * hour)
  assert.equal(organic.revenue?.amountCents, 990)
  assert.equal(financials(b.config, organic).netCents, 975)
  assert.ok(trainable(organic))
  const touch = touchReader(s, b.config, s.now())
  assert.equal(touch('organic')?.channels.email.responses, 0)
  assert.equal(touch('regular')?.channels.email.responses, 1)
  assert.equal(read(b, 'regular').event, 'prompt')
  assert.equal(read(b, 'late').event, undefined)
  assert.equal(read(b, 'late').creditAudit?.withheld[0].reason, 'late')
  assert.equal(read(b, 'direct').event, 'linked')
  assert.equal(read(b, 'multiple').event, 'clicked')
  assert.equal(read(b, 'multiple').revenue?.amountCents, 1390)
  assert.equal(read(b, 'control').event, 'none')
  assert.equal(read(b, 'control').creditAudit, undefined)
  assert.equal(feedback(b, 'retry', events).duplicate, events.length)
  assert.deepEqual(read(b, 'organic'), organic)
  assert.equal(read(b, 'multiple').rewards.length, 1)
})

test('V2.6.5 calibration obeys availability, reset, local support and shared-price uncertainty', (t) => {
  const { b, s, read } = calibrated(t)
  const rows = s.all('decision', b.id)
  const trial = { ...read(b, 'e'), at: start + 48 * hour, rewards: [] }
  const events = s.all('event', b.config.source)
  const orders = [
    {
      ...events[0],
      event_id: 'fresh',
      decision_id: undefined,
      amount_cents: 990,
      occurred_at: trial.at + hour,
    },
  ]
  const followup = { ...b, id: 'next', version: 2 }
  const evaluate = (input = rows, raw = events, epoch = 1, at = trial.at) =>
    creditFilter(
      [
        { b, rows: input },
        { b: { ...followup, learningEpoch: epoch }, rows: [] },
      ],
      () => raw,
    )!(
      { ...trial, binding: 'next', at, executions: [{ at, received: at, delivery: 'delivered' }] },
      b.config,
      orders,
    )
  assert.equal(evaluate()?.withheld[0].reason, 'organic')
  // High organic volume concentrated before the candidate cutoff must
  // not suppress a delayed payment. Two tail purchases are still sparse.
  const early = events.map((e) =>
    e.decision_id ? e : { ...e, occurred_at: start + hour },
  )
  assert.equal(evaluate(rows, early)?.windowHours, 6)
  const sparse = early.map((e) =>
    ['c0', 'c1'].includes(e.player_key) ? { ...e, occurred_at: start + 2 * hour } : e,
  )
  assert.equal(evaluate(rows, sparse)?.windowHours, 6)
  assert.equal(evaluate(rows, events, 2), undefined)
  assert.equal(evaluate(rows, events, 1, start + 4 * hour), undefined)
  assert.equal(evaluate(rows.filter((d) => d.eval.action !== 'no_action')), undefined)
  assert.equal(
    evaluate(
      rows,
      events.map((e) => ({ ...e, received: trial.at + hour })),
    ),
    undefined,
  )
  assert.deepEqual(
    evaluate(
      rows,
      events.map((e) => ({ ...e, amount_cents: 990 })),
    )?.withheld,
    [],
  )
})
