import type { Channels, Channel, Cut, Span, Totals } from './member-contract'

// All monetary values in cents. Metrics are cumulative totals; paired deltas
// are per member in cents, or fractions for guardrails.
export const strategies = ['long', 'ai', 'rules', 'none'] as const
export type Strategy = (typeof strategies)[number]
export type Reference = 'ai' | 'rules'
export type ObjectiveTotal = Totals & {
  n: number
  net: number
  repeat: number
  organicRepeat: number
  late: number
  reached: number
  allowed: Channels
  out: Channels
  sent: Channels
  delivered: Channels
  actions: Record<string, number>
}
export type ObjectivePoint = {
  day: Cut
  groups: Record<Strategy, ObjectiveTotal>
  vs: Record<Reference, Span>
}
export type Risk = Channel | 'late'
export type Safety = Span & { state: '通过' | '越界' | '证据不足' }
export type ObjectiveView = {
  stage: string
  points: ObjectivePoint[]
  guards: Record<Reference, Record<Risk, Safety>>
}
export type Breakdown = {
  action: string
  bonus?: number
  short: number // estimated 72h net lift vs no contact
  future: number // estimated incremental payment after refunds days 4–28 vs no contact
  fatigue: number // positive penalty
  risk: number // probability
  optout: number // positive penalty
  total: number // short + future - fatigue - optout
}
export type Example = {
  id: string
  day: number
  stage: string
  entry: string
  burden: number
  previous: string // frozen original policy on same long trajectory inputs
  chosen: string
  rule: string
  scores: Breakdown[]
}
export type ObjectiveReport = {
  config: {
    n: number
    seed: number
    warm: number
    weeks: number
    exitCents: number
    fatigueCents: number
    decay: number
    repeatCents?: number
    minGain: number
    maxOptout: number
    minLate: number
  }
  overall: ObjectiveView
  stages: ObjectiveView[]
  examples: Example[]
  // Assigned-arm check. Same A cohort, same B control, auxiliary Welch intervals.
  assigned: {
    long: number
    ai: number
    rules: number
    nA: number
    nB: number
    longVsRules: Span
    aiVsRules: Span
  }
  // One new-policy trajectory compared against original suggestions at identical inputs
  migration: { from: string; to: string; n: number }[]
  validation: { n: number; vs: Record<Reference, Span> }
}
