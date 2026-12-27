// Single-process paired experiment. Only the factual action of each policy
// is fed back. Potential outcomes are shared for evaluation, never for fitting.
import assert from 'node:assert/strict'
import {
  day,
  hour,
  revenueReward,
  schema,
  template,
  type Evaluation,
  type Policy,
  type Row,
} from '../lib/domain'
import { choose, fitModel, random, reserveProbes, type Observation } from '../lib/engine'
import { personal, simulator } from '../lib/coffeebar-simulation'
import { pairedDifferences } from '../lib/evaluation-stats'
import { pricing, costFor } from '../lib/profit'
import { newCohort, addOutcome, correctionFromDays } from '../lib/pay-correction'
import { probeRate, probeChoice } from '../lib/drift'
import { prepareDay } from './pay-replay'
import { pace, budget, ceiling, scenarios } from './pay-comparison'
import previous from '../docs/learning-v203.json'
import { saveStudy } from './report-v210'

const names = ['stable', 'drop', 'base', 'higher'] as const
type Scenario = (typeof names)[number]
const strategies = ['v209', 'segment', 'v210'] as const
type Strategy = (typeof strategies)[number]
const uniformN = 20_000
const holdout = process.argv.includes('--holdout')
const runs = holdout ? 6 : 12
const firstSeed = holdout ? 2113000 : 2103000
const start = Date.UTC(2026, 6, 1) - 8 * hour
type Outcome = { gross: number; net: number; giftCents?: number }
type Member = {
  stage: string
  features: Row
  ids: string[]
  draw: number
  outcome: (id: string) => Outcome
}

// For this experiment all users in the same stage with identical permissions
// have the same scores until tomorrow's refit. Cache one actual evaluation per
// branch, not one action per segment. Replay the exact two draws from choose()
// and cross-check every new branch plus periodic samples against the engine.
function prepareJoint(p: Policy, model: Parameters<typeof choose>[2], at: number) {
  const u = p.revenue!.uplift!
  assert.ok(!u.adaptive && !u.individual && u.exploreBps / 10000 === probeRate)
  const contexts = new Map<string, { first: Evaluation; branches: Map<string, Evaluation> }>()
  return (m: Member, check: boolean) => {
    const key = m.stage + '/' + m.ids.join('/')
    const decide = () => choose(p, m.features, model, m.draw, undefined, undefined, at)
    let cache = contexts.get(key)
    if (!cache) {
      const first = decide()
      assert.deepEqual(first.uplift!.candidates, m.ids)
      cache = { first, branches: new Map() }
      contexts.set(key, cache)
    }
    const plan = cache.first.payPlan
    if (!plan) return decide()
    const [high, low] = plan.mix
    const rng = random(m.draw),
      roll = rng()
    const exploring = roll < probeRate
    const id = exploring
      ? m.ids[Math.floor(rng() * m.ids.length)]
      : low && (roll - probeRate) / (1 - probeRate) < low.share
        ? low.id
        : high.id
    const branch = Number(exploring) + id
    const cached = cache.branches.get(branch)
    if (cached && !check) return cached
    const e = decide()
    assert.equal(e.action, id)
    assert.equal(e.uplift!.exploring, exploring)
    assert.deepEqual(e.payPlan, plan)
    if (cached) assert.deepEqual(e.uplift, cached.uplift)
    cache.branches.set(branch, e)
    return e
  }
}
function population(scenario: Scenario, seed: number) {
  const coffee = scenario === 'base' || scenario === 'higher'
  const source = scenarios.drop
  const floor = coffee ? 0.22 : 0.15
  const payGuard = {
    referenceBps: Math.round(floor * 10000) + 100,
    maxDropBps: 100,
    autoCorrect: true,
    maxCorrectionLossBps: ceiling,
    adaptiveCorrectionLimit: true,
  }
  const base = coffee
    ? personal
    : {
        ...template,
        event: 'purchase',
        hours: 24,
        actions: previous.ids.map((id) => ({ id, name: id, condition: '' })),
        features: [{ name: 'member', type: 'bool', values: [], required: true, max: 1 }],
        revenue: { capCents: previous.capCents, costs: source.costs },
      }
  const revenue = { ...base.revenue, payGuard }
  const v209 = schema.parse({
    ...base,
    revenue,
    ...(!coffee && { algorithm: 'thompson', features: [] }),
  })
  const v210 = schema.parse({
    ...base,
    revenue: { ...revenue, uplift: { minSamples: 100, exploreBps: 200 } },
  })
  if (coffee) {
    const sim = simulator(seed, scenario)
    function next(): Member {
      const { segment, features, behavior, draw } = sim.member()
      const ids = personal.actions
        .filter((a) => !a.condition || (features as Row)[a.condition])
        .map((a) => a.id)
      return {
        stage: segment.id,
        features,
        ids,
        draw,
        outcome: sim.outcome(segment, sim.ratesFor(segment, features.sms_allowed, behavior)),
      }
    }
    return { floor, v209, v210, next, days: 14, daily: 2000 }
  }
  const rng = random(seed),
    decision = random(seed + 2)
  const ids = previous.ids
  const prices = ids.map((id) => pricing(v209, id))
  const features = { member: true }
  function next(d: number): Member {
    const roll = rng(),
      high = rng() < 0.5
    const draw = Math.floor(decision() * 2 ** 32)
    return {
      stage: 'all',
      features,
      ids,
      draw,
      outcome: (id) => {
        const i = ids.indexOf(id)
        const a = source.groups[0][i]
        const rate = scenario === 'drop' && d >= source.shockIndex ? source.after[i] : a.rate
        const paid = roll < rate
        const gross = paid ? (high ? a.high : a.low) * 100 : 0
        return { gross, net: gross - costFor(prices[i], 1, +paid).totalCents }
      },
    }
  }
  return { floor, v209, v210, next, days: source.days, daily: source.daily }
}

