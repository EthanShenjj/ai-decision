import assert from 'node:assert/strict'
import { v299Defaults } from '../lib/domain'
import { trial } from './history-v295'

// Same historical orders, users, random draws and evaluation horizons in
// all three arms. Test orders are generated only after the policy is frozen.
function compare(seed: number, scene: 'long' | 'delayed' | 'aligned') {
  const result = trial(scene, seed, [1000], v299Defaults)
  const v280 = result.v280
  const v295 = result.v295['1000']
  const v299 = result.candidate
  const guard = result.guard
  assert.ok(v299)
  assert.ok(guard?.horizonBalance)
  assert.ok(guard.ninetyPlanned! + 1e-7 >= guard.ninetyReference! * 0.95)
  assert.equal(v299.n, v295.n)
  assert.equal(v299.automaticN, v295.automaticN)
  assert.equal(v299.thirtyN, v295.thirtyN)
  assert.equal(v299.sms + v299.email + v299.no_action, v299.n)
  if (scene === 'aligned') {
    // A superior first purchase and superior repeat purchases on the
    // same arm should not induce a mechanical diversion of traffic.
    assert.ok(Math.abs(guard.shortPlanned - guard.shortReference) < 1e-7)
  }
  return { seed, v280, v295, v299, guard }
}

export function runValue299(seed: number, delayed = false) {
  return compare(seed, delayed ? 'delayed' : 'long')
}

export function runAligned299(seed: number) {
  return compare(seed, 'aligned')
}
