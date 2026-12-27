import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coffeeSimulation, test as testMembers } from '../lib/coffeebar-simulation'
import { simulateCoffeeRound, type CoffeeArm } from '../lib/evaluation-coffee'

const seed = 20261226 + 10007
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-7, actual + ' vs ' + expected)
}

test('CoffeeBar preserves all six original policies and bills new arms under the same oracle', () => {
  const totals: Partial<Record<CoffeeArm, number[]>> = {}
  let rows = 0,
    forced = 0,
    redeemed = 0,
    nonRedeemers = 0,
    limited = 0
  const usable = simulateCoffeeRound(
    seed,
    'base',
    ({ byArm, segment, eligible, oracleCents, behavior }) => {
      rows++
      assert.equal(behavior, undefined)
      assert.ok(!Object.hasOwn(byArm, 'individual') && !Object.hasOwn(byArm, 'individualOff'))
      assert.equal(byArm.none.action, 'no_action')
      if (!eligible) {
        forced++
        assert.equal(oracleCents, byArm.none.expectedCents)
      }
      let ticket = 0
      for (const id of Object.keys(byArm) as CoffeeArm[]) {
        const { action, grossCents, costCents, expectedCents } = byArm[id]!
        assert.ok(expectedCents <= oracleCents)
        if (!eligible) assert.equal(action, 'no_action')
        if (action === 'cart') assert.equal(segment, '加购未付')
        if (grossCents) {
          if (ticket) assert.equal(grossCents, ticket)
          ticket = grossCents
        }
        if (action === 'gift') {
          assert.ok(costCents === 6 || (grossCents > 0 && costCents === 906))
          if (costCents === 906) redeemed++
          else if (grossCents > 0) nonRedeemers++
        } else assert.equal(costCents, action === 'no_action' ? 0 : action === 'member' ? 2 : 1)
        const m = (totals[id] ??= [0, 0, 0])
        m[0] += Number(grossCents > 0)
        m[1] += grossCents
        m[2] += costCents
      }
      // For regulars no action always beats a paid contact. For a first-time
      // buyer the best unconditional option (menu) may not be available.
      if (segment === '高频熟客') close(oracleCents, 3700 * 0.38)
      if (segment === '首单新客') {
        const bestPush = 2575 * 0.175 - 1
        if (byArm.rules.action === 'menu') close(oracleCents, bestPush)
        else if (eligible) {
          limited++
          assert.ok(oracleCents < bestPush)
        }
      }
    },
  )
  assert.deepEqual([usable, rows, forced], [75521, 20000, 1161])
  assert.ok(redeemed && nonRedeemers && limited)
  // seed 20271233 from the archived 20-round table, plus the original rule replay.
  // Entries are payers, gross cents, cost cents.
  const { protected: guarded, adaptive, fine, ...original } = totals
  assert.ok(guarded && adaptive && fine)
  assert.deepEqual(original, {
    uplift: [4509, 15579100, 555994],
    stage: [4509, 15579100, 555994],
    personal: [4508, 15574000, 575792],
    rules: [4209, 14573600, 211670],
    none: [3167, 11164900, 0],
    explore10: [4421, 15281100, 545220],
  })
})

test('the placebo exactly replays base outcomes and adaptive decisions outside and inside exploration', () => {
  const { next } = coffeeSimulation(seed, 'base')
  const placebo = coffeeSimulation(seed, 'placebo', true)
  let explored = 0,
    reduced = 0
  for (let i = 0; i < testMembers; i++) {
    const { choices, behavior, adaptiveExplored, adaptiveRate, candidates, expected, evaluate } = next()
    const replay = placebo.next()
    const { individual, individualOff, ...other } = replay.choices
    assert.ok(individual && individualOff)
    assert.deepEqual(other, choices)
    assert.deepEqual(replay.behavior, behavior)
    assert.deepEqual(replay.candidates, candidates)
    assert.equal(replay.adaptiveExplored, adaptiveExplored)
    for (const id of candidates) {
      assert.equal(replay.expected(id), expected(id))
      assert.deepEqual(replay.evaluate(id), evaluate(id))
    }
    assert.ok(candidates.includes(choices.protected) && candidates.includes(choices.adaptive))
    assert.ok(adaptiveRate >= 0 && adaptiveRate <= 0.1)
    if (candidates.length === 1) {
      assert.equal(adaptiveRate, 0)
      assert.equal(adaptiveExplored, false)
    } else if (adaptiveRate < 0.1) reduced++
    if (adaptiveExplored) {
      assert.ok(adaptiveRate > 0)
      explored++
    } else assert.equal(choices.adaptive, choices.protected)
  }
  assert.ok(reduced > 0 && explored > 0)
})

