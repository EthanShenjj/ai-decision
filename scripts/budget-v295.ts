import assert from 'node:assert/strict'
import { emptyRules, sharedUnit } from '../lib/constraints'
import { day, schema, v280Defaults, v295Defaults } from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { costFor, pricing } from '../lib/profit'
import { usageReader } from '../lib/quota'
import { Store } from '../lib/store'
import { pace } from './pay-comparison'
import { policies, start } from './value-trial'

const daily = 1200
const budget = 9600
const amounts = { sms: 1450, email: 1680, no_action: 1430 }
const features = { allowed: true, member: false, intent: 50 }
type Arm = keyof typeof amounts
type Scene = 'sms' | 'email'

// Keep daily capacity and observed learning data identical. Historical
// assignments are stratified random, and all arms are observed at equal rates.
// The old plan reserves 48 yuan per channel. Shared assignment prices are
// fixed at 20 and 5 cents, with the redeemed SMS coupon in realized net only.
function compare(seed: number, scene: Scene) {
  const rates =
    scene === 'sms'
      ? { sms: 0.31, email: 0.22, no_action: 0.1 }
      : { sms: 0.22, email: 0.31, no_action: 0.1 }
  const candidates = Object.keys(rates) as Arm[]
  const observations: Observation[] = []
  for (const action of candidates) {
    for (const paid of [false, true]) {
      observations.push({
        features,
        action,
        weight: Math.round(1000 * (paid ? rates[action] : 1 - rates[action])),
        value: paid ? amounts[action] / 5000 : 0,
        at: start - 2 * day,
        fold: false,
        uplift: {
          action,
          candidates,
          probability: 1 / 3,
          exploring: true,
          actualExploreRate: 1,
        },
      })
    }
  }
  function run(shared: boolean) {
    const next = policies('stable').v250
    next.revenue!.uplift!.v250 = shared ? { ...v295Defaults, sharedDailyCents: budget } : v280Defaults
    if (!shared)
      next.rules = {
        ...emptyRules(),
        budgets: [
          { action: 'sms', dailyCents: budget / 2, unitCents: 20 },
          { action: 'email', dailyCents: budget / 2, unitCents: 5 },
        ],
      }
    const p = schema.parse(next)
    const model = { id: 'fixed', ...fitModel(p, observations) }
    const result = {
      n: daily,
      paid: 0,
      net: 0,
      spent: 0,
      sms: 0,
      email: 0,
      no_action: 0,
      explorationCents: 0,
    }
    const outcomes = random(seed)
    const allocations = random(seed + 1)
    const s = new Store('simulation', ':memory:')
    try {
      // The usage snapshot is advanced in decision order. No payments arrive
      // until after this day, so neither model sees test labels during replay.
      const usage = usageReader(s, p, start)
      for (let i = 0; i < daily; i++) {
        const at = start + Math.floor((i * day) / daily)
        const e = choose(
          p,
          features,
          model,
          Math.floor(allocations() * 2 ** 32),
          usage.read('u' + i),
          undefined,
          at,
        )
        const action = e.action as Arm
        const paid = Number(outcomes() < rates[action])
        const cost = costFor(pricing(p, action), 1, paid).totalCents
        result[action]++
        result.paid += paid
        result.net += paid * amounts[action] - cost
        result.spent += sharedUnit(p, action)
        if (e.uplift?.exploring) result.explorationCents += cost
        usage.add(action)
        assert.ok(result.spent <= budget)
        if (i % 32 === 0) pace()
      }
      if (shared) assert.equal(usage.read('end').shared?.spentCents, result.spent)
      else {
        assert.ok(result.sms * 20 <= budget / 2)
        assert.ok(result.email * 5 <= budget / 2)
      }
      return result
    } finally {
      s.db.close()
      pace()
    }
  }
  return { v280: run(false), v295: run(true) }
}

export function runBudget(seed: number) {
  return { seed, daily, budget, scenes: { sms: compare(seed, 'sms'), email: compare(seed, 'email') } }
}
