import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { dateKey, hour, initialWindow, type Decision, type Experiment, type Policy } from '../lib/domain'
import { buildExperimentReport, type Arm } from '../lib/experiment-report'
import { importHermes, reconcile, type NodeObservation } from '../lib/hermes-reconciliation'
import { importReconciliations } from '../lib/reconciliation-v295'
import { payment, policy, setup, start } from './payment-fixture'

const verification = { baselinePercent: 20, targetPercent: 42.2, graceMinutes: 60 }
const economics = { sendCostCents: 10, aiCostCents: 2 }

function fixture(t: TestContext, experiment: Partial<Experiment> = {}, config: Partial<Policy> = {}) {
  const { s, launch, time, feedback } = setup(t)
  const b = launch({
    ...policy(),
    revenue: undefined,
    validHours: 12,
    experiment: { ai: 45, manual: 45, holdout: 10, priority: ['email'], ...experiment },
    ...config,
  })
  const assign = (
    player: string,
    arm: Arm,
    change: Partial<Decision> = {},
    action = arm === 'holdout' ? 'no_action' : 'email',
  ) => {
    const at = change.at ?? start
    const d: Decision = {
      id: 'D_' + player,
      binding: b.id,
      player,
      at,
      ...initialWindow(b.config, action, at),
      write: 'accepted',
      route: b.config.run + '|' + action,
      attempts: 1,
      rewards: [],
      eval: { arm, action, model: 'M000', features: {}, x: [], scores: [], excluded: {} },
      ...change,
    }
    s.put('decision', player, d, b.id)
    return d
  }
  const close = (events: unknown[] = [], at = 12) => {
    time(at)
    assert.deepEqual(feedback(b, 'batch', events).errors, [])
  }
  const confirm = (rows: Decision[]) =>
    s.tx(() =>
      importHermes(s, b, {
        receipts: rows.map((d) => ({
          receipt_id: d.id + '_send',
          decision_id: d.id,
          run_id: b.config.run,
          player_key: d.player,
          route: d.route,
          action_id: d.eval.action,
          flow_uuid: 'flow',
          node_id: '1',
          message_id: 'msg_' + d.id,
          delivery: 'sent',
          occurred_at: new Date(d.at + 1000).toISOString(),
        })),
        complete_through: new Date(s.now()).toISOString(),
      }),
    )
  return { s, b, assign, time, close, confirm, report: () => buildExperimentReport(s, b) }
}

test('AI vs manual scales by assigned users, not sends, and counts distinct conversions but all in-window revenue', (t) => {
  const { assign, close, report } = fixture(t, { economics })
  const sent = { delivery: 'sent' as const, at: start + hour, received: start + hour }
  assign('sent', 'ai', { delivery: 'delivered', executions: [sent] })
  assign('failed', 'ai', { delivery: 'failed', executions: [sent] })
  assign('silent', 'ai', {}, 'no_action')
  assign('manual', 'manual', { delivery: 'sent' })
  assign('rejected', 'manual', { write: 'rejected' })
  assign('control', 'holdout')
  assert.equal(report().impact.status, 'pending')
  const order = payment('sent', 'first', 50, 0)
  close([
    order,
    order,
    payment('sent', 'second', 80),
    payment('silent', 'organic', 20),
    payment('failed', 'edge', 1000, 6),
    payment('rejected', 'unsent', 60),
    payment('control', 'other', 5000),
  ])
  const i = report().impact
  assert.equal(i.status, 'provisional')
  assert.equal(i.revenueSource, 'events')
  assert.equal(i.ai, 3)
  assert.equal(i.manual, 2)
  assert.equal(i.conversions, 0.5)
  assert.equal(i.revenueCents, 60)
  assert.equal(i.costCents, 11) // 2 sends + 3 AI assignments - 1.5 manual sends.
  assert.equal(i.netCents, 49)
  assert.equal(i.roi, 49 / 11)
  assert.deepEqual(report().impact, i)
})

test('retain negative incremental outcomes and omit ROI at equal or lower cost', (t) => {
  for (const [delivery, cost] of [
    ['sent', 0],
    ['blocked', -10],
  ] as const) {
    const { assign, close, report } = fixture(t, { economics: { sendCostCents: 10 } })
    assign('ai', 'ai', { delivery })
    assign('manual', 'manual', { delivery: 'delivered' })
    assign('control', 'holdout')
    close([payment('manual', 'one', 40)])
    const i = report().impact
    assert.equal(i.conversions, -1)
    assert.equal(i.revenueCents, -40)
    assert.equal(i.costCents, cost)
    assert.equal(i.netCents, -40 - cost)
    assert.equal(i.roi, null)
    assert.match(i.reasons.join(' '), cost === 0 ? /成本相同/ : /节省成本/)
  }
})

