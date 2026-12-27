// Paired synthetic replays. No network, filesystem, or production decisions.
import assert from 'node:assert/strict'
import { hour, day, initialWindow, schema, template, type Policy } from '../lib/domain'
import { choose, fitModel, random, type Observation } from '../lib/engine'
import { inWindow } from '../lib/feedback'
import { probeChoice, probeRate } from '../lib/drift'
import { resolveTouch, summarizeTouches, type Candidate } from '../lib/multitouch'

const ids = ['email', 'push', 'in_app', 'no_action']
const seed = 20340201,
  size = 100000,
  days = 14,
  volume = 1000,
  pairs = 100,
  contextualPairs = 20,
  contextualSeed = 20350201
const start = Date.UTC(2026, 5, 1)
function policy(enabled: boolean, hours = [24, 24, 24, 24], personalized = false): Policy {
  return schema.parse({
    ...template,
    hours: 24,
    features: personalized ? [{ name: 'vip', type: 'bool', max: 1, values: [], required: true }] : [],
    algorithm: personalized ? 'contextual' : 'thompson',
    multiTouch: enabled ? { lookbackHours: 168 } : undefined,
    actions: ids.map((id, i) => ({
      id,
      name: id,
      condition: '',
      attributionHours: hours[i],
      attributionFrom: i === 3 ? 'decision' : 'delivered',
    })),
  })
}
function contact(p: Policy, action: string, at: number, id: string): Candidate {
  const window = initialWindow(p, action, at)
  return {
    p,
    action,
    d: {
      id,
      at,
      write: 'accepted',
      ...window,
      executions: action === 'no_action' ? [] : [{ at, received: at, delivery: 'delivered' }],
    },
  }
}

// Select the causal source BEFORE drawing a response delay. A later delivery
// can precede that response. The time rule does not get to see its cause.
function audit(mode: 'single' | 'repeat' | 'cross' | 'early' | 'ties') {
  const rng = random(seed),
    p = policy(true, [72, 24, 6, 24])
  const counts = () => ({ correct: 0, wrong: 0, abstained: 0 })
  const results = { v131: counts(), v132TimeOnly: counts(), v132Linked60: counts() }
  let overlap = 0
  for (let k = 0; k < size; k++) {
    const channels =
      mode === 'single'
        ? ['push']
        : mode === 'repeat'
          ? ['push', 'push', 'push']
          : mode === 'ties'
            ? ['push', 'email']
            : ['email', 'push', 'in_app']
    const spacing = mode === 'ties' ? 0 : (4 + 28 * rng()) * hour
    const rows = channels.map((action, i) => contact(p, action, start + i * spacing, String(i)))
    const source = rows[mode === 'early' ? 0 : Math.floor(rng() * rows.length)].d
    const at =
      source.at + (source.end - source.at) * (mode === 'early' ? 0.75 + 0.25 * rng() : rng() ** 2)
    const matches = rows.filter(({ d }) => inWindow(d, at))
    assert.ok(matches.includes(rows[Number(source.id)]))
    if (matches.length > 1) overlap++
    const owners = {
      v131: matches.length === 1 ? matches[0].d.id : undefined,
      v132TimeOnly: resolveTouch(matches).owner,
      v132Linked60: resolveTouch(matches, rng() < 0.6 ? source.id : undefined).owner,
    }
    for (const key of Object.keys(owners) as (keyof typeof owners)[]) {
      results[key][
        owners[key] === undefined ? 'abstained' : owners[key] === source.id ? 'correct' : 'wrong'
      ]++
    }
  }
  return {
    overlap,
    ...Object.fromEntries(
      Object.entries(results).map(([key, r]) => [
        key,
        {
          ...r,
          correctRate: r.correct / size,
          precision: r.abstained === size ? null : r.correct / (size - r.abstained),
        },
      ]),
    ),
  }
}

// Exogenous earlier campaigns. Each present-day assignment gets a fresh
// subject, with common history, eligibility, potential outcome and probe draws.
const groups = {
  single: [{ past: [], rates: [0.15, 0.22, 0.12, 0.02] }],
  repeat: [
    { past: ['email', 'email'], rates: [0.04, 0.2, 0.12, 0.02] },
    { past: ['push', 'push'], rates: [0.18, 0.05, 0.12, 0.02] },
    { past: ['in_app', 'in_app'], rates: [0.15, 0.22, 0.04, 0.02] },
  ],
  cross: [
    { past: ['email', 'push'], rates: [0.08, 0.06, 0.21, 0.02] },
    { past: ['push', 'in_app'], rates: [0.2, 0.09, 0.05, 0.02] },
    { past: ['in_app', 'email'], rates: [0.06, 0.22, 0.08, 0.02] },
  ],
}
const scenarios = {
  ...groups,
  overlapTimeOnly: groups.cross,
  overlap: groups.cross,
  neutral: groups.cross.map((g) => ({ ...g, rates: groups.single[0].rates })),
}
type Scenario = keyof typeof scenarios

