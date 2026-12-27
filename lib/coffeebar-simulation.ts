import personalConfig from '../examples/coffeebar/policy.json'
import { check, revenueReward, schema, type Evaluation } from './domain'
import { choose, fitModel, random, type Observation } from './engine'
import { costFor, pricing } from './profit'

export const train = 80_000
export const test = 20_000
export const minSamples = 100
export const personal = schema.parse(personalConfig)
const uniform = schema.parse({ ...personal, revenue: undefined, algorithm: 'random' })
const upliftPolicy = (exploreBps: number, adaptive = false) =>
  schema.parse({
    ...personal,
    revenue: { ...personal.revenue, uplift: { minSamples, exploreBps, ...(adaptive && { adaptive }) } },
  })
const frozen = upliftPolicy(0)
const exploring = upliftPolicy(1000)
const protectedPolicy = upliftPolicy(0, true)
const adaptivePolicy = upliftPolicy(1000, true)
const behaviorLimits = {
  menu_views_30d: 19,
  coupon_click_pct_90d: 99,
  content_engagement_pct_30d: 99,
}
type Behavior = typeof behaviorLimits
export function individualPolicy(exploreBps: number, autoSegment: boolean) {
  return schema.parse({
    ...personal,
    features: [
      ...personal.features,
      ...Object.entries(behaviorLimits).map(([name, max]) => ({
        name,
        max,
        type: 'number',
        required: true,
        values: [],
      })),
    ],
    revenue: {
      ...personal.revenue,
      uplift: {
        minSamples,
        exploreBps,
        adaptive: true,
        individual: true,
        ...(autoSegment && { autoSegment }),
      },
    },
  })
}
export const actionIds = personal.actions.map((a) => a.id)
const prices = Object.fromEntries(actionIds.map((id) => [id, pricing(personal, id)]))

// Mirror the simulation assumptions and three RNG streams in scripts/coffeebar.ts,
// without running that script's CSV, report and workspace writers. Check the full
// historical baseline allocations, earnings and payments after the last trial.
export const segments = [
  { id: 'first', share: 25, rates: [0.175, 0.115, 0, 0.21, 0.095], tickets: [18, 23, 28, 34] },
  { id: 'near', share: 18, rates: [0.21, 0.3, 0, 0.32, 0.205], tickets: [26, 35, 42, 52] },
  { id: 'basket', share: 17, rates: [0.195, 0.192, 0.32, 0.33, 0.16], tickets: [19, 26, 34, 46, 59] },
  { id: 'sleep', share: 22, rates: [0.048, 0.046, 0, 0.12, 0.03], tickets: [20, 24, 29, 36] },
  { id: 'regular', share: 18, rates: [0.36, 0.365, 0, 0.413, 0.38], tickets: [24, 30, 34, 45, 52] },
].map((s, i) => ({ ...s, name: personal.features[0].values[i] }))
check(
  actionIds.join(',') === 'menu,member,cart,gift,no_action' &&
    personal.features[0].name === 'customer_stage' &&
    personal.hours === 72,
  'COFFEE_SCHEMA',
)

export type CoffeeScenario = 'base' | 'higher' | 'lower' | 'heterogeneous' | 'weak' | 'placebo' | 'mixed'
const redemption = 0.8
export function simulator(seed: number, scenario: CoffeeScenario) {
  const direction = scenario === 'higher' ? 1 : scenario === 'lower' ? -1 : 0
  const strength = scenario === 'heterogeneous' ? 1 : scenario === 'weak' ? 1 / 3 : 0
  const mixed: Record<string, number> = { first: 1, near: 1, basket: 0, sleep: 1 / 3, regular: 1 / 3 }
  const profile = random(seed)
  const response = random(seed + 1)
  const decision = random(seed + 2)
  // Independent of all three historical streams, including in the placebo.
  const history = random(seed + 3)
  function member() {
    let bin = 1 + Math.floor(profile() * 100)
    const segment = segments.find((s) => (bin -= s.share) <= 0)!
    if (segment.id !== 'first') profile() // order count
    if (segment.id !== 'basket') profile() // inactivity
    profile() // membership progress
    const push = profile() < 0.73
    const features = {
      customer_stage: segment.name,
      push_allowed: push,
      email_allowed: profile() < 0.61,
      cart_allowed: push && segment.id === 'basket',
      sms_allowed: profile() < 0.46,
    }
    profile() // cumulative spend
    const behavior: Behavior = {
      menu_views_30d: Math.floor(history() * 20),
      coupon_click_pct_90d: Math.floor(history() * 100),
      content_engagement_pct_30d: Math.floor(history() * 100),
    }
    return { segment, features, behavior, draw: Math.floor(decision() * 2 ** 32) }
  }
  function ratesFor({ id, rates }: (typeof segments)[number], smsAllowed: boolean, b: Behavior) {
    // Sensitivity only. SMS eligibility is a pre-treatment signal. Shift every
    // available action equally, including no_action. The shift is centered at
    // zero in expectation because SMS opt-in probability is 0.46 in each stage.
    const shift = direction * (smsAllowed ? 0.54 : -0.46) * (id === 'sleep' ? 0.05 : 0.1)
    // All behavior effects have zero mean within each stage and eligibility
    // profile. The inputs are independent and centered, including in products.
    // Browsing lifts organic demand. Discounts help price-sensitive members,
    // with less incremental effect among frequent menu visitors.
    const scale = (scenario === 'mixed' ? mixed[id] : strength) * (id === 'sleep' ? 0.3 : 1)
    const x = (2 * b.menu_views_30d) / 19 - 1
    const y = (2 * b.coupon_click_pct_90d) / 99 - 1
    const z = (2 * b.content_engagement_pct_30d) / 99 - 1
    const effects = scale && [
      0.065 * z - 0.025 * y - 0.015 * x * z, // menu
      0.025 * x + 0.03 * z + 0.02 * x * z, // member
      0.035 * x + 0.025 * y - 0.02 * x * y, // cart
      0.1 * y - 0.05 * x - 0.025 * z + 0.02 * x * y, // gift
      0, // no_action
    ]
    return (action: string) => {
      const i = actionIds.indexOf(action)
      const rate = rates[i] + shift + (effects ? scale * (0.04 * x + effects[i]) : 0)
      check(rate >= 0 && rate <= 1, 'COFFEE_PROBABILITY')
      return rate
    }
  }
  function outcome({ tickets }: (typeof segments)[number], probability: (action: string) => number) {
    const roll = response()
    const ticket = tickets[Math.floor(response() * tickets.length)] * 100
    const redeemed = response() < redemption
    response() // payment delay within 72 hours
    return (action: string) => {
      const paid = roll < probability(action)
      const gross = paid ? ticket : 0
      const giftCents = paid && redeemed && action === 'gift' ? prices[action].giftCents : 0
      const cost = costFor(prices[action], 1, Number(paid), { giftCents }).totalCents
      return { gross, cost, net: gross - cost, giftCents }
    }
  }
  return { member, outcome, ratesFor }
}

