import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guardScores } from '../lib/action-guard'
import type { Sample } from '../lib/continual'
import { day, type ActionHealth, type Score } from '../lib/domain'
import { locked, reviewBudget } from '../lib/resilience'
import { swiftHealth } from '../lib/swift'

const ids = ['email', 'webhook', 'no_action']
const cap = 10000
function batch(
  at: number,
  net: number,
  fold: boolean,
  count = 200,
  reviewed = false,
  edge = 1600,
): Sample {
  return {
    at: at * day,
    net,
    count,
    fold,
    log: {
      action: 'email',
      candidates: ids,
      probability: reviewed ? 0.08 : 0.9,
      exploring: reviewed,
      tracking: { state: 'off' },
      guard: {
        original: 'email',
        recommended: reviewed ? 'webhook' : 'email',
        reason: reviewed ? 'stop' : 'none',
        expensive: true,
        forecastCents: 4000,
        edgeCents: edge,
        targeted: false,
        targetRate: 0,
        ...(reviewed && { reviewed, reviewAction: 'email', reviewRate: 0.08 }),
      },
    },
  }
}
const baseline = [15, 30, 45, 60, 75].map((at, i) => batch(at, 4000, i % 2 === 0))
const single = [...baseline, batch(90, 100, false)]
const split = [...single, batch(90, 100, true)]
function evaluate(rows: Sample[], end = 90, old?: ActionHealth) {
  return swiftHealth(rows, end * day, 100, cap, old ? { email: old } : {}).email
}

test('two independent folds can confirm a large loss immediately, one fold cannot', () => {
  const held = evaluate(split)
  assert.equal(held.confirmation, 'split')
  assert.equal(held.phase, 'held')
  const pending = evaluate(single)
  assert.equal(pending.confirmation, 'pending')
  assert.equal(locked(pending), false)
  assert.equal(pending.lossLimitCents, cap * 0.0025)
  assert.ok(pending.penaltyCents <= pending.lossLimitCents!)
  assert.deepEqual(evaluate([...single, batch(91, 100, true)].reverse()), pending)
  assert.equal(locked(evaluate([...single, batch(90, 4000, true)])), false)
})

test('a later independent loss confirms a pending alarm, replays and healthy traffic do not', () => {
  const pending = JSON.parse(JSON.stringify(evaluate(single)))
  assert.equal(locked(evaluate(single, 90, pending)), false)
  const later = evaluate([...single, batch(105, 100, false)], 105, pending)
  assert.equal(later.confirmation, 'later')
  assert.equal(later.phase, 'held')
  const calm = evaluate([...single, batch(105, 4000, false)], 105, pending)
  assert.equal(locked(calm), false)
  assert.notEqual(calm.confirmation, 'pending')
})

test('pending loss limit includes the uncertainty reserve for expensive actions', () => {
  const email = evaluate(single)
  const offer: Score = {
    id: 'email',
    draw: 0.2,
    mean: 0.45,
    expectedCents: 4500,
    expectedCosts: { smsCents: 0, channelCents: 500, couponCents: 0, giftCents: 0, totalCents: 500 },
  }
  const other: Score = { id: 'webhook', draw: offer.draw - 26 / cap, mean: 0.3974 }
  const before = offer.draw
  guardScores([offer, other], { email }, cap, () => 500, true)
  assert.ok(offer.draw > other.draw)
  assert.ok(offer.draw < before)
  assert.ok((before - offer.draw) * cap <= email.lossLimitCents! + 1e-9)
})

test('strong fresh reviews can bypass gradual release without rewriting the locked snapshot', () => {
  const held = evaluate(split)
  const probes = Array.from({ length: 20 }, (_, i) => batch(105, 4800, i % 2 === 0, 1, true))
  const released = evaluate([...split, ...probes], 105, held)
  assert.equal(released.phase, 'released')
  assert.equal(released.fastRelease, true)
  assert.equal(released.penaltyCents, 0)
  assert.equal(locked(held), true)
  assert.equal(reviewBudget(ids, { email: released }, 0.01, 0.1, true), undefined)
})

test('early, stale, sparse, weak, unprofitable or ordinary feedback cannot fast-release', () => {
  const held = evaluate(split)
  for (const [end, sample] of [
    [95, batch(95, 4800, true, 20, true)],
    [115, batch(100, 4800, true, 20, true)],
    [105, batch(105, 4800, true, 9, true)],
    [105, batch(105, 200, true, 20, true)],
    [105, batch(105, 4800, true, 20, true, -1200)],
    [105, batch(105, 4800, true)],
    [105, batch(106, 4800, true, 20, true)],
  ] as const) {
    const next = evaluate([...split, sample], end, held)
    assert.notEqual(next.fastRelease, true)
    assert.ok(locked(next))
  }
})

test('accelerated reviews share the configured ceiling and retain ordinary exploration', () => {
  const email = evaluate(split)
  const health = { email }
  const old = reviewBudget(ids, health, 0.001, 0.02)!
  const next = reviewBudget(ids, health, 0.001, 0.02, true)!
  assert.ok(next.mass > old.mass)
  const both = reviewBudget(ids, { email, webhook: email }, 0.001, 0.02, true)!
  for (const plan of [next, both]) {
    assert.ok(plan.rate <= 0.02)
    assert.ok(plan.ordinary > 0)
    assert.ok(Math.abs(plan.mass + plan.ordinary - plan.rate) < 1e-10)
  }
  assert.equal(both.shares.email + both.shares.webhook, 1)
  assert.equal(reviewBudget(ids, health, 0, 0.02, true), undefined)
  assert.equal(reviewBudget(ids, health, 1, 1, true), undefined)
  assert.equal(reviewBudget(ids.slice(1), health, 0.001, 0.02, true), undefined)
})
