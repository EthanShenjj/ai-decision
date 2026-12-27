// Disjoint people in each phase. Reuse the same random draws in the two
// price scenarios so that price is the only experimental intervention.
import assert from 'node:assert/strict'
import { random } from '../lib/engine'
import { person, replay } from './attribution-v262'

export function runAttribution(seed: number, pilot = false, samePrice = false) {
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
  const v262 = replay(true, history, test, calibration, false, samePrice)
  const v265 = replay(true, history, test, calibration, true, samePrice)
  assert.deepEqual(v262.evidence, v265.evidence)
  assert.equal(v262.screened!.financialCents, v265.screened!.financialCents)
  assert.equal(v262.screened!.orders, v265.screened!.orders)
  for (const ch of ['sms', 'email', 'push'] as const) {
    assert.equal(v262.byChannel[ch].n, v265.byChannel[ch].n)
    assert.equal(v262.byChannel[ch].actual, v265.byChannel[ch].actual)
  }
  if (samePrice) assert.equal(v265.screened!.organic, 0)
  assert.equal(
    v262.byChannel.all.predicted - v265.byChannel.all.predicted,
    v265.screened!.organic + v265.screened!.late,
  )
  return { seed, calibrationSize, size, testSize, samePrice, v262, v265 }
}
