import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, schema, template, v250Defaults, type Row } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'

const ids = ['sms', 'email', 'no_action']
function campaign(
  flags: Partial<typeof v250Defaults> & { donorId?: string; fastRecovery?: boolean } = {},
  exploreBps = 1000,
) {
  return schema.parse({
    ...template,
    hours: 24,
    event: 'payment',
    features: [
      { name: 'stage', type: 'bool', max: 1, required: true, values: [] },
      { name: 'value', type: 'number', max: 100, required: false, values: [] },
    ],
    actions: ids.map((id) => ({ id, name: id, condition: '' })),
    revenue: {
      capCents: 1000,
      costs: [{ action: 'sms', smsCents: 10 }],
      payGuard: { maxDropBps: 100, referenceBps: 1700 },
      uplift: { v250: { ...v250Defaults, ...flags }, minSamples: 50, exploreBps },
    },
  })
}
const input = { stage: true, value: 50 }
function fact(action: string, amount: number, opts: Partial<Observation> = {}): Observation {
  return {
    action,
    value: amount / 1000,
    features: input,
    weight: 500,
    fold: false,
    uplift: { action, candidates: ids, exploring: true, probability: 1 / 3, actualExploreRate: 1 },
    ...opts,
  }
}
function epoch(at: number, sms: number, n = 1000) {
  return [sms, 0.22, 0.1].flatMap((rate, i) => [
    fact(ids[i], 1000, { weight: Math.round(n * rate), at }),
    fact(ids[i], 0, { weight: n - Math.round(n * rate), at }),
  ])
}
function model(rows: Observation[], p = campaign()) {
  const trained = JSON.parse(JSON.stringify(fitModel(p, rows)))
  return (features: Row = input, seed = 17) => choose(p, features, { id: 'test', ...trained }, seed)
}

test('V2.5 configuration refuses unsupported combinations and protects control support', () => {
  const p = campaign()
  const u = p.revenue!.uplift!
  assert.throws(() => campaign({ donorId: p.id }))
  assert.throws(() => campaign({}, 0))
  assert.throws(() =>
    schema.parse({ ...p, actions: p.actions.map((a) => ({ ...a, attributionHours: 2160 })) }),
  )
  assert.throws(() =>
    schema.parse({ ...p, revenue: { ...p.revenue, uplift: { ...u, adaptive: true } } }),
  )
  assert.throws(() => schema.parse({ ...p, revenue: { ...p.revenue, payGuard: undefined } }))
  assert.throws(() => model([fact('sms', 500, { futureNetCents: NaN })]))
  const noRandom = epoch(0, 0.4).map((r) => ({ ...r, uplift: { ...r.uplift!, actualExploreRate: 0 } }))
  assert.equal(model(noRandom)().uplift?.v250?.best, 'no_action')
})

test('V2.5 estimates treatment contrasts, abstains on negative lift, falls back outside common support', () => {
  const rows: Observation[] = []
  for (const value of [25, 75]) {
    const features = { stage: true, value }
    rows.push(
      fact('sms', value === 25 ? 100 : 800, { features }),
      fact('email', 300, { features }),
      fact('no_action', 400, { features }),
    )
  }
  const decide = model(rows)
  const low = decide({ ...input, value: 25 }),
    high = decide({ ...input, value: 75 })
  assert.equal(low.uplift?.v250?.best, 'no_action')
  assert.equal(high.uplift?.v250?.best, 'sms')
  const details = high.scores[0].uplift!.v250!
  assert.equal(details.contributions[0].feature, 'value')
  assert.ok(Math.abs(details.shortCents! - 40 - details.contributions[0].cents) < 1e-7)
  for (const value of [100, null])
    assert.equal(decide({ ...input, value }).scores[0].uplift!.v250!.contributions.length, 0)
  assert.equal(
    model(rows, campaign({ individual: false }))({ ...input, value: 25 }).uplift?.v250?.best,
    'sms',
  )
})

