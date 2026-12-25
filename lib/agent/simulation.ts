import { z } from 'zod'
import { audienceFailures } from '../constraints'
import { check, DomainError, inputFeatures, type Policy } from '../domain'
import { choose, eligible } from '../engine'
import { usageReader } from '../quota'
import type { Store } from '../store'
import { planSchema, preview } from './plan'
import { resolvePopulation, sourceSchema, type Population } from './populations'

const simulationRequest = z.strictObject({
  source: sourceSchema,
  plan: planSchema,
  baseline: planSchema.optional(),
})
const seed = 42

function run(s: Store, p: Policy, population: Population, at: number) {
  const { members } = population
  const missing = inputFeatures(p).filter((f) => !Object.hasOwn(members[0].values, f.name))
  check(!missing.length, '人群缺少策略字段', missing.map((f) => f.name).join('、'))
  // Supplied or generated history fully replaces live usage for these users.
  const ledger = usageReader(
    s,
    population.history === 'platform' || !p.rules ? p : { ...p, rules: { ...p.rules, frequency: null } },
    at,
  )
  const cap = p.rules?.frequency
  const channels = p.actions
    .filter((a) => a.id !== 'no_action')
    .map((a) => {
      const price = p.rules?.budgets.find((b) => b.action === a.id)
      return {
        id: a.id,
        name: a.name,
        count: 0,
        unit: price?.unitCents ?? null,
        budget: price?.dailyCents ?? null,
        spent: 0,
        limited: 0,
      }
    })
  const totals = {
    input: members.length,
    filtered: 0,
    frequency: 0,
    unauthorized: 0,
    budgetBlocked: 0,
    voluntary: 0,
    covered: 0,
    spent: 0,
    unpriced: 0,
  }
  for (const [i, { key, values, ages }] of members.entries()) {
    const usage = ledger.read(key)
    if (ages && cap) usage.contacts = ages.filter((age) => age < cap.hours).length
    try {
      const e = choose(p, values, { id: 'M000', params: {} }, seed + i, usage)
      if (audienceFailures(p.rules?.audience ?? [], e.features).length) {
        totals.filtered++
        continue
      }
      if (cap && usage.contacts >= cap.max) {
        totals.frequency++
        continue
      }
      const authorized = p.actions.filter(
        (a) => a.id !== 'no_action' && eligible(a.condition, e.features),
      )
      if (!authorized.length) {
        totals.unauthorized++
        continue
      }
      for (const a of authorized) {
        if (e.excluded[a.id]) channels.find((c) => c.id === a.id)!.limited++
      }
      if (e.action === 'no_action') {
        if (authorized.every((a) => e.excluded[a.id])) totals.budgetBlocked++
        else totals.voluntary++
        continue
      }
      const chosen = channels.find((c) => c.id === e.action)!
      chosen.count++
      totals.covered++
      if (chosen.unit === null) totals.unpriced++
      else {
        chosen.spent += chosen.unit
        totals.spent += chosen.unit
      }
      ledger.add(e.action)
    } catch (error) {
      if (!(error instanceof DomainError)) throw error
      throw new DomainError(error.code, '第 ' + (i + 2) + ' 行 ' + error.field)
    }
  }
  return { totals, channels }
}

export function simulate(s: Store, body: unknown) {
  const { source, plan, baseline } = simulationRequest.parse(body)
  const population = resolvePopulation(source)
  const config = preview(plan).config
  const original = baseline && preview(baseline).config
  const at = s.now()
  const evaluate = () => ({
    at,
    seed,
    history: population.history,
    source: source.kind,
    current: run(s, config, population, at),
    baseline: original ? run(s, original, population, at) : undefined,
  })
  if (population.history !== 'platform') return evaluate()
  // The two scenarios read the same SQLite snapshot even if a webhook arrives mid-run.
  s.db.exec('BEGIN')
  try {
    return evaluate()
  } finally {
    s.db.exec('ROLLBACK')
  }
}
export type Simulation = ReturnType<typeof simulate>
export type Scenario = Simulation['current']
