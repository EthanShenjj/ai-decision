import { day, type Decision, type Policy } from './domain'
import { signal } from './history-v280'
import type { Ledger } from './ledger-v295'

// The target's future population is unknown at publication. Freeze results
// per categorical cell and let the actual decision look up its own cell.
// Numeric affinity uses only pre-decision inputs from settled local rows.
export type Candidate = { policy: string; bindings: string[]; rows: Decision[] }
function strata(p: Policy, rows: Decision[]) {
  const categories = p.features.filter((f) => !f.eligibilityOnly && f.type !== 'number')
  const cells = new Map<string, Decision[]>()
  for (const d of rows) {
    const k = JSON.stringify(categories.map((f) => d.eval.features[f.name]))
    if (!cells.has(k)) cells.set(k, [])
    cells.get(k)!.push(d)
  }
  return cells
}
function affinity(p: Policy, rows: Decision[], target: Decision[]) {
  if (target.length < 8) return 1
  let distance = 0,
    count = 0
  for (const f of p.features) {
    if (f.type !== 'number' || f.eligibilityOnly) continue
    const mean = (data: Decision[]) => {
      let n = 0,
        sum = 0
      for (const d of data) {
        const x = d.eval.features[f.name]
        if (typeof x === 'number' && Number.isFinite(x)) {
          n++
          sum += x
        }
      }
      if (n >= 8) return sum / n
    }
    const x = mean(rows),
      y = mean(target)
    if (x == null || y == null) continue
    distance += Math.abs(x - y) / Math.max(1, f.max)
    count++
  }
  return count ? Math.exp((-3 * distance) / count) : 1
}

type Vote = Candidate & { key: string; best: string; score: number }
export function rankSources(
  p: Policy,
  candidates: Candidate[],
  local: Decision[],
  ledger: Ledger,
  at: number,
) {
  const minimum = Math.max(8, p.revenue!.uplift!.minSamples)
  const localCells = strata(p, local)
  const buckets = new Map<string, Vote[]>()
  const accepted: Vote[] = []
  for (const c of candidates) {
    for (const [key, rows] of strata(p, c.rows)) {
      const evidence = signal(p, rows, minimum, ledger)
      if (!evidence) continue
      const recency =
        rows.reduce((n, d) => n + 2 ** (Math.min(0, d.at - at) / (45 * day)), 0) / rows.length
      const reliability =
        Math.min(1, Math.sqrt(evidence.support / (4 * minimum))) * Math.min(1, evidence.strength / 3)
      const score = recency * reliability * affinity(p, rows, localCells.get(key) ?? [])
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key)!.push({ ...c, key, rows, best: evidence.id, score })
    }
  }
  for (const [key, votes] of buckets) {
    const own = signal(p, localCells.get(key) ?? [], 8, ledger)
    const tally = new Map<string, number>()
    let total = 0
    for (const v of votes) {
      tally.set(v.best, (tally.get(v.best) ?? 0) + v.score)
      total += v.score
    }
    // A narrow weighted plurality is insufficient. New local evidence
    // can veto a frozen winner, never introduce a new donor or a new cell.
    for (const v of votes) {
      if (own && own.id !== v.best) continue
      if (tally.get(v.best)! >= 0.7 * total) accepted.push(v)
    }
  }
  return accepted.sort((a, b) => b.score - a.score || a.policy.localeCompare(b.policy))
}