test('revenue and costs are independently nullable when events, prices or actual send status are missing', (t) => {
  for (const [pricing, events, revenue, cost] of [
    [undefined, [payment('ai', 'one', 70)], 70, null],
    [{ aiCostCents: 2 }, [payment('ai', 'one', 70)], 70, null],
    [economics, [payment('ai', 'one', 70)], 70, null],
    [
      { sendCostCents: 0, aiCostCents: 2 },
      [payment('ai', 'one', 70), payment('ai', 'missing')],
      null,
      2,
    ],
    [{ sendCostCents: 0, aiCostCents: 2 }, [], null, 2],
  ] as const) {
    const { assign, close, report } = fixture(t, { economics: pricing })
    assign('ai', 'ai')
    assign('manual', 'manual', { delivery: 'sent' })
    assign('control', 'holdout')
    close([...events])
    const i = report().impact
    assert.equal(i.conversions, Number(events.length > 0))
    assert.equal(i.revenueCents, revenue)
    assert.equal(i.costCents, cost)
    assert.equal(i.netCents, null)
    assert.equal(i.roi, null)
  }
})

test('1772 payment windows are independent of login events, including confirmed zero and a payer with no login', (t) => {
  const { assign, close, report, s, b } = fixture(
    t,
    { economics },
    { source: 'coffeebar_1772', event: 'login' },
  )
  const checked = start + 6 * hour
  const ai = assign('ai', 'ai', { delivery: 'sent' })
  assign('manual', 'manual', { delivery: 'sent', experimentRevenue: { cents: 35, checked } })
  assign('control', 'holdout')
  close([{ ...payment('ai', 'login1', 999), event_name: 'login' }])
  assert.equal(report().impact.revenueSource, 'payments')
  assert.equal(report().impact.revenueCents, null)
  for (const at of [checked - 1, s.now() + 1, checked]) {
    s.put('decision', ai.player, { ...ai, experimentRevenue: { cents: 0, checked: at } }, b.id)
    assert.equal(report().impact.revenueCents, at === checked ? -35 : null)
  }
  const i = report().impact
  assert.equal(i.conversions, 1)
  assert.equal(i.netCents, -37)
  assert.equal(i.roi, -18.5)
})

test('monetary experiments reuse gross payments, billed subsidies and ledger adjustments once', (t) => {
  const { assign, close, report, s, b } = fixture(
    t,
    {},
    {
      revenue: {
        capCents: 100,
        costs: [{ action: 'email', channelCents: 2, couponCents: 10 }],
      },
    },
  )
  assign('ai', 'ai')
  assign('manual', 'manual')
  assign('control', 'holdout')
  close([{ ...payment('ai', 'order', 600), coupon_cost_cents: 20 }, payment('manual', 'other', 300)])
  assert.equal(report().impact.costCents, 10)
  importReconciliations(s, [
    {
      sourceId: b.config.source,
      eventId: 'order',
      revision: 1,
      refundCents: 80,
      fulfillmentCents: 8,
      otherCents: 2,
    },
  ])
  const result = report()
  const i = result.impact
  assert.equal(i.revenueSource, 'orders')
  assert.equal(i.revenueCents, 300)
  assert.equal(i.costCents, 100)
  assert.equal(i.netCents, result.comparisons[0].delta)
  assert.equal(i.roi, 2)
  assert.match(i.reasons.join(' '), /退款/)
})

test('verified estimates distinguish ordinary receipt, observation and coverage waits from overdue failures', (t) => {
  const { assign, report, time, confirm, close } = fixture(t, { economics, verification })
  const ai = assign('ai', 'ai')
  const manual = assign('manual', 'manual')
  assign('control', 'holdout')
  const waiting = (reason: RegExp) => {
    const i = report().impact
    assert.equal(i.status, 'pending')
    assert.match(i.reasons.join(' '), reason)
    assert.deepEqual(
      [i.conversions, i.revenueCents, i.costCents, i.netCents, i.roi],
      Array(5).fill(null),
    )
  }
  waiting(/宽限期/)
  time(1)
  assert.equal(report().impact.status, 'blocked')
  confirm([ai, manual])
  waiting(/观察/)
  close([payment('ai', 'order', 30)], 6)
  waiting(/执行覆盖/)
  confirm([])
  assert.equal(report().impact.status, 'provisional')
  assert.equal(report().impact.roi, 14)
})

