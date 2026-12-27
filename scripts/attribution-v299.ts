// Disjoint people in each phase. Reuse the same random draws in the two
// price scenarios so that price is the only experimental intervention.
import assert from 'node:assert/strict'
import { random } from '../lib/engine'
import { person, replay } from './attribution-v262'

export function runAttribution(
  seed: number,
  pilot = false,
  samePrice = false,
  archived?: ReturnType<typeof replay>,
) {
  const calibrationSize = pilot ? 1200 : 4800
  const size = pilot ? 320 : 3200
  const testSize = pilot ? 400 : 4000
  const prior = random(seed ^ 0x37a944a5)
  const calibration = Array.from({ length: calibrationSize }, () => ({
    ...person(prior),
    prior: undefined,
  }))
  const draw = random(seed)
  const history = Array.from({ length: size }, () => person(draw))
  const held = random(seed ^ 0x6392ab5)
  const test = Array.from({ length: testSize }, () => person(held))
  const v295 = archived ?? replay(true, history, test, calibration, true, samePrice, true, true)
  const v299 = replay(true, history, test, calibration, true, samePrice, true, true, true)
  assert.deepEqual(v295.evidence, v299.evidence)
  assert.equal(v295.screened!.financialCents, v299.screened!.financialCents)
  assert.equal(v295.screened!.orders, v299.screened!.orders)
  for (const ch of ['sms', 'email', 'push'] as const) {
    assert.equal(v295.byChannel[ch].n, v299.byChannel[ch].n)
    assert.equal(v295.byChannel[ch].actual, v299.byChannel[ch].actual)
  }
  assert.equal(
    v295.byChannel.all.predicted - v299.byChannel.all.predicted,
    v299.screened!.organic + v299.screened!.late - v295.screened!.organic - v295.screened!.late,
  )
  return { seed, calibrationSize, size, testSize, samePrice, v295, v299 }
}
