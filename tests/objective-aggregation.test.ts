import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshPeriods, stamp } from '../lib/coffee-lifetime'
import { compareMeans, pairedDifferences } from '../lib/evaluation-stats'
import { aggregator } from '../lib/objective-aggregation'
import { strategies } from '../lib/objective-contract'

const permissions = { push: true, email: true, sms: false }
const run = () => ({ periods: freshPeriods(), actions: Array<string>(13).fill('no_action') })
const paths = () => ({ long: run(), ai: run(), rules: run(), none: run() })
const moments = (a: number[]) => ({
  n: a.length,
  sum: a.reduce((v, x) => v + x, 0),
  sumSquares: a.reduce((v, x) => v + x * x, 0),
})
function span(v: { delta: number; low: number; high: number } | null) {
  assert.ok(v)
  return { delta: v.delta, low: v.low, high: v.high }
}

test('matched differences use every member and both references, the assigned check only uses original groups', () => {
  const a = aggregator()
  // Large common baseline, tiny treatment differences, and a meaningful number of ties.
  const values = [0, 10, 0, 60, 100, 20, 0, -60, 20]
  const cash = values.map((_, i) => 30000 * (i + 1))
  for (const [i, d] of values.entries()) {
    const data = paths()
    data.long.periods[0].gross = cash[i] + d
    data.ai.periods[0].gross = cash[i]
    data.rules.periods[0].gross = cash[i] + 10
    data.none.periods[0].gross = cash[i] - 500
    a.add(i % 2 ? '甲' : '乙', i % 3, data, permissions)
  }
  const { overall, assigned, stages, validation } = a.finish()
  const first = overall.points[0]
  assert.deepEqual(first.vs.ai, span(pairedDifferences(values, 0.95, 2)))
  assert.deepEqual(
    first.vs.rules,
    span(
      pairedDifferences(
        values.map((x) => x - 10),
        0.95,
        2,
      ),
    ),
  )
  assert.equal(validation.n, 6)
  assert.deepEqual(
    validation.vs.ai,
    span(
      pairedDifferences(
        values.filter((_, i) => i % 3 !== 0),
        0.95,
        2,
      ),
    ),
  )
  assert.deepEqual([assigned.nA, assigned.nB], [3, 3])
  const control = moments([60010, 150010, 240010])
  assert.deepEqual(
    assigned.aiVsRules,
    span(compareMeans(moments([30000, 120000, 210000]), control, 0.95, 1)),
  )
  assert.deepEqual(
    assigned.longVsRules,
    span(compareMeans(moments([30000, 120060, 210000]), control, 0.95, 1)),
  )
  assert.equal(assigned.long, 120020)
  assert.equal(assigned.rules, 150010)
  for (const k of strategies) {
    assert.equal(first.groups[k].n, values.length)
    assert.equal(
      stages.reduce((sum, g) => sum + g.points[0].groups[k].net, 0),
      first.groups[k].net,
    )
  }
})

test('cumulative cuts respect the weekly action schedule and never count a person twice', () => {
  const a = aggregator()
  for (let i = 0; i < 6; i++) {
    const data = paths()
    if (i === 0) {
      const { actions, periods: p } = data.long
      actions[0] = 'menu'
      actions[1] = 'member'
      actions[12] = 'cart'
      Object.assign(p[0], { gross: 3000, orders: 1, organic: 1, channel: 1 })
      p[0].sent.push = p[0].delivered.push = 1
      Object.assign(p[2], { gross: 2700, refund: 1000, subsidy: 900, channel: 2, orders: 1, organic: 0 })
      p[2].sent.email = 1 // A billed send can fail to arrive.
      Object.assign(p[4], { channel: 1, gross: 3000, orders: 1, organic: 1 })
      p[4].sent.push = p[4].delivered.push = 1
    }
    a.add('A', i % 3, data, permissions)
  }
  const points = a.finish().overall.points
  const totals = points.map((p) => p.groups.long)
  assert.deepEqual(
    totals.map((x) => x.net),
    [2999, 2999, 3797, 3797, 6796],
  )
  assert.deepEqual(
    totals.map((x) => x.actions.no_action),
    [5, 5, 28, 52, 75],
  )
  assert.deepEqual(
    totals.map((x) => x.late),
    [0, 0, 0, 0, 1],
  )
  const last = totals.at(-1)!
  assert.deepEqual(
    [last.n, last.repeat, last.organicRepeat, last.reached, last.orders, last.organic],
    [6, 1, 1, 1, 3, 2],
  )
  assert.deepEqual(last.sent, { push: 2, email: 1, sms: 0 })
  assert.deepEqual(last.delivered, { push: 2, email: 0, sms: 0 })
  assert.equal(last.net, last.gross - last.refund - last.channel - last.subsidy)
})

test('paired safety uses only baseline permissions and distinguishes concordant losses from different people', () => {
  const a = aggregator()
  for (let i = 0; i < 1000; i++) {
    const data = paths()
    // Same absolute rates for all policies. AI loses the same customers,
    // while the rule loses an entirely different 250 people.
    if (i < 250) {
      data.long.periods[0].out.email = stamp(1)
      data.ai.periods[4].out.email = stamp(81)
    } else if (i < 500) data.rules.periods[2].out.email = stamp(11)
    if (i < 100) data.ai.periods[0].out.push = stamp(1)
    if (i < 200) data.rules.periods[4].orders = 1
    a.add('A', i % 3, data, { ...permissions, push: i < 200 })
  }
  const {
    overall: { guards, points },
  } = a.finish()
  assert.equal(points.at(-1)!.groups.long.allowed.push, 200)
  assert.equal(guards.ai.push.delta, -0.5)
  assert.equal(guards.ai.push.state, '通过')
  assert.equal(guards.rules.late.delta, -0.2)
  assert.equal(guards.rules.late.state, '越界')
  assert.equal(guards.ai.email.delta, 0)
  assert.equal(guards.rules.email.delta, 0)
  assert.ok(guards.ai.email.high > 0)
  assert.ok(guards.rules.email.high > guards.ai.email.high)
  assert.equal(guards.ai.sms.state, '证据不足')
})

test('rejects missing periods, duplicate opt-outs and withdrawals without consent', () => {
  const data = paths()
  data.long.periods[0].out.sms = stamp(1)
  assert.throws(() => aggregator().add('A', 0, data, permissions), /授权/)
  data.long.periods[1].out.sms = stamp(4)
  assert.throws(() => aggregator().add('A', 0, data, { ...permissions, sms: true }), /重复撤权/)
  data.long.periods.pop()
  assert.throws(() => aggregator().add('A', 0, data, permissions), /分段/)
})
