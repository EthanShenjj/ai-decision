// CoffeeBar is a business setting. All demand, permissions and reactions below
// are generated, and the outcome simulator is never an input to choose().
import { actionIds, personal as original, segments } from './coffeebar-simulation'
import { choose, fitModel, random, type Observation } from './engine'
import { check, day, revenueReward, schema } from './domain'
import { pricing } from './profit'
import { cuts, type Channel, type Totals } from './member-contract'

export const study = { seed: 49172026, split: 278901, n: 100000, warm: 80000, weeks: 13 }
export const start = Date.UTC(2026, 0, 1)
export const stamp = (d: number) => new Date(start + d * day).toISOString()
export const cohortKey = (i: number) => 'CB90-' + String(i + 1).padStart(6, '0')
export const daily = segments.map((s) => 1 - (1 - s.rates[4]) ** (1 / 3))
// Returning customers can leave any of the five entry segments.
const returning = {
  id: 'returning',
  name: '普通回购',
  share: 0,
  rates: [0.17, 0.18, 0, 0.235, 0.14],
  tickets: [],
}
const personal = schema.parse({
  ...original,
  features: original.features.map((f) =>
    f.name === 'customer_stage' ? { ...f, values: [...f.values, returning.name] } : f,
  ),
})
const prices = Object.fromEntries(actionIds.map((id) => [id, pricing(personal, id)]))
const limit = personal.revenue!.capCents
const route: Record<string, Channel> = { menu: 'push', cart: 'push', member: 'email', gift: 'sms' }
const optout = { push: 0.002, email: 0.0012, sms: 0.005 }
const delivered = { push: 0.97, email: 0.985, sms: 0.96 }
const slot = (d: number) => (d < 3 ? 0 : d < 7 ? 1 : d < 30 ? 2 : d < 60 ? 3 : 4)
const round = (n: number, r: () => number) => Math.floor(n * r())
export function sums(): Totals {
  return { gross: 0, refund: 0, orders: 0, organic: 0, subsidy: 0, channel: 0 }
}
export function period() {
  const empty = () => ({ push: 0, email: 0, sms: 0 })
  return { ...sums(), sent: empty(), delivered: empty(), out: { push: '', email: '', sms: '' } }
}
export type Period = ReturnType<typeof period>
export const value = (p: Totals) => p.gross - p.refund - p.channel - p.subsidy
type Order = { origin: number; cents: number; refunded: boolean }
type Mask = Record<Channel, boolean>
type Segment = (typeof segments)[number]
export type Profile = {
  i: number
  stream: number
  group: Segment
  initial: Mask
  last: number
  progress: number
  orders: number
  discount: number
  sensitive: number
  demand: (Order | undefined)[]
}
// Different seeds for assignment, natural purchase intervals, and weekly shocks.
// Demand is a renewal process with geometric intervals and persistent heterogeneity.
// Give each original order a fixed identity, price and reversal, even when moved.
export function profile(i: number, seed = study.seed): Profile {
  const stream = (Math.imul(i + 1, 0x9e3779b1) ^ seed) >>> 0
  const r = random(stream),
    q = random(stream ^ 0x5fc87121)
  let bin = round(100, r)
  const ix = segments.findIndex((s) => (bin -= s.share) < 0)
  const group = segments[ix],
    id = group.id
  const initial = { push: r() < 0.73, email: r() < 0.61, sms: r() < 0.46 }
  const orders = id === 'first' ? 1 : id === 'regular' ? 20 + round(71, r) : 2 + round(18, r)
  const last = -(id === 'basket'
    ? 0
    : id === 'sleep'
      ? 21 + round(70, r)
      : id === 'regular'
        ? round(4, r)
        : 1 + round(14, r))
  const progress =
    id === 'near' ? 85 + round(15, r) : id === 'first' ? 5 + round(21, r) : 10 + round(75, r)
  const demand: (Order | undefined)[] = Array(101)
  const logMiss = Math.log1p(-daily[ix] * (0.65 + 0.7 * r()))
  for (let d = -1; (d += 1 + Math.floor(Math.log1p(-q()) / logMiss)) < demand.length;) {
    demand[d] = {
      origin: d,
      cents: group.tickets[round(group.tickets.length, q)] * 100,
      refunded: q() < 0.018,
    }
  }
  return {
    i,
    stream,
    group,
    initial,
    last,
    progress,
    orders,
    discount: 0.6 + 0.8 * r(),
    sensitive: 0.5 + r(),
    demand,
  }
}
export function begin(p: Profile) {
  return {
    allowed: { ...p.initial },
    last: p.last,
    progress: p.progress,
    orders: p.orders,
    fatigue: 0,
    dependency: 0,
    demand: p.demand.slice(),
    advanced: 0,
    extra: 0,
    lost: 0,
  }
}
export type Journey = ReturnType<typeof begin>
export type Scenario = { response: number; advance: number; fatigue: number }
export const baseline: Scenario = { response: 1, advance: 0.6, fatigue: 1 }
export function weeklyInput(p: Profile, j: Journey, week: number) {
  const days = week * 7 - j.last
  const cart =
    week === 0
      ? p.group.id === 'basket'
      : days < 21 && random(p.stream ^ Math.imul(week, 42137))() < 0.12
  const s =
    week === 0
      ? p.group
      : cart
        ? segments[2]
        : days >= 21
          ? segments[3]
          : j.progress >= 85
            ? segments[1]
            : j.orders === 1
              ? segments[0]
              : j.orders >= 20
                ? segments[4]
                : returning
  const features = {
    customer_stage: s.name,
    push_allowed: j.allowed.push,
    email_allowed: j.allowed.email,
    sms_allowed: j.allowed.sms,
    cart_allowed: j.allowed.push && cart,
  }
  const rule = features.cart_allowed
    ? 'cart'
    : days >= 21 && j.allowed.sms
      ? 'gift'
      : j.progress >= 85 && j.allowed.email
        ? 'member'
        : j.allowed.push
          ? 'menu'
          : 'no_action'
  return { s, features, rule, days, cart }
}
type Input = ReturnType<typeof weeklyInput>
export type Receipt = {
  day: number
  id: number
  gross: number
  refund: number
  gift: number
  kind: 'natural' | 'advance' | 'new'
}
export type Week = {
  action: string
  sent: boolean
  arrived: boolean
  bill: number
  gift: number
  gross: number
  refund: number
  withdrawal: string
}
export function simulateWeek(
  p: Profile,
  j: Journey,
  week: number,
  input: Input,
  action: string,
  scenario: Scenario = baseline,
  periods?: Period[],
  onOrder?: (receipt: Receipt) => void,
): Week {
  const d = week * 7
  const idx = actionIds.indexOf(action),
    channel = route[action]
  check(
    idx >= 0 && (!channel || j.allowed[channel]) && (action !== 'cart' || input.cart),
    'BAD_LIFETIME_ACTION',
  )
  const rng = random(p.stream ^ Math.imul(week + 3, 0x5bd1e995))
  // Fixed draw order, including for the untreated path. No branch can shift
  // another shock. Natural demand is shared until a path advances a purchase.
  const deliveryDraw = rng(),
    reaction = rng(),
    type = rng(),
    pickDay = rng(),
    ticket = rng(),
    refund = rng(),
    redeem = rng(),
    quit = rng()
  const sent = action !== 'no_action',
    arrived = sent && deliveryDraw < delivered[channel]
  const price = prices[action]
  const bill = price.smsCents + price.channelCents
  const record = periods?.[slot(d)]
  if (record && sent) {
    record.sent[channel]++
    record.channel += bill
    if (arrived) record.delivered[channel]++
  }
  const result: Week = { action, sent, arrived, bill, gift: 0, gross: 0, refund: 0, withdrawal: '' }
  const fatigue = j.fatigue,
    habit = j.dependency
  const isGift = arrived && action === 'gift'
  // Suppression is driven by past touches, before considering this week's offer.
  for (let t = d; t < Math.min(90, d + 7); t++) {
    const suppress = Math.min(
      0.75,
      scenario.fatigue * (0.009 * fatigue * p.sensitive + (isGift && t < d + 3 ? 0 : 0.04 * habit)),
    )
    if (rng() < suppress && j.demand[t]) {
      j.demand[t] = undefined
      j.lost++
    }
  }
  if (arrived) {
    const base = input.s.rates[4]
    const lift = (input.s.rates[idx] - base) * scenario.response * (isGift ? p.discount : 1)
    const first = j.demand.findIndex((o, t) => !!o && t >= d && t < d + 3)
    if (
      first < 0 &&
      lift > 0 &&
      reaction < (lift / (1 - base)) * Math.exp(-scenario.fatigue * (0.16 * fatigue + 0.22 * habit))
    ) {
      const target = d + Math.floor(pickDay * 3)
      // An accelerated order consumes a future order, never a second purchase.
      const planned = j.demand.findIndex((o, t) => !!o && t >= d + 3 && t < d + 14)
      if (planned >= 0 && type < scenario.advance) {
        j.demand[target] = j.demand[planned]
        j.demand[planned] = undefined
        j.advanced++
      } else {
        j.demand[target] = {
          origin: -(week + 1),
          cents: p.group.tickets[Math.floor(ticket * p.group.tickets.length)] * 100,
          refunded: refund < 0.018,
        }
        j.extra++
      }
    } else if (first >= 0 && lift < 0 && reaction < -lift / base) {
      j.demand[first] = undefined
      j.lost++
    }
    if (quit < optout[channel] * p.sensitive * (1 + scenario.fatigue * 0.7 * fatigue)) {
      j.allowed[channel] = false
      result.withdrawal = channel
      if (record) record.out[channel] = stamp(d + 0.8)
    }
  }
  for (let t = d; t < Math.min(90, d + 7); t++) {
    const o = j.demand[t]
    if (!o) continue
    const pay = o.cents,
      refundCents = o.refunded ? pay : 0
    const gift = !o.refunded && isGift && t < d + 3 && !result.gift && redeem < 0.8 ? price.giftCents : 0
    if (t < d + 3) {
      result.gross += pay
      result.refund += refundCents
      result.gift += gift
    }
    if (!o.refunded) {
      j.orders++
      j.progress = (j.progress + 13) % 100
      j.last = t
    }
    if (periods) {
      const w = periods[slot(t)]
      w.gross += pay
      w.refund += refundCents
      w.subsidy += gift
      w.orders += +!o.refunded
      w.organic += +(!o.refunded && !gift)
    }
    onOrder?.({
      day: t,
      id: o.origin,
      gross: pay,
      refund: refundCents,
      gift,
      kind: o.origin < 0 ? 'new' : t === o.origin ? 'natural' : 'advance',
    })
  }
  j.fatigue = 0.65 * fatigue + Number(arrived)
  j.dependency = 0.75 * habit + Number(result.gift > 0)
  return result
}

