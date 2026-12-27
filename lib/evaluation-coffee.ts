import { coffeeSimulation, test, type CoffeeScenario } from './coffeebar-simulation'

export type CoffeeArm =
  | 'uplift'
  | 'stage'
  | 'personal'
  | 'rules'
  | 'none'
  | 'explore10'
  | 'protected'
  | 'adaptive'
  | 'fine'
  | 'individual'
  | 'individualOff'
  | 'auto'
  | 'autoOff'
type OptionalArm = 'individual' | 'individualOff' | 'auto' | 'autoOff'
type Outcome = {
  action: string
  grossCents: number
  costCents: number
  giftCents?: number
  expectedCents: number
  exploring?: boolean
}
export type CoffeeRow = {
  segment: string
  eligible: boolean
  oracleCents: number
  gate?: import('./domain').SegmentGate
  autoRate?: number
  behavior?: { views: number; coupon: number; engagement: number; candidates: string[] }
  byArm: Record<Exclude<CoffeeArm, OptionalArm>, Outcome> & Partial<Record<OptionalArm, Outcome>>
}
type ReplayRow = CoffeeRow & { candidates: string[]; upliftScores: import('./domain').Score[] }

// Each callback receives one matched test member. The simulator fits on a
// separate random sample and locks in all policies before revealing outcomes.
export function simulateCoffeeRound(
  seed: number,
  scenario: CoffeeScenario,
  visit: (row: ReplayRow) => void,
  evaluateIndividual = false,
  evaluateAuto = false,
): number {
  const { usable, next } = coffeeSimulation(seed, scenario, evaluateIndividual, evaluateAuto)
  for (let i = 0; i < test; i++) {
    const {
      segment,
      main,
      behavior,
      choices,
      candidates,
      evaluate,
      expected,
      explored,
      adaptiveExplored,
      individualExplored,
      autoExplored,
      gate,
      autoRate,
    } = next()
    const expectedByAction: Record<string, number> = {}
    let oracleCents = -Infinity
    for (const action of candidates) {
      const value = expected(action)
      expectedByAction[action] = value
      oracleCents = Math.max(oracleCents, value)
    }
    const byArm = {} as CoffeeRow['byArm']
    for (const k of Object.keys(choices) as CoffeeArm[]) {
      const action = choices[k]!
      const { gross, cost, giftCents } = evaluate(action)
      const outcome: Outcome = {
        action,
        grossCents: gross,
        costCents: cost,
        giftCents,
        expectedCents: expectedByAction[action],
      }
      if (k === 'explore10') outcome.exploring = explored
      if (k === 'adaptive') outcome.exploring = adaptiveExplored
      if (k === 'individual') outcome.exploring = individualExplored
      if (k === 'auto') outcome.exploring = autoExplored
      byArm[k] = outcome
    }
    const row: ReplayRow = {
      segment: segment.name,
      candidates,
      upliftScores: main.scores,
      eligible: candidates.length > 1,
      oracleCents,
      byArm,
    }
    if (evaluateAuto) {
      if (gate) row.gate = { ...gate }
      row.autoRate = autoRate
    }
    if (evaluateIndividual || evaluateAuto)
      row.behavior = {
        views: behavior.menu_views_30d,
        coupon: behavior.coupon_click_pct_90d,
        engagement: behavior.content_engagement_pct_30d,
        candidates: [...candidates],
      }
    visit(row)
  }
  return usable
}