test('V2.5 detects an outage, keeps positive sampling support, and re-enables the recovered action', () => {
  const before = epoch(0, 0.45, 5000),
    drop = [...before, ...epoch(day, 0.01, 500)]
  const fail = model(drop)().uplift!
  assert.deepEqual(fail.v250?.drift, ['sms'])
  assert.equal(fail.v250?.best, 'email')
  assert.ok(fail.explorationShares!.sms > 0)
  assert.equal(model(drop, campaign({ stability: false }))().uplift?.v250?.best, 'sms')
  const restored = model([...drop, ...epoch(2 * day, 0.48, 500)])().uplift!
  assert.deepEqual(restored.v250?.recovered, ['sms'])
  assert.equal(restored.v250?.best, 'sms')
  assert.deepEqual(model([...before, ...epoch(day, 0.45)])().uplift?.v250?.drift, [])
})

test('V2.5 maturity, signed delayed net, matched controls, and long-term opt-out', () => {
  const history = epoch(0, 0.4).map((r) => ({
    ...r,
    futureNetCents: r.action === 'sms' ? -200 : r.action === 'email' ? 150 : 0,
  }))
  const e = model(history)()
  assert.equal(e.uplift?.v250?.best, 'email')
  assert.ok(e.uplift?.v250?.longTerm)
  const sms = e.scores.find((s) => s.id === 'sms')!.uplift!.v250!
  assert.ok(Math.abs(sms.combinedCents! - 90) < 1e-7)
  assert.equal(model(history, campaign({ longTerm: false }))().uplift?.v250?.best, 'sms')
  const censored = history.map((r) => ({
    ...r,
    futureNetCents: r.action === 'no_action' ? undefined : r.futureNetCents,
  }))
  assert.equal(model(censored)().uplift?.v250?.longTerm, false)
  const extra = fact('no_action', 1000, {
    weight: 100000,
    uplift: {
      action: 'no_action',
      candidates: ['email', 'no_action'],
      probability: 0.5,
      exploring: true,
    },
  })
  const matched = model([...history, extra])().scores.find((s) => s.id === 'sms')!.uplift!
  assert.equal(matched.controlN, 1000)
})

test('V2.5 shrinks small cells, discounts donor and never transfers without explicit source', () => {
  const prior = epoch(0, 0.46).map((r) => ({ ...r, features: { ...input, stage: false } }))
  const pooled = [...prior, ...epoch(0, 0.2, 80)]
  const sms = (r: Observation[], p = campaign()) => model(r, p)().scores.find((s) => s.id === 'sms')!
  assert.ok(sms(pooled).payRate! > sms(pooled, campaign({ hierarchy: false })).payRate!)
  assert.ok(sms(pooled).uplift!.v250!.priorWeight > 0)
  const donor = epoch(0, 0.46).map((r) => ({ ...r, donor: true })),
    p = campaign({ donorId: 'source' })
  assert.equal(sms(donor).uplift!.effectCents, null)
  assert.equal(sms(donor, p).uplift!.v250!.donorWeight, 1)
  assert.equal(sms([...donor, ...epoch(day, 0.01)], p).uplift!.v250!.donorWeight, 0)
})

test('V2.5 adaptive shares agree with exact guarded marginal probabilities even without explanations', () => {
  const rows = epoch(0, 0.42, 10000)
  const decide = model(rows),
    log = decide().uplift!
  assert.ok(log.actualExploreRate! < 0.1)
  assert.ok(log.explorationShares!.email !== log.explorationShares!.sms)
  const quiet = model(rows, campaign({ explain: false }))
  const seen = new Set<string>()
  for (let seed = 0; seed < 2000 && seen.size < 3; seed++) {
    const e = decide(input, seed),
      hidden = quiet(input, seed)
    assert.equal(e.action, hidden.action)
    assert.equal(hidden.uplift!.v250, undefined)
    assert.equal(hidden.scores[0].uplift!.v250, undefined)
    const rate = log.actualExploreRate!
    const regular = e.payPlan?.mix.find((m) => m.id === e.action)?.share ?? 0
    assert.ok(
      Math.abs(
        e.uplift!.probability - (rate * log.explorationShares![e.action] + (1 - rate) * regular),
      ) < 1e-10,
    )
    seen.add(e.action)
  }
  assert.equal(seen.size, 3)
  assert.equal(model(rows, campaign({ exploration: false }))().uplift!.actualExploreRate, 0.1)
  assert.equal(model(rows, campaign({}, 10000))().uplift!.probability, 1 / 3)
})