type Bank = Map<string, Observation>
const usable = (x: Week) => !x.sent || x.arrived
// Only stage is scored by this policy. Permissions filter the actions.
// Weight identical paid observations, preserving every count.
function learn(bank: Bank, input: Input, x: Week) {
  if (!usable(x)) return
  const amount = x.gross - x.refund
  const key = [input.s.id, x.action, amount, x.gift].join('/')
  const row = bank.get(key)
  if (row) row.weight!++
  else
    bank.set(key, {
      features: input.features,
      action: x.action,
      paidCosts: { giftCents: x.gift },
      weight: 1,
      fold: false,
      value: revenueReward(amount, limit),
    })
}
function trainHistory(seed: number, n: number) {
  const bank: Bank = new Map()
  const randomize = random(seed ^ 0xae9421)
  for (let i = 0; i < n; i++) {
    const p = profile(10_000_000 + i, seed),
      j = begin(p)
    const input = weeklyInput(p, j, 0),
      options = available(input)
    if (options.length < 2) continue
    const action = options[round(options.length, randomize)]
    learn(bank, input, simulateWeek(p, j, 0, input, action))
  }
  return bank
}
export function available(input: Input) {
  return personal.actions
    .filter((a) => !a.condition || input.features[a.condition as keyof Input['features']])
    .map((a) => a.id)
}
function snapshot(bank: Bank, week: number) {
  const rows = [...bank.values()]
  return {
    id: 'CB90-M' + String(week + 1).padStart(2, '0'),
    trained: rows.reduce((a, b) => a + b.weight!, 0),
    ...fitModel(personal, rows),
  }
}
export type Snapshot = ReturnType<typeof snapshot>
export const decisionSeed = (p: Profile, week: number) =>
  (p.stream ^ Math.imul(week + 1, 0x4719e83f)) >>> 0
