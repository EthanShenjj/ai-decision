import assert from 'node:assert/strict'
import {
  day,
  hour,
  schema,
  template,
  v250Defaults,
  type Evaluation,
  type Policy,
  type Row,
} from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { newCohort, correctionFromDays } from '../lib/pay-correction'
import { pricing, costFor } from '../lib/profit'
import { ceiling } from './pay-comparison'

// The causal planners are deterministic within one frozen context except
// for a two-draw categorical allocation. Reuse a *verified branch*, never
// a selected action for other people. A branch miss runs the real engine.
export function causalReplay(p: Policy, snapshot: Parameters<typeof choose>[2], at: number) {
  const cache = new Map<string, { first: Evaluation; branches: Map<string, Evaluation> }>()
  return (m: Member, check: boolean) => {
    const run = () => choose(p, m.features, snapshot, m.seed, undefined, undefined, at)
    const key = p.revenue!.uplift!.v250 ? m.key : m.segment + '/' + m.features.allowed
    let entry = cache.get(key)
    if (!entry) {
      entry = { first: run(), branches: new Map() }
      cache.set(key, entry)
    }
    const { first, branches } = entry
    const info = first.uplift!
    const rng = random(m.seed),
      roll = rng(),
      rate = info.actualExploreRate!
    const exploring = roll < rate
    let id: string
    if (exploring) {
      let x = rng()
      const shares = info.explorationShares
      id = shares
        ? (m.ids.find((arm) => (x -= shares[arm]) < 0) ?? m.ids.at(-1)!)
        : m.ids[Math.floor(x * m.ids.length)]
    } else if (first.payPlan) {
      let point = (roll - rate) / (1 - rate)
      id = first.payPlan.mix[0].id
      for (let j = first.payPlan.mix.length - 1; j > 0; j--) {
        const option = first.payPlan.mix[j]
        if ((point -= option.share) < 0) {
          id = option.id
          break
        }
      }
    } else id = info.v250?.best ?? first.scores.find((s) => s.draw > 1e-12)?.id ?? 'no_action'
    const branch = Number(exploring) + id
    const cached = branches.get(branch)
    if (cached && !check) return cached
    const e = run()
    assert.equal(e.action, id)
    assert.equal(e.uplift!.exploring, exploring)
    assert.deepEqual(e.payPlan, first.payPlan)
    if (cached) assert.deepEqual(cached.uplift, e.uplift)
    branches.set(branch, e)
    return e
  }
}

export const scenes = [
  'stable',
  'heterogeneous',
  'confounded',
  'drop',
  'restore',
  'cold',
  'retention',
  'sparse',
] as const
export type Scene = (typeof scenes)[number]
export const ai = ['v209', 'v210', 'v250'] as const
export type AI = (typeof ai)[number]
export const start = Date.UTC(2026, 6, 1) - 8 * hour
export const warm = 9600,
  regularDaily = 800,
  recoveryDaily = 4000,
  days = 21,
  drop = 6,
  restore = 13,
  floor = 0.15
export const all = ['sms', 'email', 'no_action'],
  restricted = all.slice(1)
