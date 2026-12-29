import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { hour, initialWindow, type Decision, type Policy } from '../lib/domain'
import { compareMeans } from '../lib/evaluation-stats'
import { buildExperimentReport, type Arm } from '../lib/experiment-report'
import { ingest } from '../lib/feedback'
import { importReconciliations } from '../lib/reconciliation-v295'
import { payment, policy, setup, start } from './payment-fixture'

const iso = (h: number) => new Date(start + h * hour).toISOString()
function fixture(t: TestContext, config: Partial<Policy> = {}) {
  const { s, time, launch } = setup(t)
  const b = launch({
    ...policy(),
    validHours: 12,
    experiment: { ai: 40, manual: 40, holdout: 20, priority: ['email'] },
    ...config,
  })
  const p = b.config
  const assign = (
    player: string,
    arm: Arm | undefined,
    action = arm === 'holdout' ? 'no_action' : 'email',
    change: Partial<Decision> = {},
  ) => {
    const d: Decision = {
      id: 'D_' + player,
      binding: b.id,
      player,
      at: start,
      ...initialWindow(p, action, start),
      write: 'accepted',
      route: p.run + '|' + action,
      attempts: 1,
      rewards: [],
      eval: { arm, action, model: 'M000', features: {}, x: [], scores: [], excluded: {} },
      ...change,
    }
    s.put('decision', player, d, b.id)
    return d
  }
  let n = 0
  function feedback(events: unknown[], from = 0, to = 6, decisionId?: string) {
    return ingest(
      s,
      {
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: 'batch' + ++n,
        coverage_start: iso(from),
        coverage_end: iso(to),
        is_complete: true,
        events,
      },
      decisionId,
    )
  }
  return { s, time, b, assign, feedback, report: () => buildExperimentReport(s, b) }
}

test('three independent ITT contrasts use the original group even after rejected or failed writes, late data and duplicate orders', (t) => {
  const { s, b, time, assign, feedback, report } = fixture(t, {
    revenue: { capCents: 1_000, costs: [{ action: 'email', channelCents: 5, couponCents: 25 }] },
  })
  assign('send', 'ai')
  assign('skip', 'ai', 'no_action')
  assign('failed', 'manual', 'email', { delivery: 'failed' })
  assign('reject', 'manual', 'email', { write: 'rejected' })
  assign('natural', 'holdout')
  assign('other', undefined, 'no_action')
  assert.equal(report().assigned, 5)
  assert.equal(report().arms[0].observing, 2)
  assert.equal(report().ready, 0)
  time(8)
  const a = { ...payment('send', 'A', 2000, 0), coupon_cost_cents: 40 }
  const r = feedback(
    [
      a,
      a,
      payment('send', 'B', 500, 5),
      payment('skip', 'C', 500, 6),
      payment('failed', 'D', 100),
      payment('reject', 'E', 200),
      payment('natural', 'F', 100, 1, 'unrelated'),
      payment('other', 'G', 500),
    ],
    0,
    8,
  )
  assert.deepEqual(r.errors, [])
  assert.equal(r.duplicate, 1)
  const interim = report()
  assert.equal(interim.final, false)
  assert.equal(interim.ready, 5)
  assert.equal(interim.primary, 'netCents')
  const [ai, manual, holdout] = interim.arms
  assert.deepEqual(ai.actions, { email: 1, no_action: 1 })
  assert.equal(ai.noAction, 1)
  assert.equal(ai.revenueCents, 2500)
  assert.equal(ai.costCents, 45)
  assert.equal(ai.netCents, 2455)
  assert.equal(ai.conversion, 0.5)
  assert.equal(manual.failed, 1)
  assert.equal(manual.rejected, 1)
  assert.equal(manual.netCents, 300)
  assert.equal(manual.conversion, 1)
  assert.equal(holdout.perUserCents, 100)
  assert.deepEqual(
    interim.comparisons.map((c) => c.delta),
    [1077.5, 1127.5, 50],
  )
  assert.equal(interim.comparisons[2].relative, 0.5)
  assert.ok(interim.comparisons.every((c) => c.interval === null))
  time(12)
  feedback([payment('skip', 'H', 600)])
  importReconciliations(s, [
    {
      sourceId: b.config.source,
      eventId: 'F',
      revision: 1,
      refundCents: 90,
      fulfillmentCents: 20,
      otherCents: 10,
    },
  ])
  const final = report()
  assert.equal(final.final, true)
  assert.equal(final.arms[0].perUserCents, 1527.5)
  assert.equal(final.arms[2].netCents, -20)
  assert.equal(final.comparisons[1].relative, null)
  assert.deepEqual(report(), final)
  assert.deepEqual(s.get('decision', 'send', b.id)?.rewards, [])
})

