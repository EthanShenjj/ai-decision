import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema } from '../lib/domain'
import { auditMix, learningFactor, monitorWindow } from '../lib/continual'
import { individualPolicy } from '../lib/coffeebar-simulation'

type Sample = Parameters<typeof monitorWindow>[0][number]
const windowOf = (samples: Sample[], minimum = 100) => monitorWindow(samples, 0.1, minimum)
function paired(at: number, net: number, mode: 'active' | 'fallback' = 'active', size = 120): Sample[] {
  return ['menu', 'no_action'].map((action, i) => ({
    at,
    net: i ? 1000 : net,
    count: size / 2,
    log: {
      action,
      tracking: { state: mode },
      candidates: ['menu', 'no_action'],
      exploring: true,
      probability: 0.5,
      audit: {
        personal: 'menu',
        baseline: 'no_action',
        personalP: 0.5,
        baselineP: 0.5,
        personalNet: 1000,
        baselineNet: 1000,
        probe: false,
      },
    },
  }))
}

test('continual mode requires all precursor gates and is absent from existing policies', () => {
  const p = individualPolicy(1000, true)
  assert.equal(p.revenue!.uplift!.continual, undefined)
  const on = { ...p.revenue!.uplift, continual: true, recover: true }
  const valid = (config: object) =>
    schema.safeParse({ ...p, revenue: { ...p.revenue, uplift: config } }).success
  assert.equal(valid(on), true)
  for (const key of ['recover', 'autoSegment', 'individual', 'adaptive'])
    assert.equal(valid({ ...on, [key]: false }), false)
})

test('bounds are in decision time, preserve recent observations, and do not depend on insertion order', () => {
  const old = paired(0, 3000)
  const later = paired(60 * day, 900)
  const samples = [...later, ...old]
  const result = windowOf(samples)
  assert.deepEqual(windowOf([...samples].reverse()), result)
  assert.equal(result.monitor.n, 120)
  assert.equal(result.monitor.meanCents, -100)
  assert.equal(result.monitor.trigger, 'net')
  assert.equal(result.monitor.status, 'fallback')
  assert.equal(learningFactor(0, result), 0.2)
  assert.equal(learningFactor(undefined, result), 0.2)
  assert.equal(learningFactor(1, result), 1)
  assert.equal(windowOf([...later, ...paired(1, 3000)]).monitor.meanCents, 950)
  assert.equal(windowOf(later, 121).monitor.meanCents, null)
  assert.equal(windowOf([later[0]]).monitor.status, 'watch')
  assert.equal(windowOf([]).monitor.status, 'watch')
})

test('restoration ignores evidence from before the pause and requires both randomized arms', () => {
  const old = paired(0, 2300)
  const paused = paired(day, 1300, 'fallback', 10)
  const hold = windowOf([...old, ...paused]).monitor
  assert.equal(hold.status, 'fallback')
  assert.equal(hold.trigger, 'hold')
  assert.equal(hold.n, 10)
  const partial = paired(2 * day, 1300, 'fallback', 600)
  assert.equal(windowOf([...old, ...paused, partial[0]]).monitor.trigger, 'hold')
  const restored = windowOf([...old, ...paused, ...partial]).monitor
  assert.equal(restored.status, 'restored')
  assert.equal(restored.weight, 1)
  assert.equal(restored.n, 610)
})

test('a negative point estimate without support for harm only discounts old data', () => {
  const [a, b] = paired(day, 1000)
  const sample = [{ ...a, net: 799, count: 30 }, { ...a, net: 1199, count: 30 }, b]
  const m = windowOf(sample).monitor
  assert.equal(m.meanCents, -1)
  assert.ok(m.upperCents! > 0)
  assert.equal(m.weight, 0.65)
  assert.equal(m.status, 'watch')
})

test('validation includes other randomized actions and checks pre-draw probabilities', () => {
  const rows = paired(1, 900)
  for (const r of rows) {
    r.log.candidates.push('sms')
    r.log.probability = 0.4
    r.log.audit!.personalP = r.log.audit!.baselineP = 0.4
  }
  const third = {
    ...rows[0],
    log: { ...rows[0].log, action: 'sms', probability: 0.2 },
    net: 12345,
    count: 30,
  }
  const { monitor } = windowOf([...rows, third])
  assert.equal(monitor.meanCents, -100)
  assert.equal(monitor.n, 150)
  rows[0].log.audit!.personalP = 0.3
  assert.throws(() => windowOf(rows), /TRAINING_INVALID/)
  const mix = auditMix(['a', 'b', 'c'], { a: 0.3, b: 0.3, c: 0.4 }, 0.02, 0.1, 'b')
  assert.ok(Math.abs(mix.shares.b * mix.rate - 0.086) < 1e-10)
  assert.ok(Math.abs(mix.shares.a * mix.rate - 0.006) < 1e-10)
  assert.ok(Math.abs(mix.shares.c * mix.rate - 0.008) < 1e-10)
})

test('response monitor centers within an action, ignores stale signals, and cannot overrule clear net gains', () => {
  const factual = (at: number, scale: number, action = 'menu', shift = 0, count = 150): Sample[] =>
    [-50, 50].map((signal) => ({
      at,
      net: 100 + shift + signal * scale,
      count,
      log: {
        action,
        candidates: ['menu', 'no_action'],
        tracking: { state: 'active', signal },
        probability: 0.5,
        exploring: false,
      },
    }))
  const flat = factual(30 * day, 0)
  const signal = windowOf([...factual(0, 2), ...flat]).monitor
  assert.equal(signal.responseN, 300)
  assert.equal(signal.responseRatio, 0)
  assert.equal(signal.meanCents, null)
  assert.equal(signal.trigger, 'response')
  assert.equal(windowOf(factual(0, 0, 'menu', 0, 149)).monitor.status, 'watch')
  assert.equal(windowOf([...flat, ...paired(30 * day, 1700)]).monitor.status, 'stable')
  const shifted = windowOf([...factual(0, 1), ...factual(0, 1, 'sms', 500)]).monitor
  assert.equal(shifted.responseRatio, 1)
  assert.equal(shifted.status, 'watch')
})
