import type { CoffeeRow } from './evaluation-coffee'
import type { CoffeeConfig } from './evaluation'

export const individualConfig: CoffeeConfig = {
  ids: ['individual', 'stage', 'adaptive', 'fine', 'individualOff', 'protected'],
  seed: 71000000,
  rounds: 100,
  scenario: 'heterogeneous',
}
export const studies = {
  validation: individualConfig,
  historical: { ...individualConfig, seed: 31000000, rounds: 100, scenario: 'base' },
  weak: { ...individualConfig, seed: 81000000, rounds: 30, scenario: 'weak' },
  placebo: { ...individualConfig, seed: 81000000, rounds: 30, scenario: 'placebo' },
  original: { ...individualConfig, seed: 20261226, rounds: 20, scenario: 'base' },
} satisfies Record<string, CoffeeConfig>

type Example = { views: number; coupon: number; engagement: number; action: string }
type Changes = { n: number; changed: number; net: number; expected: number }
export type IndividualStudy = {
  segments: Record<string, Changes>
  example?: { segment: string; candidates: string[]; previous: string; members: Example[] }
}

// Use the frozen decisions for both policies so a draw from the exploration
// branch cannot be mistaken for a difference learned from customer behavior.
export function trackIndividual() {
  const result: IndividualStudy = { segments: {} }
  const first = new Map<string, Example>()
  function visit(row: CoffeeRow) {
    const { segment, byArm, behavior } = row
    if (!behavior || !row.eligible) return
    const a = byArm.individualOff,
      b = byArm.protected
    if (!a) throw Error('个体诊断缺少关闭探索的模拟结果')
    const totals = (result.segments[segment] ??= { n: 0, changed: 0, net: 0, expected: 0 })
    totals.n++
    totals.changed += Number(a.action !== b.action)
    totals.net += a.grossCents - a.costCents - b.grossCents + b.costCents
    totals.expected += a.expectedCents - b.expectedCents
    // Select the first pair with the same stage and eligibility but different
    // actions. The selection criterion never looks at realized payoffs.
    if (result.example) return
    const { candidates, ...values } = behavior
    const key = JSON.stringify([segment, candidates])
    const prior = first.get(key)
    const member = { ...values, action: a.action }
    if (!prior) first.set(key, member)
    else if (prior.action !== a.action)
      result.example = { segment, candidates, previous: b.action, members: [prior, member] }
  }
  return { result, visit, nextRound: () => first.clear() }
}
