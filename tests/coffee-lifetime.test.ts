import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ai,
  available,
  baseline,
  begin,
  freshPeriods,
  profile,
  simulateWeek,
  study,
  value,
  weeklyInput,
  weeklyModels,
  type Receipt,
} from '../lib/coffee-lifetime'
import { segments } from '../lib/coffeebar-simulation'
import { movements, summarize } from '../lib/decision-differences'
import matrix from '../docs/coffeebar-lifetime-actions.json'
import audit from '../docs/coffeebar-lifetime-audit.json'
import report from '../docs/coffeebar-lifetime.json'

function basket(index: number) {
  const p = profile(index)
  p.group = segments[2]
  p.initial.sms = true
  p.demand = Array(101)
  p.demand[7] = { origin: 7, cents: 3300, refunded: false }
  return p
}
test('an accelerated day-eight purchase is consumed exactly once, a new one is additive', () => {
  for (const advance of [0, 1]) {
    const p = basket(45),
      state = begin(p),
      periods = freshPeriods(),
      orders: Receipt[] = []
    const first = simulateWeek(
      p,
      state,
      0,
      weeklyInput(p, state, 0),
      'gift',
      { response: 1, advance, fatigue: 0 },
      periods,
      (r) => orders.push(r),
    )
    assert.equal(first.gift, 900)
    assert.equal(first.bill, 6)
    assert.equal(orders[0].day, 1)
    assert.equal(state.advanced, advance)
    assert.equal(state.extra, 1 - advance)
    for (let k = 1; k < study.weeks; k++)
      simulateWeek(
        p,
        state,
        k,
        weeklyInput(p, state, k),
        'no_action',
        { ...baseline, fatigue: 0 },
        periods,
        (r) => orders.push(r),
      )
    assert.equal(orders.length, 2 - advance)
    assert.deepEqual(
      orders.filter((r) => r.id === 7).map((r) => r.day),
      [advance ? 1 : 7],
    )
    assert.equal(
      periods.reduce((s, g) => s + value(g), 0),
      3300 - 906 + (advance ? 0 : first.gross),
    )
    assert.equal(p.demand[7]?.origin, 7)
  }
})
test('failed sends cost money, withdrawal blocks the next message while organic purchases continue', () => {
  const scenario = { response: 0, advance: 0, fatigue: 0 }
  for (const i of [47, 31]) {
    const p = basket(i),
      state = begin(p),
      obs = freshPeriods()
    const w = simulateWeek(p, state, 0, weeklyInput(p, state, 0), 'gift', scenario, obs)
    assert.equal(w.arrived, i === 31)
    assert.equal(w.bill, 6)
    const second = weeklyInput(p, state, 1)
    if (i === 31) {
      assert.equal(w.withdrawal, 'sms')
      assert.equal(available(second).includes('gift'), false)
      assert.throws(() => simulateWeek(p, state, 1, second, 'gift', scenario, obs))
    }
    simulateWeek(p, state, 1, second, 'no_action', scenario, obs)
    assert.equal(obs[2].organic, 1)
    assert.equal(
      obs.reduce((s, t) => s + value(t), 0),
      3294,
    )
  }
})
test('only days 0–89 enter the ledger, and the refund is booked against the original payment', () => {
  const p = basket(0)
  p.demand = Array(101)
  for (const d of [0, 2, 3, 6, 7, 29, 30, 59, 60, 89, 90])
    p.demand[d] = { origin: d, cents: 2000, refunded: d === 59 }
  const state = begin(p),
    obs = freshPeriods()
  for (let k = 0; k < study.weeks; k++)
    simulateWeek(p, state, k, weeklyInput(p, state, k), 'no_action', baseline, obs)
  assert.deepEqual(
    obs.map((g) => g.gross),
    [4000, 4000, 4000, 4000, 4000],
  )
  assert.deepEqual(
    obs.map((g) => g.refund),
    [0, 0, 0, 2000, 0],
  )
  assert.deepEqual(
    obs.map((g) => g.orders),
    [2, 2, 2, 1, 2],
  )
})
test('weekly snapshots only use earlier learnable observations of the registered AI arm', () => {
  const ids = Array.from({ length: 50 }, (_, i) => i)
  const { models, audit } = weeklyModels(study.seed, 500, ids)
  assert.equal(models.length, 13)
  assert.deepEqual(models[0], weeklyModels(study.seed, 500, []).models[0])
  const rows = ids.map((id) => {
    const p = profile(id)
    return { p, state: begin(p) }
  })
  for (const [k, m] of models.entries()) {
    let learned = 0,
      net = 0
    for (const { p, state } of rows) {
      const inputs = weeklyInput(p, state, k),
        d = ai(p, inputs, m, k)
      assert.ok(available(inputs).includes(d.action))
      const x = simulateWeek(p, state, k, inputs, d.action)
      if (!d.blocked && (!x.sent || x.arrived)) learned++
      net += x.gross - x.refund - x.bill - x.gift
    }
    assert.equal(audit[k], net)
    if (models[k + 1]) assert.equal(models[k + 1].trained, m.trained + learned)
  }
})
test('the paired matrix reconciles with first-week replays, the verdict uses only assigned members', () => {
  const s = summarize(movements(matrix, 0, 1)),
    pair = audit.replay.全部会员
  assert.equal(s.n, study.n)
  assert.equal(s.changed, audit.weeks[0].changed)
  assert.equal(s.net, pair.early[0] - pair.early[1])
  assert.deepEqual([s.changed, s.paid, s.net], [27266, 1164, 2250320])
  const last = report.overall.points.at(-1)!
  assert.equal(
    Object.values(last.groups).reduce((n, g) => n + g.enrolled, 0),
    study.n,
  )
  assert.equal(report.verdict, '建议回退')
  assert.ok(last.vs.rules.low < 0 && last.vs.rules.high > 0)
  assert.deepEqual(
    report.overall.guards.filter((g) => g.state === '越界').map((g) => g.id),
    ['email', 'sms'],
  )
  assert.ok(audit.sensitivity[1].net[0] < audit.sensitivity[1].net[1])
  assert.deepEqual(audit.sensitivity[1].added, [0, 0, 0])
})