function ledger(p: Policy, causal: boolean) {
  const rows = new Map<string, Observation>()
  const past: ReturnType<typeof newCohort>[] = []
  function observe(m: Member, action: string, o: Outcome, uplift?: Evaluation['uplift']) {
    // No individual predictors, time weighting, fold selection or audit
    // models in this experiment. Compress only identical observations.
    const key = [
      m.stage,
      action,
      o.gross,
      o.giftCents,
      ...(causal ? [uplift!.probability, ...m.ids] : []),
    ].join('/')
    const old = rows.get(key)
    if (old) old.weight!++
    else
      rows.set(key, {
        action,
        features: m.features,
        weight: 1,
        fold: false,
        value: revenueReward(o.gross, p.revenue!.capCents),
        ...(o.giftCents != null && { paidCosts: { giftCents: o.giftCents } }),
        ...(causal && { uplift }),
      })
  }
  function model(at: number) {
    return {
      id: 'M' + at,
      ...fitModel(p, [...rows.values()]),
      payCorrection: correctionFromDays(past, at, true, true, ceiling, true),
    }
  }
  return { observe, past, model }
}
const column = () => ({
  paid: 0,
  net: 0,
  passDays: 0,
  impossible: 0,
  explored: 0,
  active: 0,
  noAction: 0,
})
type Totals = ReturnType<typeof column>
function trial(name: Scenario, seed: number) {
  const { v209, v210, next, days, daily, floor } = population(name, seed)
  const old = ledger(v209, false),
    joint = ledger(v210, true)
  const history = new Map<string, { sum: number; n: number }>()
  function record(stage: string, id: string, o: Outcome) {
    const key = stage + '/' + id
    const cell = history.get(key) ?? { sum: 0, n: 0 }
    cell.n++
    cell.sum += o.net
    history.set(key, cell)
  }
  function best(m: Member) {
    let value = -Infinity,
      choice = 'no_action'
    for (const id of m.ids) {
      const cell = history.get(m.stage + '/' + id)
      if (cell && cell.sum / cell.n > value) {
        value = cell.sum / cell.n
        choice = id
      }
    }
    return choice
  }
  const sample = random(seed + 4)
  let usable = 0
  for (let i = 0; i < uniformN; i++) {
    if (i % 500 === 0) pace()
    const m = next(-1)
    if (m.ids.length < 2) continue
    usable++
    const action = m.ids[Math.floor(sample() * m.ids.length)]
    const o = m.outcome(action)
    old.observe(m, action, o)
    joint.observe(m, action, o, {
      action,
      probability: 1 / m.ids.length,
      candidates: m.ids,
      exploring: true,
    })
    record(m.stage, action, o)
  }
  const total = { v209: column(), segment: column(), v210: column() }
  let organic = 0,
    eligible = 0
  const probes = random(seed + 5)
  type Feedback = { m: Member; action: string; o: Outcome; log?: Evaluation['uplift'] }
  const pending: Feedback[][] = []
  const trace: number[][] = []
  for (let d = 0; d < days; d++) {
    const at = start + d * day
    const matured = pending[d - v210.hours / 24]
    if (matured) {
      for (let i = 0; i < matured.length; i += 3) {
        const a = matured[i],
          b = matured[i + 1],
          c = matured[i + 2]
        old.observe(a.m, a.action, a.o)
        record(b.m.stage, b.action, b.o)
        joint.observe(c.m, c.action, c.o, c.log)
        if (i % 600 === 0) pace()
      }
      matured.length = 0
    }
    const before = old.model(at),
      after = joint.model(at)
    const cached = prepareDay(v209, before, at)
    const select = prepareJoint(v210, after, at)
    const ready = at + v210.hours * hour
    const cohorts = { v209: { ...newCohort(at), ready }, v210: { ...newCohort(at), ready } }
    const feedback: Feedback[] = []
    pending.push(feedback)
    let n = 0
    const paid = { v209: 0, segment: 0, v210: 0 }
    for (let i = 0; i < daily; i++) {
      if (i % 128 === 0) pace()
      const m = next(d)
      const untreated = m.outcome('no_action').net
      organic += untreated
      if (m.ids.length < 2) {
        for (const k of strategies) total[k].net += untreated
        continue
      }
      n++
      const a = cached
        ? cached(m.draw)
        : reserveProbes(
            v209,
            choose(v209, m.features, before, m.draw, undefined, undefined, at),
            probeRate,
          )
      const probe = probeChoice(probes(), probes(), m.ids)
      const b = best(m)
      const c = select(m, i % 256 === 0)
      const log = c.uplift!
      assert.ok(log.probability > 0 && log.probability < 1 && log.action === c.action)
      for (const k of strategies) {
        const e = k === 'v209' ? a : k === 'v210' ? c : undefined
        const action = k === 'v209' ? (probe?.action ?? a.action) : k === 'v210' ? c.action : b
        const o = m.outcome(action)
        const t = total[k]
        t.net += o.net
        t.noAction += Number(action === 'no_action')
        const pay = Number(o.gross > 0)
        paid[k] += pay
        const plan = e?.payPlan
        if (k !== 'segment') {
          t.explored += Number(k === 'v209' ? !!probe : log.exploring)
          t.impossible += Number(!!plan?.infeasible)
          t.active += Number(!!plan?.correction)
          addOutcome(
            cohorts[k],
            floor,
            pay,
            action,
            plan && !plan.partial ? e!.scores.find((s) => s.id === action)?.payRate : undefined,
            plan?.partial ? undefined : plan?.lossLimit,
          )
        }
        feedback.push({ m, action, o, log: k === 'v210' ? log : undefined })
      }
    }
    eligible += n
    for (const k of strategies) {
      total[k].paid += paid[k]
      total[k].passDays += Number(paid[k] / n >= floor)
    }
    trace.push([n, paid.v209, paid.segment, paid.v210])
    old.past.push(cohorts.v209)
    joint.past.push(cohorts.v210)
    pace()
  }
  function result(t: Totals) {
    return {
      net: t.net / 100,
      incremental: (t.net - organic) / 100,
      pay: t.paid / eligible,
      pass: Number(t.paid / eligible >= floor),
      dailyPass: t.passDays / days,
      impossible: t.impossible / eligible,
      correction: t.active / eligible,
      explored: t.explored / eligible,
      noAction: t.noAction / eligible,
    }
  }
  return {
    seed,
    days,
    daily,
    floor,
    usable,
    eligible,
    organic: organic / 100,
    v209: result(total.v209),
    segment: result(total.segment),
    v210: result(total.v210),
    trace,
  }
}
type Trial = ReturnType<typeof trial>
function summarize(rows: Trial[]) {
  const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
  function stats(k: Strategy) {
    return Object.fromEntries(
      (Object.keys(rows[0][k]) as (keyof Trial[Strategy])[]).map((key) => [
        key,
        average(rows.map((r) => r[k][key])),
      ]),
    )
  }
  function compare(k: 'v209' | 'segment') {
    return Object.fromEntries(
      (['net', 'dailyPass', 'pay'] as const).map((field) => [
        field,
        pairedDifferences(
          rows.map((r) => r.v210[field] - r[k][field]),
          0.95,
          2,
        ),
      ]),
    )
  }
  return {
    v209: stats('v209'),
    segment: stats('segment'),
    v210: stats('v210'),
    vs209: compare('v209'),
    vsSegment: compare('segment'),
    rows,
  }
}

const results: Partial<Record<Scenario, ReturnType<typeof summarize>>> = {}
for (const [index, name] of names.entries()) {
  const rows: Trial[] = []
  for (let i = 0; i < runs; i++) {
    rows.push(trial(name, firstSeed + 1000 * index + 10 * i))
    console.error(name, i + 1, pace())
  }
  results[name] = summarize(rows)
  const { v209, segment, v210 } = results[name]
  console.error(name, { v209, segment, v210 })
}
const study = { budget, usage: pace(), runs, uniformN, probeRate, ceiling, results }
export type Study = typeof study
saveStudy(study, holdout)