test('V2.5 does not reuse pre-break controls or suppress post-recovery long-term feedback', () => {
  const initial = epoch(0, 0.43).map((r) => ({ ...r, futureNetCents: 300 }))
  const outage = epoch(day, 0.015).filter((r) => r.action !== 'no_action')
  const low = model([...initial, ...outage])()
  const stopped = low.scores.find((s) => s.id === 'sms')!
  assert.equal(stopped.uplift!.controlN, 0)
  assert.equal(stopped.uplift!.effectCents, null)
  assert.equal(stopped.uplift!.v250!.futureCents, null)
  const shares = low.uplift!.explorationShares!
  assert.ok(shares.sms > shares.email && shares.no_action >= shares.sms)
  const recovered = epoch(2 * day, 0.5).map((r) => ({
    ...r,
    futureNetCents: r.action === 'sms' ? 150 : 50,
  }))
  const healthy = model([...initial, ...outage, ...recovered])()
  assert.equal(healthy.scores.find((s) => s.id === 'sms')!.uplift!.v250!.futureCents, 100)
  assert.deepEqual(healthy.uplift!.v250!.recovered, ['sms'])
  // A revoked adverse cohort must also remove the change point.
  const replay = model(initial)()
  assert.deepEqual(replay.uplift!.v250!.drift, [])
  assert.deepEqual(replay.uplift!.v250!.recovered, [])
})

test('V2.5 keeps absolute payment floor pricing independent of the delayed net objective', () => {
  const rows = epoch(0, 0.31, 10000).map((r) => ({
    ...r,
    futureNetCents: r.action === 'email' ? 500 : 0,
  }))
  const p = campaign()
  p.revenue!.payGuard = { referenceBps: 2700, maxDropBps: 0 }
  const decide = model(rows, p)
  const e = decide()
  assert.equal(e.uplift!.v250!.best, 'email')
  assert.equal(e.payPlan!.floorRate, 0.27)
  const mix = e.payPlan!.mix
  assert.equal(mix.length, 2)
  assert.ok(mix.every((m) => m.id !== 'no_action'))
  let total = 0,
    pay = 0
  for (const s of e.scores) {
    const u = e.uplift!
    const rate = u.actualExploreRate!
    const weight =
      rate * u.explorationShares![s.id] + (1 - rate) * (mix.find((m) => m.id === s.id)?.share ?? 0)
    total += weight
    pay += weight * s.payRate!
    assert.ok(s.expectedCents! <= s.payRate! * p.revenue!.capCents + 1e-9)
    assert.ok(Math.abs(s.netCents! - s.expectedCents! + s.expectedCosts!.totalCents) < 1e-9)
  }
  assert.ok(Math.abs(total - 1) < 1e-9)
  assert.ok(pay >= 0.27 && Math.abs(e.payPlan!.planRate - pay) < 1e-9)
  assert.ok(
    Array.from({ length: 24 }, (_, seed) => decide(input, seed)).some(
      (e) => e.action === 'sms' && e.uplift!.v250!.reason === 'pay_guard',
    ),
  )
})

