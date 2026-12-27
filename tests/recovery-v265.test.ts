import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, v262Defaults, v265Defaults } from '../lib/domain'
import { fitModel, choose, type Observation } from '../lib/engine'
import { policies } from '../scripts/value-trial'

const p = policies('restore').v250
const ids = p.actions.map((a) => a.id)
const features = { allowed: true, member: true, intent: 50 }

function arm(
  date: number,
  action: string,
  n: number,
  paid: number,
  probability = 1 / 3,
  intent = 50,
): Observation[] {
  return [n - paid, paid].flatMap((weight, i) =>
    weight
      ? [
          {
            action,
            features: { ...features, intent },
            weight,
            fold: false,
            at: day * date,
            value: i * 0.3,
            uplift: {
              action,
              probability,
              candidates: ids,
              exploring: probability < 0.5,
              actualExploreRate: probability === 1 / 3 ? 1 : 0.03,
            },
          },
        ]
      : [],
  )
}
const good = [
  ...arm(0, 'sms', 1500, 600),
  ...arm(0, 'no_action', 1500, 150),
  ...arm(0, 'email', 1500, 300),
]
function fit(rows: Observation[], adaptive = true) {
  const policy = structuredClone(p)
  policy.revenue!.uplift!.v250 = adaptive ? v265Defaults : v262Defaults
  const model = fitModel(schema.parse(policy), rows)
  const e = choose(policy, features, { id: 'model', ...model }, 69)
  const state = Object.values(model.uplift!)[0].sms.value!
  return { state, e }
}

test('V2.6.5 requires joint attribution and never silently changes a prior version', () => {
  const q = structuredClone(p)
  q.revenue!.uplift!.v250 = { ...v265Defaults, integrated: false }
  assert.throws(() => schema.parse(q))
  const old = fit(good, false).e
  const next = fit(good).e
  assert.equal(next.uplift?.v250?.adaptive, true)
  assert.equal(old.uplift?.v250?.adaptive, undefined)
  assert.equal(old.uplift?.probability, next.uplift?.probability)
  assert.deepEqual(old.scores, next.scores)
})

test('loss of overlap cannot hide an abrupt drop from the factual safety check', () => {
  const outage = [
    ...arm(1, 'sms', 500, 10, 0.98),
    ...arm(1, 'sms', 4, 0, 0.01),
    ...arm(1, 'no_action', 15, 2, 0.01),
  ]
  const rows = [...good, ...outage]
  assert.equal(fit(rows, false).state.state, 'stable')
  const { state, e } = fit(rows)
  assert.equal(state.state, 'decline')
  assert.equal(e.uplift!.v250!.best, 'email')
  assert.ok(e.uplift!.explorationShares!.sms > 0)
  assert.ok(e.uplift!.actualExploreRate! <= 0.02)
  assert.equal(fit(good).state.state, 'stable')
  assert.equal(fit([...good, ...outage.map((o) => ({ ...o, donor: true }))]).state.state, 'stable')
  assert.equal(
    fit([...good, ...outage.map((o) => ({ ...o, features: { ...features, intent: 75 } }))]).state.state,
    'stable',
  )
  assert.equal(fit([...good, ...arm(1, 'sms', 25, 0, 0.98)]).state.state, 'stable')
})

test('regular traffic after a rebound is supported by fresh local outcomes and can be withdrawn', () => {
  const outage = [...arm(1, 'sms', 1200, 24, 0.98), ...arm(1, 'no_action', 20, 2, 0.01)]
  const probe = [...arm(2, 'sms', 40, 16, 0.01), ...arm(2, 'no_action', 20, 2, 0.01)]
  const ramp = [...arm(3, 'sms', 1000, 350, 0.98), ...arm(3, 'no_action', 20, 2, 0.01)]
  const rows = [...good, ...outage, ...probe, ...ramp]
  const { state, e } = fit(rows)
  assert.equal(state.state, 'recovered')
  assert.ok(state.localRecovery)
  assert.ok(Math.abs(state.short.treated!.n - 1000) < 1e-6)
  assert.ok(Math.abs(state.short.treated!.pay - 0.35) < 1e-6)
  assert.equal(e.uplift!.v250!.best, 'sms')
  assert.equal(fit([...good, ...outage, ...probe]).state.state, 'decline')
  const second = fit([...rows, ...arm(4, 'sms', 1200, 12, 0.98), ...arm(4, 'no_action', 20, 2, 0.01)])
  assert.equal(second.state.state, 'decline')
  assert.equal(second.e.uplift!.v250!.best, 'email')
  const noControl = fit(rows.filter((o) => o.action !== 'no_action' || o.at === 0))
  assert.ok(!noControl.state.localRecovery)
  assert.notEqual(noControl.e.uplift!.v250!.best, 'sms')
})