test('targeted coverage only completes one member; guards gaps, missing amounts and out-of-scope data', (t) => {
  const { s, b, time, assign, feedback, report } = fixture(t)
  const only = assign('only', 'ai')
  assign('noData', 'manual')
  assign('other', 'holdout')
  time(12)
  feedback([], 0, 2)
  feedback([], 2, 6, only.id)
  feedback([], 3, 6)
  const event = {
    player_key: 'only',
    event_name: 'purchase',
    event_id: 'x',
    occurred_at: start,
    received: s.now(),
    population: b.config.population,
    amount_cents: 5,
  }
  s.put('event', 'x', event, 'other')
  s.put('event', 'y', { ...event, event_id: 'y', population: 'different' }, b.config.source)
  s.put('event', 'z', { ...event, event_id: 'z', event_name: 'different' }, b.config.source)
  const gap = report()
  assert.equal(gap.ready, 1)
  assert.equal(gap.arms[0].netCents, 0)
  assert.equal(gap.arms[1].missingCoverage, 1)
  assert.equal(gap.arms[1].perUserCents, null)
  assert.ok(gap.comparisons.every((c) => c.delta == null))
  assert.equal(feedback([payment('noData', 'bad', undefined, 2)], 2, 3).errors.length, 1)
  assert.equal(report().ready, 1)
  // A historical event imported before this monetary policy may lack an amount.
  s.put(
    'event',
    'missing',
    { ...event, event_id: 'missing', player_key: 'noData', amount_cents: undefined },
    b.config.source,
  )
  feedback([], 2, 3)
  const incomplete = report()
  assert.equal(incomplete.arms[1].missingAmount, 1)
  assert.equal(incomplete.final, false)
  assert.equal(incomplete.comparisons[1].delta, 0)
  assert.equal(incomplete.comparisons[1].relative, null)
})

test('the interim cohort uses one inclusive assignment cutoff, retaining failed and uncovered users in all arms', (t) => {
  const { time, assign, feedback, report } = fixture(t, { revenue: undefined })
  assign('old', 'ai', 'email', { delivery: 'failed' })
  const manual = assign('rejected', 'manual', 'email', { write: 'rejected' })
  assign('base', 'holdout')
  time(1)
  assign('edge', 'ai', 'no_action', { at: start + hour })
  assign('new', 'ai', 'in_app', { at: start + hour + 1, write: 'pending' })
  assert.equal(report().mature, undefined)
  time(7)
  feedback([payment('old', 'a')], 0, 7, 'D_old')
  feedback([], 0, 7, 'D_edge')
  feedback([], 0, 7, 'D_base')
  const gap = report()
  assert.equal(gap.final, false)
  assert.equal(gap.assigned, 5)
  assert.equal(gap.arms[0].observing, 1)
  assert.equal(gap.arms[0].uncertain, 1)
  assert.equal(gap.arms[0].conversion, null)
  assert.equal(gap.mature?.through, start + hour)
  assert.equal(gap.mature?.assigned, 4)
  assert.equal(gap.mature?.ready, 3)
  assert.equal(gap.mature?.arms[0].conversion, 0.5)
  assert.equal(gap.mature?.arms[0].failed, 1)
  assert.equal(gap.mature?.arms[0].uncertain, 0)
  assert.deepEqual(gap.mature?.arms[0].actions, { email: 1, no_action: 1 })
  assert.equal(gap.mature?.arms[1].missingCoverage, 1)
  assert.equal(gap.mature?.arms[1].rejected, 1)
  assert.equal(gap.mature?.comparisons[0].delta, null)
  assert.equal(gap.mature?.comparisons[1].delta, 0.5)
  feedback([], 0, 7, manual.id)
  const live = report()
  assert.equal(live.final, false)
  assert.equal(live.mature?.comparisons[0].delta, 0.5)
  assert.equal(live.comparisons[0].delta, null)
  time(12)
  feedback([], 0, 12)
  const closed = report()
  assert.equal(closed.final, true)
  assert.equal(closed.mature, undefined)
  assert.equal(closed.comparisons[0].delta, 1 / 3)
})