test('V2.5 excludes corrupted probabilities and impossible eligibility from numerical learning', () => {
  const p = campaign()
  const invalid = fact('sms', 400)
  invalid.uplift!.explorationShares = { sms: 0, email: 0.5, no_action: 0.5 }
  assert.throws(() => model([invalid], p), /TRAINING_INVALID/)
  p.features.push({
    name: 'allowed',
    required: true,
    type: 'bool',
    values: [],
    max: 1,
    eligibilityOnly: true,
  })
  p.actions[0].condition = 'allowed'
  assert.throws(
    () => model([fact('sms', 400, { features: { ...input, allowed: false } })], p),
    /TRAINING_INVALID/,
  )
})

test('V2.5 stronger responses among selected users do not silently reset the control cohort', () => {
  const warm = epoch(0, 0.3)
  const selected = epoch(day, 0.6).filter((r) => r.action === 'sms')
  const e = model([...warm, ...selected])()
  const sms = e.scores.find((s) => s.id === 'sms')!.uplift!
  assert.equal(sms.controlN, 1000)
  assert.ok(sms.effectCents! > 0)
  assert.deepEqual(e.uplift!.v250!.drift, [])
  assert.deepEqual(e.uplift!.v250!.recovered, [])
})

// Each fresh cell has only 30 eligible treatment/control observations.
// A shared rebound can pass the original threshold of 50. A local spike cannot.
function incident(stage: boolean, recent = 0.5, offset = 0) {
  return [
    ...epoch(0, 0.4),
    ...epoch(day + offset, 0.02, 200),
    ...epoch(3 * day, recent, 15),
    ...epoch(4 * day, recent, 15),
  ].map((r) => ({ ...r, features: { stage, value: 50 } }))
}
const fast = campaign({ fastRecovery: true }, 200)
test('V2.5.1 shares only same-epoch, locally supported treatment contrasts; rollback is exact', () => {
  assert.throws(() => campaign({ fastRecovery: true, stability: false }))
  const facts = [...incident(true), ...incident(false)]
  const evaluate = model(facts, fast)
  const before = model(facts)()
  assert.equal(before.uplift?.v250?.best, 'email')
  assert.equal(before.uplift?.v250?.fastRecovery, undefined)
  for (const stage of [true, false]) {
    const e = evaluate({ ...input, stage })
    assert.deepEqual(e.uplift!.v250!.recovered, ['sms'])
    assert.deepEqual(e.uplift!.v250!.fastRecovery!.pooled, ['sms'])
    assert.equal(e.uplift!.v250!.best, 'sms')
    const sms = e.scores.find((s) => s.id === 'sms')!.uplift!
    assert.equal(sms.controlN, 60)
    assert.equal(sms.treatedN, 60)
    assert.equal(sms.v250!.priorWeight, 0.5)
    assert.equal(sms.v250!.donorWeight, 0)
    assert.equal(sms.v250!.futureCents, null)
    const rate = e.uplift!.actualExploreRate!,
      shares = e.uplift!.explorationShares!
    assert.ok(rate <= 0.02 && ids.every((id) => shares[id] > 0))
    const regular = e.payPlan!.mix.find((m) => m.id === e.action)?.share ?? 0
    assert.ok(Math.abs(e.uplift!.probability - rate * shares[e.action] - (1 - rate) * regular) < 1e-9)
  }
  assert.equal(
    model(facts, campaign({ fastRecovery: true, hierarchy: false }))().uplift!.v250!.best,
    'email',
  )
  assert.equal(
    model(facts, campaign({ fastRecovery: false }))().uplift!.v250!.best,
    before.uplift!.v250!.best,
  )
  const noExplain = model(facts, campaign({ fastRecovery: true, explain: false }, 200))()
  assert.equal(noExplain.uplift!.v250, undefined)
  assert.equal(noExplain.action, evaluate().action)
  assert.equal(noExplain.uplift!.probability, evaluate().uplift!.probability)
})

