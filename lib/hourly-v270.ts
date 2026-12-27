import type { Policy, Score } from './domain'

export type HourlyProtection = Record<
  string,
  {
    reason: 'execution' | 'payment'
    from: number
    expires: number
    n: number
    rate: number
    baseline?: number
    hours?: 1 | 2 | 3 | 4 | 5 | 6
    early?: true
  }
>

// Apply before both ranking and payment allocation. The arm stays in the
// randomized pool with its true marginal probability for recovery probes.
export function applyHourly(p: Policy, scores: Score[], protection?: HourlyProtection, at?: number) {
  const stopped: string[] = []
  if (!p.revenue?.uplift?.v250?.responsive || !protection || at == null) return stopped
  for (const score of scores) {
    const alert = protection[score.id]
    if (!alert || score.id === 'no_action' || !score.uplift) continue
    if (at >= alert.from && at < alert.expires) {
      // A small first-hour payment cohort alone cannot justify a move to
      // a worse alternative. Check this person's eligible, supported arms,
      // excluding other stopped arms. Execution failures remain unconditional.
      if (alert.early && alert.reason === 'payment') {
        const stressed = (score.payRate ?? 0) * (alert.rate / alert.baseline!)
        const backup = scores.some((s) => {
          if (s.id === score.id || s.payRate == null || s.payRate <= stressed) return false
          const other = protection[s.id]
          if (other && other.from <= at && at < other.expires) return false
          return s.id === 'no_action'
            ? (s.uplift?.controlN ?? 0) >= p.revenue!.uplift!.minSamples
            : s.draw > 1e-12 && s.uplift?.effectCents != null
        })
        if (!backup) continue
      }
      score.draw = 0
      score.uplift.guarded = true
      stopped.push(score.id)
    }
  }
  return stopped
}