test('same-stage effects are centered on historical rates and weak scales them by one third', () => {
  const weak = coffeeSimulation(seed, 'weak')
  const stageActions = new Map<string, string>()
  const fineActions = new Map<string, string>()
  const individualActions = new Map<string, Set<string>>()
  let draws = 0,
    members = 0
  const usable = simulateCoffeeRound(
    seed,
    'heterogeneous',
    ({ segment, behavior, byArm, oracleCents }) => {
      members++
      assert.ok(behavior)
      assert.ok(byArm.individualOff && byArm.individual)
      const { views, coupon, engagement, candidates } = behavior
      const matched = weak.next()
      assert.equal(segment, matched.segment.name)
      assert.deepEqual(candidates, matched.candidates)
      assert.deepEqual(matched.behavior, {
        menu_views_30d: views,
        coupon_click_pct_90d: coupon,
        content_engagement_pct_30d: engagement,
      })
      const group = [segment, ...candidates].join('/')
      const bin = [group, views >= 10, coupon >= 50, engagement >= 50].join('/')
      if (!stageActions.has(group)) stageActions.set(group, byArm.stage.action)
      if (!fineActions.has(bin)) fineActions.set(bin, byArm.fine.action)
      assert.equal(stageActions.get(group), byArm.stage.action)
      assert.equal(fineActions.get(bin), byArm.fine.action)
      if (!individualActions.has(group)) individualActions.set(group, new Set())
      individualActions.get(group)!.add(byArm.individualOff.action)
      if (byArm.individual.exploring) {
        draws++
        assert.ok(candidates.length > 1)
      } else assert.equal(byArm.individual.action, byArm.individualOff.action)
      const x = (2 * views) / 19 - 1,
        y = (2 * coupon) / 99 - 1,
        z = (2 * engagement) / 99 - 1
      const { rates, tickets, id } = matched.segment
      const mean = (100 * tickets.reduce((a, b) => a + b)) / tickets.length
      const expected: Record<string, number> = {}
      const offsets = {
        menu: 0.065 * z - 0.025 * y - 0.015 * x * z,
        member: 0.025 * x + 0.03 * z + 0.02 * x * z,
        cart: 0.035 * x + 0.025 * y - 0.02 * x * y,
        gift: 0.1 * y - 0.05 * x - 0.025 * z + 0.02 * x * y,
        no_action: 0,
      }
      for (const [i, [action, effect]] of Object.entries(offsets).entries()) {
        if (!candidates.includes(action)) continue
        const fee = [1, 2, 1, 6, 0][i]
        const value = mean - (action === 'gift' ? 900 * 0.8 : 0)
        const delta = (0.04 * x + effect) * (id === 'sleep' ? 0.3 : 1)
        expected[action] = (rates[i] + delta) * value - fee
        close(matched.expected(action), (rates[i] + delta / 3) * value - fee)
      }
      close(oracleCents, Math.max(...Object.values(expected)))
      for (const outcome of Object.values(byArm)) close(outcome.expectedCents, expected[outcome.action])
    },
    true,
  )
  assert.equal(usable, 75521)
  assert.equal(members, testMembers)
  assert.ok(draws > 0)
  assert.ok([...individualActions.values()].some((actions) => actions.size > 1))
})

test('SMS opt-in shifts all legal outcomes equally in probability, including organic orders', () => {
  for (const scenario of ['higher', 'lower'] as const) {
    const shift = scenario === 'higher' ? 0.027 : -0.027
    let giftOffers = 0,
      net = 0
    simulateCoffeeRound(seed, scenario, ({ byArm, segment, oracleCents }) => {
      net += byArm.uplift.grossCents - byArm.uplift.costCents
      if (segment !== '沉默会员' || byArm.rules.action !== 'gift') return
      giftOffers++
      const giftValue = (0.12 + shift) * (2725 - 0.8 * 900) - 6
      close(byArm.none.expectedCents, (0.03 + shift) * 2725)
      close(byArm.rules.expectedCents, giftValue)
      close(oracleCents, giftValue)
    })
    assert.ok(giftOffers > 0)
    assert.equal(net, scenario === 'higher' ? 14952306 : 15061206)
  }
})