test('V2.5.1 rejects a stale cohort, incompatible onset, one-day spike, missing controls or uncured peer', () => {
  const other = incident(false)
  for (const rows of [
    [...incident(true), ...incident(false, 0.5, day)],
    [...incident(true), ...incident(false, 0.01)],
    [...incident(true), ...other.filter((r) => r.at !== 4 * day)],
    [...incident(true), ...other.filter((r) => r.action !== 'no_action' || r.at! < 3 * day)],
    [...incident(true), ...other.map((r) => ({ ...r, donor: true }))],
    [...incident(true), ...other, ...epoch(30 * day, 0.01).filter((r) => r.action === 'email')],
    [...incident(true), ...other].filter((r) => r.at !== 3 * day),
  ]) {
    const log = model(rows, fast)().uplift!.v250!
    assert.equal(log.best, 'email')
    assert.deepEqual(log.fastRecovery!.pooled, [])
  }
})

test('V2.5.1 multiple cohorts with negative local lift never borrow their way into exposure', () => {
  const factSet = [...incident(true), ...incident(false)].map((r) =>
    r.at! >= 3 * day && r.action === 'no_action' ? { ...r, value: 0.8 } : r,
  )
  const e = model(factSet, fast)()
  assert.notEqual(e.uplift!.v250!.best, 'sms')
  assert.deepEqual(e.uplift!.v250!.fastRecovery!.pooled, [])
  const low = [...incident(true), ...incident(false)].map((r) =>
    r.at! >= 3 * day ? { ...r, weight: Math.round(r.weight! / 2) } : r,
  )
  assert.deepEqual(model(low, fast)().uplift!.v250!.fastRecovery!.pooled, [])
})

test('V2.5.1 cannot backdate a one-day rebound or keep using a retracted rebound', () => {
  const recent = [...incident(true), ...incident(false)]
  const spike = recent.map((r) => {
    if (r.action !== 'sms' || r.at !== 3 * day) return r
    // Only one payment in 15 on day three, still close to the outage baseline.
    return { ...r, weight: r.value ? 1 : 14 }
  })
  const recovered = model(recent, fast)().uplift!.v250!
  assert.deepEqual(recovered.fastRecovery!.pooled, ['sms'])
  const relapse = [true, false].flatMap((stage) =>
    epoch(5 * day, 0, 15).map((r) => ({ ...r, features: { stage, value: 50 } })),
  )
  for (const rows of [spike, recent.filter((r) => r.at !== 4 * day), [...recent, ...relapse]]) {
    const log = model(rows, fast)().uplift!.v250!
    assert.deepEqual(log.fastRecovery!.pooled, [])
    assert.equal(log.best, 'email')
  }
})

test('V2.5.1 keeps the local mature objective when long-term feedback becomes available', () => {
  const rows = [true, false].flatMap((stage) =>
    [
      ...incident(stage).filter((r) => r.at! < 3 * day),
      ...epoch(3 * day, 0.5, 35),
      ...epoch(4 * day, 0.5, 35),
    ].map((r) => ({
      ...r,
      features: { stage, value: 50 },
      futureNetCents: r.action === 'sms' ? 120 : 50,
    })),
  )
  const e = model(rows, fast)()
  assert.deepEqual(e.uplift!.v250!.recovered, ['sms'])
  assert.deepEqual(e.uplift!.v250!.fastRecovery!.pooled, [])
  const future = e.scores.find((s) => s.id === 'sms')!.uplift!.v250!.futureCents
  assert.ok(future != null && Math.abs(future - 70) < 1e-9)
})

test('V2.5.1 leaves stable probabilities, payment mixes and action sequences unchanged', () => {
  const rows = [...epoch(0, 0.33), ...epoch(day, 0.3)]
  const original = model(rows, campaign({}, 200))
  const upgraded = model(rows, fast)
  for (let seed = 0; seed < 128; seed++) {
    const a = original(input, seed),
      b = upgraded(input, seed)
    assert.deepEqual(b.uplift!.v250!.fastRecovery, { reviewing: [], pooled: [] })
    delete b.uplift!.v250!.fastRecovery
    assert.deepEqual(a, b)
  }
})
