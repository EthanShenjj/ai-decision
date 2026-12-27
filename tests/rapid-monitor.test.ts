import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day } from '../lib/domain'
import type { Sample } from '../lib/continual'
import { rapidWindows, recentFactor } from '../lib/rapid'

function points(time: number, ratio: number, n = 260): Sample[] {
  return [-100, 100].map((signal) => ({
    at: time * day,
    count: n / 2,
    net: 1000 + ratio * signal,
    log: {
      action: 'email',
      probability: 1,
      candidates: ['email', 'no_action'],
      exploring: false,
      tracking: { state: 'active', signal },
    },
  }))
}
const evaluate = (data: Record<string, Sample[]>) =>
  rapidWindows(new Map(Object.entries(data)), 0.1, 100).get('a')!

test('shared alarms require current, sufficiently large and locally weak groups', () => {
  const a = points(30, 0)
  assert.equal(evaluate({ a }).monitor.status, 'watch')
  assert.equal(evaluate({ a, b: points(22, 0) }).monitor.fast!.pooledRatio, null)
  assert.equal(evaluate({ a, b: points(23, 0) }).monitor.trigger, 'shared')
  assert.equal(evaluate({ a, b: points(30, 0, 238) }).monitor.status, 'watch')
  assert.equal(evaluate({ a: points(30, 0, 118), b: points(30, 0, 800) }).monitor.status, 'watch')
  assert.equal(evaluate({ a: points(30, 1), b: points(30, 0, 1500) }).monitor.status, 'watch')
  assert.equal(
    evaluate({
      a: a.map((r) => ({
        ...r,
        log: { ...r.log, tracking: { state: 'off', signal: r.log.tracking!.signal } },
      })),
      b: points(30, 0, 1500),
    }).monitor.fast!.recentN,
    0,
  )
})

test('15 day response excludes the boundary and triggers before monthly averages collapse', () => {
  const a = [...points(15, 1.6, 600), ...points(30, 0, 400)]
  const w = evaluate({ a })
  assert.deepEqual(w, evaluate({ a: [...a].reverse() }))
  assert.equal(w.monitor.responseN, 1000)
  assert.equal(w.monitor.responseRatio, 0.96)
  assert.equal(w.monitor.fast!.recentN, 400)
  assert.equal(w.monitor.trigger, 'response')
  assert.equal(w.monitor.status, 'fallback')
  assert.equal(w.monitor.exploration, 0.1)
})

test('new evidence ages into the 30 and 60 day buckets for all actions', () => {
  const w = evaluate({ a: points(90, 0, 400) })
  assert.equal(recentFactor(90 * day, w), 1.5)
  assert.equal(recentFactor(60 * day, w), 1.25)
  assert.equal(recentFactor(30 * day + 1, w), 1.25)
  assert.equal(recentFactor(30 * day, w), 0.35)
  assert.equal(recentFactor(undefined, w), 0.35)
  assert.equal(recentFactor(undefined, evaluate({ a: [] })), 1)
})
