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
  const v280 = archived ?? replay(true, history, test, calibration, true, samePrice, true)
  const v295 = replay(true, history, test, calibration, true, samePrice, true, true)
  assert.deepEqual(v280.evidence, v295.evidence)
  assert.equal(v280.screened!.financialCents, v295.screened!.financialCents)
  assert.equal(v280.screened!.orders, v295.screened!.orders)
  for (const ch of ['sms', 'email', 'push'] as const) {
    assert.equal(v280.byChannel[ch].n, v295.byChannel[ch].n)
    assert.equal(v280.byChannel[ch].actual, v295.byChannel[ch].actual)
  }
  if (samePrice) assert.equal(v280.screened!.organic, v280.screened!.ambiguousTiming)
  assert.equal(
    v280.byChannel.all.predicted - v295.byChannel.all.predicted,
    v295.screened!.organic + v295.screened!.late - v280.screened!.organic - v280.screened!.late,
  )
  return { seed, calibrationSize, size, testSize, samePrice, v280, v295 }
}