const payGuard = {
  referenceBps: 1600,
  maxDropBps: 100,
  autoCorrect: true,
  maxCorrectionLossBps: ceiling,
  adaptiveCorrectionLimit: true,
}
export function policies(scene: Scene) {
  const common = {
    ...template,
    event: 'payment',
    hours: 24,
    actions: all.map((id) => ({ id, name: id, condition: id === 'sms' ? 'allowed' : '' })),
    features: [
      { name: 'member', type: 'bool', max: 1, values: [], required: true },
      { name: 'allowed', type: 'bool', max: 1, values: [], required: true, eligibilityOnly: true },
    ],
  }
  const revenue = {
    capCents: 5000,
    costs: [
      { action: 'sms', smsCents: 20, couponCents: scene === 'confounded' ? 320 : 100 },
      { action: 'email', channelCents: 5 },
    ],
    payGuard,
  }
  const base = { exploreBps: 200, minSamples: 60 }
  return {
    v209: schema.parse({
      ...common,
      algorithm: 'thompson',
      features: common.features.slice(1),
      revenue,
    }),
    v210: schema.parse({ ...common, revenue: { ...revenue, uplift: base } }),
    v250: schema.parse({
      ...common,
      features: [
        ...common.features,
        { name: 'intent', type: 'number', max: 100, values: [], required: true },
      ],
      revenue: {
        ...revenue,
        uplift: { ...base, v250: { ...v250Defaults, ...(scene === 'cold' && { donorId: 'source' }) } },
      },
    }),
  }
}
export type Member = {
  features: Row
  ids: string[]
  seed: number
  key: string
  segment: string
  facts: Record<string, Outcome>
}
type Outcome = { gross: number; net: number; later: number; expected: number }
export function population(scene: Scene, seed: number, p: Policy, partial = false) {
  const rng = random(seed),
    draws = random(seed + 1)
  const prices = Object.fromEntries(all.map((id) => [id, pricing(p, id)]))
  return (d: number): Member => {
    const member = rng() < 0.45,
      intent = Math.floor(rng() * 5) * 25
    const allowed = scene !== 'confounded' || rng() < 0.28
    const ids = allowed ? all : restricted
    const natural = (member ? 0.13 : 0.075) + (scene === 'confounded' && allowed ? 0.27 : 0)
    const heterogeneous = ['heterogeneous', 'cold', 'sparse'].includes(scene)
    const signal = heterogeneous ? (intent - 50) / 50 : 0
    const down =
      d >= drop && (scene === 'drop' || (scene === 'restore' && (d < restore || (partial && !member))))
    // Both cohorts must have an unambiguous incumbent before testing its
    // failure. Otherwise a strategy avoiding SMS already would "recover" on day 0.
    const gain = scene === 'drop' || scene === 'restore' ? 0.21 : scene === 'confounded' ? 0.035 : 0.145
    const sms = down ? 0.035 : natural + gain + 0.117 * signal
    const email = natural + (member ? 0.076 : 0.062) - 0.066 * signal
    const pay = rng(),
      later = rng()
    const facts: Record<string, Outcome> = {}
    for (const id of ids) {
      const rate = id === 'sms' ? sms : id === 'email' ? email : natural
      const amount = id === 'sms' ? 1450 : id === 'email' ? 1680 : 1430
      const gross = pay < rate ? amount : 0
      const costs = costFor(prices[id], 1, Number(gross > 0))
      const expected = rate * amount - costFor(prices[id], 1, rate).totalCents
      // Simulated one subsequent purchase net of fulfilment, refunds and
      // follow-up service costs. No reuse of the day-one transaction.
      const repeat =
        (member ? 0.32 : 0.17) +
        (scene === 'retention'
          ? id === 'sms'
            ? -0.1
            : id === 'email'
              ? 0.115
              : 0
          : id === 'sms'
            ? 0.008
            : id === 'email'
              ? 0.018
              : 0)
      facts[id] = { gross, net: gross - costs.totalCents, later: later < repeat ? 1450 : 0, expected }
    }
    return {
      features: { member, intent, allowed },
      ids,
      seed: Math.floor(draws() * 2 ** 32),
      key: [+member, intent, +allowed].join('/'),
      segment: String(member),
      facts,
    }
  }
}
export function ledger(p: Policy, version: AI) {
  const rows = new Map<string, Observation>(),
    past: ReturnType<typeof newCohort>[] = []
  let local = 0
  function record(
    m: Member,
    action: string,
    at: number,
    log?: Evaluation['uplift'],
    mature = false,
    donor = false,
  ) {
    const o = m.facts[action]
    if (!donor) local++
    const futureNetCents = mature && version === 'v250' ? o.later : undefined
    // Within a single daily immutable model, context implies the entire
    // pre-draw distribution. Compress independent identical factual rows.
    const key =
      version === 'v209'
        ? [action, o.gross].join('/')
        : [at, m.key, action, o.gross, futureNetCents, log!.probability, log!.actualExploreRate].join(
            '/',
          )
    const old = rows.get(key)
    if (old) old.weight!++
    else
      rows.set(key, {
        action,
        at,
        features: m.features,
        value: o.gross / p.revenue!.capCents,
        fold: false,
        weight: 1,
        uplift: log,
        donor,
        futureNetCents,
      })
  }
  function model(at: number) {
    const data = Array.from(rows.values()).filter((r) => !r.donor || local < 10000)
    return {
      id: 'M' + at,
      ...fitModel(p, data),
      payCorrection: correctionFromDays(past, at, true, true, ceiling, true),
    }
  }
  return { model, record, past }
}