function trial(mode: Scenario, enabled: boolean, run: number, personalized: boolean) {
  const p = policy(enabled, undefined, personalized),
    rng = random(run),
    probe = random(run + 2026),
    draw = random(run + 5000)
  const shared = mode === 'overlap' || mode === 'overlapTimeOnly'
  const features = personalized ? { vip: false } : {}
  const cells = scenarios[mode].map(({ past, rates }) => ({
    past,
    rates,
    best: Math.max(...rates),
    totals: ids.map(() => [0, 0]),
  }))
  let expected = 0,
    hits = 0,
    optimal = 0,
    excluded = 0,
    repeatLast = 0,
    miscredited = 0
  for (let n = 0; n < days; n++) {
    const now = start + n * day
    const buckets = cells.map(({ past, ...g }) => {
      // Older campaign windows have closed, except for the overlap experiment.
      const contacts = past.map((channel, i) => ({
        channel,
        at: now - (shared ? [16, 8] : [60, 30])[i] * hour,
        responded: false,
      }))
      return {
        ...g,
        past,
        touch: enabled ? summarizeTouches(now, 168, contacts) : undefined,
        earlier: shared ? contacts.map((e, i) => contact(p, e.channel, e.at, 'old' + i)) : [],
      }
    })
    const samples: Observation[] = []
    for (const g of buckets)
      g.totals.forEach((counts, i) =>
        counts.forEach((weight, value) => {
          if (weight)
            samples.push({ action: ids[i], features, touch: g.touch, fold: false, value, weight })
        }),
      )
    // Identical context summaries in different days have identical cell keys.
    const model = { id: 'M' + n, ...fitModel(p, samples) }
    const current = ids.map((id) => contact(p, id, now, 'current'))
    for (let j = 0; j < volume; j++) {
      const g = buckets[Math.floor(rng() * buckets.length)]
      const selected = choose(p, features, model, Math.floor(draw() * 2 ** 32), undefined, g.touch)
      const i = ids.indexOf(probeChoice(probe(), probe(), ids)?.action ?? selected.action)
      const rate = g.rates[i],
        response = rng() < rate,
        olderResponse = rng() < 0.06,
        linked = rng() < 0.6 && mode !== 'overlapTimeOnly'
      expected += rate
      hits += Number(response)
      optimal += Number(rate === g.best)
      repeatLast += Number(ids[i] === g.past.at(-1))
      // In this combined stress test a prior campaign can convert instead.
      // Outcomes are scored on the current decision only, independent of credit.
      if (shared && (response || olderResponse)) {
        const cause = response ? 'current' : 'old0'
        const eligible = [...g.earlier, current[i]].filter(({ d }) => inWindow(d, now + 4 * hour))
        const owner = resolveTouch(eligible, linked && (i !== 3 || !response) ? cause : undefined).owner
        if (owner !== 'current') {
          excluded++
          continue
        }
        if (!response) miscredited++
        g.totals[i][1]++
      } else g.totals[i][Number(response)]++
    }
  }
  const total = volume * days
  return {
    expected: expected / total,
    realized: hits / total,
    optimal: optimal / total,
    repeatLast: repeatLast / total,
    excluded: excluded / total,
    miscredited: miscredited / total,
  }
}

function mean(values: number[]) {
  return values.reduce((a, b) => a + b, 0) / values.length
}
function compare(mode: Scenario, personalized = false) {
  const first = personalized ? contextualSeed : seed
  const runs = Array.from({ length: personalized ? contextualPairs : pairs }, (_, j) => [
    trial(mode, false, first + j, personalized),
    trial(mode, true, first + j, personalized),
  ])
  return Object.fromEntries(
    (Object.keys(runs[0][0]) as (keyof ReturnType<typeof trial>)[]).map((k) => {
      const a = runs.map((r) => r[0][k]),
        b = runs.map((r) => r[1][k])
      const delta = b.map((v, i) => v - a[i]),
        avg = mean(delta)
      const half =
        (personalized ? 2.093 : 1.984) *
        Math.sqrt(mean(delta.map((v) => (v - avg) ** 2)) / (runs.length - 1))
      if (mode === 'single') assert.deepEqual(a, b)
      return [k, { v131: mean(a), v132: mean(b), delta: avg, interval95: [avg - half, avg + half] }]
    }),
  )
}

const attribution = Object.fromEntries(
  (['single', 'repeat', 'cross', 'early', 'ties'] as const).map((m) => [m, audit(m)]),
)
const decisions = Object.fromEntries((Object.keys(scenarios) as Scenario[]).map((m) => [m, compare(m)]))
const contextual = Object.fromEntries(
  (['single', 'repeat', 'cross', 'neutral'] as const).map((m) => [m, compare(m, true)]),
)
console.log(
  JSON.stringify(
    {
      seed,
      size,
      days,
      volume,
      pairs,
      contextualSeed,
      contextualPairs,
      probeRate,
      scenarios,
      attribution,
      decisions,
      contextual,
    },
    null,
    2,
  ),
)