test('common horizon survives unequal attribution windows and execution delays; retain actual billing on terminal failure', (t) => {
  const { time, assign, feedback, report } = fixture(t, {
    actions: policy().actions.map((a) =>
      a.id === 'email' ? { ...a, attributionFrom: 'delivered', attributionHours: 1 } : a,
    ),
    revenue: { capCents: 1000, costs: [{ action: 'email', billing: 'sent', channelCents: 15 }] },
  })
  const sent = { delivery: 'sent' as const, at: start + hour, received: start + hour }
  assign('failed', 'ai', 'email', { delivery: 'failed', executions: [sent] })
  assign('delayed', 'manual', 'email', { delivery: 'sent', executions: [sent] })
  assign('unknown', 'manual', 'email', { write: 'unknown' })
  assign('pending', 'manual', 'email')
  assign('base', 'holdout')
  time(12)
  feedback([payment('delayed', 'late', 1000, 5), payment('base', 'zero', 0)])
  const [ai, manual, base] = report().arms
  assert.equal(ai.netCents, -15)
  assert.equal(manual.ready, 1)
  assert.equal(manual.uncertain, 1)
  assert.equal(manual.pendingCost, 2)
  assert.equal(manual.netCents, 985)
  assert.equal(manual.conversion, null)
  assert.equal(base.converted, 0)
  assert.equal(report().final, false)
})

test('binary target counts each player once and matches simultaneous Welch intervals on the three fixed comparisons', (t) => {
  const { time, assign, feedback, report } = fixture(t, { revenue: undefined })
  const events = []
  for (const [arm, count] of [
    ['ai', 28],
    ['manual', 12],
    ['holdout', 2],
  ] as const) {
    for (let i = 0; i < 40; i++) {
      const player = arm + i
      assign(player, arm)
      if (i < count) events.push(payment(player, player), payment(player, player + 'repeat'))
    }
  }
  time(12)
  assert.deepEqual(feedback(events).errors, [])
  const result = report()
  assert.equal(result.primary, 'conversion')
  assert.equal(result.final, true)
  assert.equal(result.arms[0].converted, 28)
  assert.equal(result.arms[0].perUserCents, null)
  const [first, second, third] = result.comparisons
  assert.equal(first.delta, 28 / 40 - 12 / 40)
  assert.equal(first.relative, first.delta! / (12 / 40))
  const expected = compareMeans(
    { n: 40, sum: 28, sumSquares: 28 },
    { n: 40, sum: 12, sumSquares: 12 },
    0.95,
    3,
  )!
  assert.equal(first.interval?.low, expected.low)
  assert.equal(first.interval?.high, expected.high)
  assert.equal(first.interval?.adjustedP, expected.adjustedP)
  assert.equal(first.interval?.significant, true)
  assert.equal(second.interval, null)
  assert.equal(third.interval, null)
})

test('allocation diagnostic flags severe imbalance but waits for sufficient expected group sizes', (t) => {
  const { assign, report } = fixture(t)
  for (let i = 0; i < 24; i++) assign('skew' + i, 'ai')
  assert.equal(report().allocationP, null)
  assert.equal(report().allocationWarning, false)
  assign('threshold', 'ai')
  assert.ok(report().allocationWarning)
  for (let i = 0; i < 15; i++) assign('balAI' + i, 'ai')
  for (let i = 0; i < 40; i++) assign('balManual' + i, 'manual')
  for (let i = 0; i < 20; i++) assign('balHoldout' + i, 'holdout')
  assert.equal(report().allocationP, 1)
  assert.equal(report().allocationWarning, false)
})
