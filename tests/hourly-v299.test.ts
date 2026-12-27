import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, hour, schema, v298Defaults, v299Defaults, type Decision, type Score } from '../lib/domain'
import { hourlyProtection } from '../lib/hourly-signal-v270'
import { applyHourly } from '../lib/hourly-v270'
import { policies, start } from '../scripts/value-trial'

function policy(early = true) {
  const p = policies('restore').v250
  p.revenue!.uplift!.v250 = early ? v299Defaults : v298Defaults
  return schema.parse(p)
}

function batch(h: number, n: number, paid = 0): Decision[] {
  const at = start + h * hour
  return Array.from({ length: n }, (_, i) => {
    const id = h + '_' + i
    return {
      id,
      player: id,
      binding: 'A',
      at,
      end: at + day,
      accepted: at,
      route: 'R01|sms',
      write: 'accepted',
      attempts: 1,
      eval: {
        action: 'sms',
        model: 'M1',
        x: [],
        scores: [],
        features: {},
        excluded: {},
        uplift: {
          action: 'sms',
          candidates: ['sms', 'email', 'no_action'],
          exploring: false,
          probability: 0.99,
          actualExploreRate: 0.02,
        },
      },
      gaps: [[at + hour, at + day]],
      rewards: [],
      revenue: { amountCents: i < paid ? 100 : 0, eventIds: i < paid ? [id] : [] },
      ...(i < paid && { eventAt: at + hour / 2, eventReceived: at + hour }),
    }
  })
}

test('V2.9.9 protects small, complete cohorts without bridging gaps or inventing labels', () => {
  const p = policy()
  const warm = batch(-72, 600, 144)
  const check = (rows: Decision[], hours = 1, history = warm) =>
    hourlyProtection(p, [{ rows: history }, { rows }], start + hours * hour)?.sms
  const open = batch(0, 16)
  const before = structuredClone(open)
  const alert = check(open)
  assert.equal(alert?.reason, 'payment')
  assert.equal(alert.early, true)
  assert.equal(alert.hours, 1)
  assert.equal(check(open, 0.99), undefined)
  assert.equal(check(open, 25), undefined)
  assert.equal(check(open, 1, []), undefined)
  assert.equal(check(open, 1, batch(-72, 239, 80)), undefined)
  assert.equal(check(batch(0, 16, 3)), undefined)
  assert.equal(check([...open, ...batch(1, 20, 6)], 2), undefined)
  assert.equal(hourlyProtection(policy(false), [{ rows: [...warm, ...open] }], start + hour), undefined)
  assert.deepEqual(open, before)

  const first = batch(0, 16, 1)
  assert.equal(check(first), undefined)
  assert.equal(check([...first, ...batch(1, 16)], 2)?.hours, 2)
  assert.equal(check([...first, ...batch(2, 16)], 3), undefined)
  const gap = batch(1, 16)
  gap[0].gaps = [[start + hour, start + day]]
  assert.equal(check([...first, ...gap], 2), undefined)
  const late = batch(1, 16, 1)
  late[0].eventReceived = start + 3 * hour
  assert.equal(check([...first, ...late], 2), undefined)
  assert.equal(check([...batch(0, 16, 6), ...batch(1, 16)], 2), undefined)
})

test('V2.9.9 discounts pending executions and clears small-sample protection on valid deliveries', () => {
  const p = policy()
  const evaluate = (rows: Decision[], h = 1) => hourlyProtection(p, [{ rows }], start + h * hour)?.sms
  const rows = batch(0, 12)
  for (const [i, d] of rows.entries()) {
    d.delivery = 'failed'
    d.executions = [{ at: d.at, received: d.at + (i < 9 ? hour : 2 * hour), delivery: 'failed' }]
  }
  assert.equal(evaluate(rows.slice(0, 7)), undefined)
  assert.equal(evaluate(rows.slice(0, 8))?.reason, 'execution')
  assert.equal(evaluate(rows), undefined)
  assert.equal(evaluate(rows, 2)?.n, 12)
  const recovery = batch(2, 16)
  for (const d of recovery) {
    d.executions = [{ at: d.at, received: d.at + hour, delivery: 'delivered' }]
    d.delivery = 'delivered'
  }
  assert.equal(evaluate([...rows, ...recovery], 3), undefined)
})

test('early payment protection checks the available alternative before changing the draw', () => {
  const p = policy()
  const at = start + hour
  const hourly = hourlyProtection(p, [{ rows: [...batch(-72, 600, 144), ...batch(0, 16)] }], at)!
  function arm(id: string, rate: number): Score {
    return {
      id,
      payRate: rate,
      mean: 0.1,
      draw: 0.1,
      uplift: { effectCents: 100, treatedN: 300, controlN: 300, controlNetCents: 0 },
    }
  }
  const sms = arm('sms', 0.3)
  const email = arm('email', 0.2)
  assert.deepEqual(applyHourly(p, [sms], hourly, at), [])
  assert.deepEqual(applyHourly(p, [sms, arm('email', 0)], hourly, at), [])
  assert.deepEqual(applyHourly(p, [sms, email], { ...hourly, email: hourly.sms }, at), [])
  assert.deepEqual(applyHourly(p, [sms, email], hourly, at + day), [])
  assert.equal(sms.draw, 0.1)
  assert.deepEqual(applyHourly(p, [sms, email], hourly, at), ['sms'])
  assert.equal(sms.draw, 0)
  assert.equal(email.draw, 0.1)
})
