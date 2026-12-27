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
  const v265 = archived ?? replay(true, history, test, calibration, true, samePrice)
  const v280 = replay(true, history, test, calibration, true, samePrice, true)
  assert.deepEqual(v265.evidence, v280.evidence)
  assert.equal(v265.screened!.financialCents, v280.screened!.financialCents)
  assert.equal(v265.screened!.orders, v280.screened!.orders)
  for (const ch of ['sms', 'email', 'push'] as const) {
    assert.equal(v265.byChannel[ch].n, v280.byChannel[ch].n)
    assert.equal(v265.byChannel[ch].actual, v280.byChannel[ch].actual)
  }
  if (samePrice) assert.equal(v265.screened!.organic, 0)
  assert.equal(
    v265.byChannel.all.predicted - v280.byChannel.all.predicted,
    v280.screened!.organic + v280.screened!.late - v265.screened!.organic - v265.screened!.late,
  )
  return { seed, calibrationSize, size, testSize, samePrice, v265, v280 }
}