export const ai = (p: Profile, input: Input, m: Snapshot, week: number) =>
  choose(personal, input.features, m, decisionSeed(p, week))
// Fit one immutable snapshot per week using only the random AI arm. No replay
// outcome, later event, or BAU result can enter the live learning history.
export type DecisionContext = { entry: string; stage: string; burden: number }
export type WeeklyPolicy = (evaluation: ReturnType<typeof ai>, context: DecisionContext) => string
export function weeklyModels(seed: number, nWarm: number, aiMembers: number[], policy?: WeeklyPolicy) {
  const bank = trainHistory(seed, nWarm)
  const history = aiMembers.map((i) => {
    const p = profile(i, seed)
    return { p, j: begin(p) }
  })
  const models: Snapshot[] = []
  const audit: number[] = []
  for (let week = 0; week < study.weeks; week++) {
    const model = snapshot(bank, week)
    if (policy) model.id = model.id.replace('CB90-M', 'CB90-L')
    models.push(model)
    let net = 0
    for (const { p, j } of history) {
      const input = weeklyInput(p, j, week),
        e = ai(p, input, model, week)
      const action = policy
        ? policy(e, { entry: p.group.name, stage: input.s.name, burden: j.fatigue })
        : e.action
      check(
        e.scores.some((s) => s.id === action),
        'INELIGIBLE_WEEKLY_ACTION',
      )
      const x = simulateWeek(p, j, week, input, action)
      net += x.gross - x.refund - x.bill - x.gift
      if (!e.blocked) learn(bank, input, x)
    }
    audit.push(net)
  }
  return { models, audit }
}
export function freshPeriods() {
  return cuts.map(() => period())
}
