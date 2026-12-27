import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateEvidence } from '../lib/segment-gate'
import type { Score } from '../lib/domain'

const base: Score = { id: 'no_action', netCents: 1000, draw: 0, mean: 0.1 }
const other: Score = { ...base, id: 'email' }
function check(secondFeature: string, secondSlope: number, gain: number, split = 0) {
  const evidence = gateEvidence()
  for (const fold of [true, false]) {
    const effect = {
      feature: fold ? 'clicks' : secondFeature,
      slope: fold ? 25 : secondSlope,
      center: 5,
      scale: 2,
      low: 0,
      high: 10,
      variance: 1,
    }
    const shift = gain + (fold ? split : -split)
    for (let i = 0; i < 200; i++) {
      const arm = i % 2 === 0 ? other : base
      const observed = 1000 + (arm === other ? shift + (i % 4 === 0 ? 100 : -100) : 0)
      evidence.observe(fold, 1, arm.id, 0.5, observed, base, other, { email: { individual: [effect] } })
    }
  }
  return evidence.decide(100)
}

test('replicated response can support a positive but noisy validation gain', () => {
  const gate = check('clicks', 25, 2)
  assert.equal(gate.enabled, true)
  assert.deepEqual(gate.replicated, { action: 'email', feature: 'clicks' })
  assert.equal(gate.gainCents, 2)
  assert.ok(gate.lowerCents! < 0)
  assert.equal(check('clicks', 25, 50).replicated, undefined)
})
test('replication cannot override nonpositive pooled gain, strong harm, or a sign or feature mismatch', () => {
  for (const result of [
    check('views', 25, 2),
    check('clicks', -25, 2),
    check('clicks', 25, 0),
    check('clicks', 25, -2),
    check('clicks', 25, 2, 65),
  ]) {
    assert.equal(result.enabled, false)
    assert.equal(result.replicated, undefined)
  }
})
