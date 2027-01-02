import { candidateModel } from './parallel-learning'
import { check, type Binding, type Model, type Policy } from './domain'
import { digest, type Store } from './store'
import { commercialStatistics, type CommercialUser, type CommercialPlan } from './commercial-statistics'

export type Champion = {
  binding: string
  model: string
  version: string
  snapshot: string
  ledger: number
  contract: string
}
const registry = 'published-champions'
const policyKey = (p: Policy) => digest([p.id, p.source, p.property])
export function champion(s: Store, p: Policy): Champion | undefined {
  const raw = s.get('meta', policyKey(p), registry)
  return raw ? (JSON.parse(raw) ?? undefined) : undefined
}
export function register(s: Store, p: Policy, entry?: Champion) {
  s.put('meta', policyKey(p), JSON.stringify(entry ?? null), registry)
}
export function evidenceValid(s: Store, c: Champion) {
  const b = s.get('binding', c.binding)
  const donor = b?.config.experiment?.confirmation?.candidateBinding
  return !!(
    b &&
    donor &&
    !b.paused &&
    b.confirmationPlan?.candidateVersion === c.version &&
    s.get('meta', b.id, 'verification-latest') === c.snapshot &&
    s.get('clock', 'version', 'experiment-finance:' + b.id) === c.ledger &&
    !s.get('meta', b.id, 'risk-stop') &&
    digest(candidateModel(s, donor) ?? null) === c.version &&
    digest(s.model(c.binding)) === c.version
  )
}
export const incumbentId = 'CHAMPION'
export function incumbentDraw(b: Binding, player: string) {
  return !!b.contest && parseInt(digest(['champion', b.id, player]).slice(0, 12), 16) < 2 ** 47
}
export function servingModel(s: Store, b: Binding, player: string, current: Model) {
  if (!incumbentDraw(b, player)) return current
  const model = s.get('model', incumbentId, b.id)
  check(
    model && b.contest && digest({ ...model, id: b.contest.model }) === b.contest.version,
    'CHAMPION_CHANGED',
  )
  return model
}

export type ContestRow = CommercialUser & { incumbent: boolean }
// The mixed AI arm is descriptive only. Evaluate the frozen challenger
// against manual, silence, AND the randomized incumbent on concurrent users.
export function comparePolicies(rows: ContestRow[], plan: CommercialPlan) {
  const incumbent = rows.filter((r) => r.incumbent)
  const challenger = rows.filter((r) => r.arm === 'ai' && !r.incumbent)
  const n = incumbent.length + challenger.length
  const imbalance = n > 0 && (incumbent.length - challenger.length) ** 2 / n > 10.828
  const againstBaselines = commercialStatistics(
    rows.filter((r) => !r.incumbent),
    plan,
    6,
  )
  const headToHead = commercialStatistics(
    [
      ...challenger,
      ...incumbent.map((r) => ({ ...r, arm: 'manual' as const })),
      ...rows.filter((r) => r.arm === 'holdout'),
    ],
    { ...plan, manualMarginCents: 0, minimum: { ...plan.minimum, manual: plan.minimum.ai } },
    6,
  ).comparisons[0]
  const interval = headToHead?.interval
  const status = imbalance
    ? 'blocked'
    : !interval
      ? 'insufficient'
      : interval.high < 0
        ? 'negative'
        : againstBaselines.status !== 'positive'
          ? againstBaselines.status
          : interval.low > 0
            ? 'positive'
            : 'inconclusive'
  return {
    incumbent: incumbent.length,
    challenger: challenger.length,
    imbalance,
    headToHead,
    againstBaselines,
    status,
  } as const
}
export type ContestResult = ReturnType<typeof comparePolicies>