test('full and mature cohorts wait for their own coverage and both block on a shared execution issue', (t) => {
  const { assign, report, time, confirm, close } = fixture(t, { economics, verification })
  const ai = assign('ai', 'ai')
  const manual = assign('manual', 'manual')
  assign('control', 'holdout')
  time(1)
  confirm([ai, manual])
  const late = assign('late', 'holdout', { at: start + 6 * hour })
  close([payment('ai', 'order', 30)], 6)
  const waiting = report()
  assert.equal(waiting.impact.status, 'pending')
  assert.equal(waiting.mature?.impact.status, 'pending')
  assert.equal(waiting.mature?.impact.roi, null)
  confirm([])
  const mixed = report()
  assert.equal(mixed.impact.status, 'pending')
  assert.equal(mixed.mature?.impact.status, 'provisional')
  assert.equal(mixed.mature?.impact.roi, 14)
  time(6.5)
  confirm([late])
  assert.equal(report().impact.status, 'blocked')
  assert.equal(report().mature?.impact.status, 'blocked')
})

test('requiring verification suppresses unreconciled effects and preserves only descriptive estimates on low samples', (t) => {
  const { assign, close, report, confirm } = fixture(t, { economics, verification })
  const ai = assign('ai', 'ai')
  const manual = assign('manual', 'manual')
  assign('control', 'holdout')
  close([payment('ai', 'one', 30)])
  const before = report().impact
  assert.equal(before.status, 'blocked')
  assert.deepEqual(
    [before.conversions, before.revenueCents, before.costCents, before.netCents, before.roi],
    [null, null, null, null, null],
  )
  confirm([ai, manual])
  const i = report().impact
  assert.equal(i.status, 'provisional')
  assert.equal(i.conversions, 1)
  assert.equal(i.roi, 14)
  assert.match(i.reasons.join(' '), /样本不足/)
})

test('an earlier cohort needs its own coverage and receipts, and a holdout mis-send blocks both cohorts', (t) => {
  const { assign, close, report, confirm } = fixture(t, { economics, verification })
  const ai = assign('ai', 'ai')
  const manual = assign('manual', 'manual')
  const control = assign('control', 'holdout')
  assign('later', 'manual', { at: start + 6 * hour })
  close([payment('ai', 'one', 30)], 6)
  assert.equal(report().mature?.impact.status, 'blocked')
  confirm([ai, manual])
  const result = report()
  assert.equal(result.impact.conversions, null)
  assert.equal(result.mature?.impact.manual, 1)
  assert.equal(result.mature?.impact.status, 'provisional')
  assert.equal(result.mature?.impact.roi, 14)
  confirm([control])
  assert.equal(report().impact.status, 'blocked')
  assert.equal(report().mature?.impact.status, 'blocked')
  assert.equal(report().mature?.impact.conversions, null)
})

test('Hermes daily observations bill a confirmed send once even after failure, but an attempt alone is free', (t) => {
  const { assign, close, report, s, b } = fixture(t, { economics, verification })
  assign('ai', 'ai')
  assign('manual', 'manual')
  assign('control', 'holdout')
  close([payment('ai', 'one', 30)])
  const daily = (player_key: string, delivery: NodeObservation['delivery']): NodeObservation => ({
    flow_uuid: 'flow',
    node_id: '1',
    action_id: 'email',
    day: dateKey(start),
    player_key,
    delivery,
  })
  s.tx(() => reconcile(s, b, [daily('ai', 'sent'), daily('manual', 'attempted')], s.now()))
  assert.equal(report().impact.costCents, null)
  for (let n = 0; n < 2; n++) {
    s.tx(() => reconcile(s, b, [daily('ai', 'failed'), daily('manual', 'failed')], s.now()))
    assert.equal(report().impact.costCents, 12)
    assert.equal(s.get('decision', 'ai', b.id)?.executions, undefined)
  }
})

test('only conversion gets the pre-planned validation, never revenue or ROI', (t) => {
  const { assign, close, report, confirm } = fixture(t, { economics, verification })
  const rows = []
  const events = []
  for (const [arm, size, converted] of [
    ['ai', 90, 50],
    ['manual', 90, 18],
    ['holdout', 20, 5],
  ] as const) {
    for (let n = 0; n < size; n++) {
      const player = arm + n
      const d = assign(player, arm)
      if (arm !== 'holdout') rows.push(d)
      if (n < converted) events.push(payment(player, player, 100))
    }
  }
  close(events)
  confirm(rows)
  const result = report()
  assert.equal(result.validation?.status, 'positive')
  assert.equal(result.impact.status, 'validated')
  assert.equal(result.impact.conversions, 32)
  assert.equal(result.impact.revenueCents, 3200)
  assert.match(result.impact.reasons.join(' '), /仅检验转化率/)
})