// The oracle is a conditional mean, never the maximum of realized outcomes.
// Condition only on pre-decision inputs and the action, never the user's
// eventual ticket, purchase or redemption.
export function expectedNet(meanTicketCents: number, action: string, probability: number) {
  const price = prices[action]
  const costs = costFor(price, 1, probability, { giftCents: price.giftCents * redemption })
  return probability * meanTicketCents - costs.totalCents
}

function behaviorBin(b: Behavior) {
  return (
    Number(b.menu_views_30d >= 10) +
    2 * Number(b.coupon_click_pct_90d >= 50) +
    4 * Number(b.content_engagement_pct_30d >= 50)
  )
}

export function coffeeSimulation(
  seed: number,
  scenario: CoffeeScenario,
  evaluateIndividual = false,
  evaluateAuto = false,
) {
  const { member, outcome, ratesFor } = simulator(seed, scenario)
  const counts = new Map<string, Observation>()
  const raw: Observation[] | undefined = evaluateIndividual || evaluateAuto ? [] : undefined
  const grouped = new Map<string, { sum: number; n: number }>()
  function recordCell(key: string, net: number) {
    const cell = grouped.get(key) ?? { sum: 0, n: 0 }
    cell.sum += net
    cell.n++
    grouped.set(key, cell)
  }
  let usable = 0
  for (let i = 0; i < train; i++) {
    const { segment, features, behavior, draw } = member()
    const e = choose(uniform, features, { id: 'M000', params: {} }, draw)
    // Observe only the selected arm, even when it was no_action.
    const { action } = e
    const { gross, net, giftCents } = outcome(
      segment,
      ratesFor(segment, features.sms_allowed, behavior),
    )(action)
    if (e.blocked) continue
    usable++
    const arm = segment.id + '/' + action
    recordCell(arm, net)
    recordCell(arm + '/' + behaviorBin(behavior), net)
    // Include eligibility in the compression key. Each repetition represents
    // a distinct member with identical response, cost and randomization odds.
    const candidates = actionIds.filter((a) => !e.excluded[a])
    const key = [arm, gross, giftCents, ...candidates].join('/')
    let row = counts.get(key)
    if (row) row.weight!++
    else {
      row = {
        action,
        features,
        fold: false,
        weight: 1,
        value: revenueReward(gross, personal.revenue!.capCents),
        paidCosts: { giftCents },
        uplift: { action, probability: 1 / candidates.length, candidates, exploring: true },
      }
      counts.set(key, row)
    }
    // Never share the frequency weight or another member's behavior. Only the
    // observed response, realized costs and randomization metadata are shared.
    raw?.push({
      action,
      features: { ...features, ...behavior },
      fold: i % 2 === 0,
      value: row.value,
      paidCosts: row.paidCosts,
      uplift: row.uplift,
    })
  }
  const rows = [...counts.values()]
  check(rows.reduce((acc, r) => acc + r.weight!, 0) === usable, 'TRAINING_INVALID')
  const previous = { id: 'M001', ...fitModel(personal, rows) }
  const model = { id: 'M001', ...fitModel(frozen, rows) }
  function trainIndividual(rows: Observation[], autoSegment: boolean) {
    check(rows.length === usable, 'TRAINING_INVALID')
    const off = individualPolicy(0, autoSegment)
    const live = individualPolicy(1000, autoSegment)
    return { off, live, fit: { id: 'M001', ...fitModel(off, rows) } }
  }
  const auto = raw && evaluateAuto ? trainIndividual(raw, true) : undefined
  // The full-sample response model is identical. Only the auto policy reads
  // the additional validation summaries, so the baseline needn't fit twice.
  const individual =
    raw &&
    (auto
      ? { off: individualPolicy(0, false), live: individualPolicy(1000, false), fit: auto.fit }
      : trainIndividual(raw, false))

  function bestObserved(stage: string, candidates: string[], bin?: number) {
    let selected = 'no_action',
      best = -Infinity
    for (const id of candidates) {
      const key = stage + '/' + id
      const fine = bin === undefined ? undefined : grouped.get(key + '/' + bin)
      const cell = fine && fine.n >= minSamples ? fine : grouped.get(key)
      check(cell && cell.n > 0, 'COFFEE_HISTORY')
      if (cell.sum / cell.n > best) {
        selected = id
        best = cell.sum / cell.n
      }
    }
    return selected
  }

  // Frozen decisions and the stage lookup have only 5 x 8 possible inputs.
  // Randomized policies must keep each person's own decision seed.
  const cached = new Map<
    string,
    { main: Evaluation; stage: string; fine: string[]; candidates: string[]; protectedAction: string }
  >()
  function next() {
    const { segment, features, behavior, draw } = member()
    const key = segment.id + +features.push_allowed + +features.email_allowed + +features.sms_allowed
    let assignment = cached.get(key)
    if (!assignment) {
      const main = choose(frozen, features, model, draw)
      const candidates = actionIds.filter((id) => !main.excluded[id])
      const stage = bestObserved(segment.id, candidates)
      const fine = Array.from({ length: 8 }, (_, bin) => bestObserved(segment.id, candidates, bin))
      const protectedAction = choose(protectedPolicy, features, model, draw).action
      assignment = { main, stage, fine, candidates, protectedAction }
      cached.set(key, assignment)
    }
    const { main, stage, candidates, protectedAction } = assignment
    const original = main.blocked ? main : choose(personal, features, previous, draw)
    const live = main.blocked ? main : choose(exploring, features, model, draw)
    const adaptive = main.blocked ? main : choose(adaptivePolicy, features, model, draw)
    function decide(pair: ReturnType<typeof trainIndividual>) {
      const input = { ...features, ...behavior }
      const decision = main.blocked ? main : choose(pair.live, input, pair.fit, draw)
      const exploring = !!decision.uplift?.exploring
      // Both policies use the same greedy decision. Only an exploration draw
      // requires another inference to get the unobserved greedy choice.
      const off = exploring ? choose(pair.off, input, pair.fit, draw) : decision
      return { action: decision.action, off: off.action, exploring, uplift: decision.uplift }
    }
    const personalChoice = individual && decide(individual)
    const autoChoice = auto && decide(auto)
    const explored = !!live.uplift?.exploring
    check(
      main.blocked ||
        (main.uplift && !main.uplift.exploring && (explored || live.action === main.action)),
      'COFFEE_EXPLORATION',
    )
    // In the original generator only sleep has >=21 inactive days and
    // only near has >=85% progress. Both tests keep the original priorities.
    const rules = features.cart_allowed
      ? 'cart'
      : segment.id === 'sleep' && features.sms_allowed
        ? 'gift'
        : segment.id === 'near' && features.email_allowed
          ? 'member'
          : features.push_allowed
            ? 'menu'
            : 'no_action'
    const choices = {
      uplift: main.action,
      explore10: live.action,
      stage,
      personal: original.action,
      rules,
      none: 'no_action',
      protected: protectedAction,
      adaptive: adaptive.action,
      fine: assignment.fine[behaviorBin(behavior)],
      ...(personalChoice && { individual: personalChoice.action, individualOff: personalChoice.off }),
      ...(autoChoice && { auto: autoChoice.action, autoOff: autoChoice.off }),
    }
    check(
      Object.values(choices).every((a) => candidates.includes(a)),
      'ACTION_INELIGIBLE',
    )
    // All decisions are complete. Only the simulator sees these rates.
    const probability = ratesFor(segment, features.sms_allowed, behavior)
    const mean = (100 * segment.tickets.reduce((a, b) => a + b)) / segment.tickets.length
    return {
      segment,
      behavior,
      main,
      choices,
      candidates,
      explored,
      adaptiveExplored: !!adaptive.uplift?.exploring,
      adaptiveRate: adaptive.uplift?.actualExploreRate ?? 0,
      individualExplored: personalChoice?.exploring,
      autoExplored: autoChoice?.exploring,
      gate: autoChoice?.uplift?.segmentGate,
      autoRate: autoChoice && (autoChoice.uplift?.actualExploreRate ?? 0),
      evaluate: outcome(segment, probability),
      expected: (action: string) => expectedNet(mean, action, probability(action)),
    }
  }
  return { usable, next }
}
