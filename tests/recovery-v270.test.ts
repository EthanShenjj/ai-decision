import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  day,
  schema,
  v265Defaults,
  v270Defaults,
  v280Defaults,
  v295Defaults,
  v296Defaults,
} from '../lib/domain'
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
function fit(
  rows: Observation[],
  options: typeof v265Defaults & { responsive?: boolean; intelligent?: boolean } = v270Defaults,
) {
  const policy = structuredClone(p)
  policy.revenue!.uplift!.v250 = options
  const model = fitModel(schema.parse(policy), rows)
  const e = choose(policy, features, { id: 'test', ...model }, 69)
  const state = Object.values(model.uplift!)[0].sms.value!
  return { state, e }
}
test('new versions require their prerequisites and old policies do not decay silently', () => {
  assert.throws(() => fit(good, { ...v280Defaults, responsive: false }))
  assert.throws(() => fit(good, { ...v270Defaults, adaptive: false }))
  const series = [...arm(0, 'sms', 100, 20), ...arm(90, 'sms', 100, 50)]
  const old = fit(series, v265Defaults).state.short.treated!
  const next = fit(series).state.short.treated!
  assert.ok(Math.abs(old.pay - 0.35) < 1e-8)
  assert.ok(Math.abs(next.pay - 0.4) < 1e-8)
  assert.ok(Math.abs(next.n - 180) < 1e-8)
  assert.deepEqual(fit(series, v280Defaults).state, fit(series).state)
})
test('thin probes require repeated paying days, local controls and retractable evidence', () => {
  const low = [...good, ...arm(1, 'sms', 180, 4, 0.98)]
  const controls = [...arm(1, 'no_action', 6, 1, 0.01), ...arm(2, 'no_action', 4, 0, 0.01)]
  const first = arm(2, 'sms', 4, 2, 0.01)
  const second = arm(3, 'sms', 4, 2, 0.01)
  const two = [...low, ...controls, ...first, ...second]
  assert.equal(fit(two).state.state, 'decline')
  const peer = two.map((r) => ({ ...r, features: { ...features, member: false } }))
  const joint = fit([...two, ...peer])
  assert.ok(Math.abs(joint.state.sparseRecovery!.treatedN - 8) < 1e-6)
  assert.equal(joint.e.uplift!.v250!.best, 'sms')
  const flat = peer.map((r) => (r.action === 'sms' && r.at! >= 2 * day ? { ...r, value: 0 } : r))
  assert.equal(fit([...two, ...flat]).state.state, 'decline')
  const third = arm(4, 'sms', 4, 2, 0.01)
  const rows = [...two, ...third]
  const { state, e } = fit(rows)
  assert.equal(state.state, 'recovered')
  assert.ok(Math.abs(state.sparseRecovery!.treatedN - 12) < 1e-6)
  assert.equal(state.short.donorWeight, 0)
  assert.equal(e.uplift!.v250!.best, 'sms')
  assert.deepEqual(e.uplift!.v250!.sparse, ['sms'])
  assert.ok(e.uplift!.actualExploreRate! <= 0.02)
  assert.equal(fit(rows, v265Defaults).state.state, 'decline')
  for (const insufficient of [
    [...low, ...first, ...second, ...third],
    [...low, ...controls, ...arm(2, 'sms', 8, 4, 0.01)],
    [...low, ...controls, ...first, ...arm(3, 'sms', 2, 1, 0.01)],
    [...low, ...controls, ...first, ...second.map((f) => ({ ...f, donor: true }))],
    [...rows, ...arm(5, 'sms', 180, 2, 0.98)],
    [...rows, ...arm(7, 'email', 100, 20)],
  ]) {
    const result = fit(insufficient, v280Defaults)
    assert.equal(result.state.sparseRecovery, undefined)
    assert.notEqual(result.e.uplift!.v250!.best, 'sms')
  }
})

test('V2.9.5 slows quiet probes and requires independent local evidence to ramp', () => {
  const quiet = [
    ...good,
    ...arm(1, 'sms', 180, 4, 0.98),
    ...arm(1, 'no_action', 6, 1, 0.01),
    ...[2, 3, 4].flatMap((d) => [...arm(d, 'sms', 3, 0, 0.01), ...arm(d, 'no_action', 3, 0, 0.01)]),
  ]
  const old = fit(quiet, v280Defaults)
  const low = fit(quiet, v295Defaults)
  assert.equal(low.state.state, 'decline')
  assert.equal(low.state.conserving, true)
  assert.ok(low.e.uplift!.actualExploreRate! < old.e.uplift!.actualExploreRate!)
  const first = [...quiet, ...arm(5, 'sms', 4, 2, 0.01)]
  const check = fit(first, v295Defaults)
  assert.equal(check.state.state, 'decline')
  assert.equal(check.state.focusProbe, true)
  assert.ok(check.e.uplift!.actualExploreRate! <= 0.02)
  assert.ok(check.e.uplift!.explorationShares!.sms > low.e.uplift!.explorationShares!.sms)
  const second = [...first, ...arm(6, 'sms', 4, 2, 0.01)]
  const peer = second.map((row) => ({ ...row, features: { ...features, member: false } }))
  assert.equal(fit(second, v295Defaults).state.state, 'decline')
  const goodPeer = fit([...second, ...peer], v295Defaults)
  assert.equal(goodPeer.state.state, 'recovered')
  assert.equal(goodPeer.e.uplift!.v250!.best, 'sms')
  assert.ok(goodPeer.e.uplift!.actualExploreRate! < check.e.uplift!.actualExploreRate!)
  const noLocalOrders = fit([...quiet, ...peer], v295Defaults)
  assert.equal(noLocalOrders.state.state, 'decline')
  assert.equal(noLocalOrders.state.sparseRecovery, undefined)
})

test('V2.9.6 uses repeated partial recoveries, preserves local vetoes and spends less after ramp', () => {
  const low = [...good, ...arm(1, 'sms', 180, 4, 0.98)]
  const controls = [...arm(1, 'no_action', 6, 1, 0.01), ...arm(2, 'no_action', 4, 0, 0.01)]
  const recent = [...arm(2, 'sms', 4, 1, 0.01), ...arm(3, 'sms', 4, 1, 0.01)]
  const cell = [...low, ...controls, ...recent]
  const peer = cell.map((r) => ({ ...r, features: { ...features, member: false } }))
  const joined = [...cell, ...peer]
  assert.equal(fit(joined, v295Defaults).state.state, 'decline')
  const { state, e } = fit(joined, v296Defaults)
  assert.equal(state.state, 'recovered')
  assert.equal(state.short.donorWeight, 0)
  assert.ok(Math.abs(state.sparseRecovery!.treatedN - 8) < 1e-6)
  assert.equal(e.uplift!.v250!.best, 'sms')
  assert.ok(Math.abs(e.uplift!.actualExploreRate! - 0.007) < 1e-8)
  for (const rejected of [
    cell,
    [...low, ...recent, ...peer],
    [...low, ...controls, ...peer],
    [...cell, ...peer.map((r) => ({ ...r, donor: true }))],
    [...joined, ...arm(4, 'sms', 180, 1, 0.98)],
  ])
    assert.equal(fit(rejected, v296Defaults).state.sparseRecovery, undefined)
})
