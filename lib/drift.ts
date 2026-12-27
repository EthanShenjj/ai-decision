import { day, hour, type Policy, type State } from './domain'

export const probeRate = 0.02
export const minimum = 200
export const week = 7 * day

type Config = NonNullable<Policy['monitor']>
export function probeCosts(p: Policy, config: Config) {
  return config.candidates.map((id) => p.rules?.budgets.find((b) => b.action === id)?.unitCents ?? 0)
}
export function capped(config: Config, usage: NonNullable<State['probeUsage']>, prices: number[]) {
  return (
    usage.count >= config.dailyLimit ||
    usage.cents + Math.max(...prices) > (config.dailyCents ?? Infinity)
  )
}

// Membership and conditional assignment must use independent uniform draws.
export function probeChoice(group: number, choice: number, candidates: string[], rate = probeRate) {
  if (group >= rate || candidates.length < 2) return
  return {
    action: candidates[Math.floor(choice * candidates.length)],
    probability: rate,
    ...(rate > probeRate ? { baseline: group < probeRate } : {}),
    conditional: 1 / candidates.length,
    candidates,
  }
}

export type Observation = {
  player: string
  at: number
  action: string
  value?: number
  issue?: 'coverage' | 'delivery'
}
export function wilson(hits: number, n: number): [number, number] {
  if (!n) return [0, 1]
  const z = 1.96,
    p = hits / n
  const center = p + (z * z) / (2 * n),
    radius = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)
  const scale = 1 + (z * z) / n
  return [Math.max(0, (center - radius) / scale), Math.min(1, (center + radius) / scale)]
}

function compare(pair: string[], rows: Observation[], start: number, end: number, seen: Set<string>) {
  const counts = pair.map((action) => ({
    action,
    assigned: 0,
    valid: 0,
    hits: 0,
    coverage: 0,
    delivery: 0,
  }))
  for (const row of rows) {
    if (row.at < start || row.at >= end || seen.has(row.player)) continue
    // Select before examining the chosen path or outcome, including other arms.
    seen.add(row.player)
    const arm = counts[pair.indexOf(row.action)]
    if (!arm) continue
    arm.assigned++
    if (row.issue) arm[row.issue]++
    else if (row.value !== undefined) {
      arm.valid++
      arm.hits += row.value
    }
  }
  const arms = counts.map((c) => ({
    ...c,
    rate: c.valid ? c.hits / c.valid : null,
    loss: c.assigned ? 1 - c.valid / c.assigned : null,
    interval: wilson(c.hits, c.valid),
  }))
  const [a, b] = arms
  const gap = a.rate !== null && b.rate !== null ? a.rate - b.rate : 0
  const issue: Observation['issue'] | 'attrition' = arms.some((c) => c.coverage)
    ? 'coverage'
    : arms.some((c) => c.delivery)
      ? 'delivery'
      : a.loss !== null && b.loss !== null && Math.abs(a.loss - b.loss) > 0.05 + 1e-12
        ? 'attrition'
        : undefined
  const enough = arms.every((c) => c.valid >= minimum)
  const separated = a.interval[0] > b.interval[1] || b.interval[0] > a.interval[1]
  const leader =
    !issue && enough && separated && Math.abs(gap) >= 0.05 - 1e-12
      ? gap > 0
        ? a.action
        : b.action
      : undefined
  return { start, end, arms, issue, enough, leader }
}
export type Comparison = ReturnType<typeof compare>
export type Check = {
  baseline: Comparison
  recent: Comparison
  status: 'warning' | 'confirmed' | 'stable' | 'decline' | 'insufficient' | 'quality' | 'dismissed'
  review: boolean
}
export type Monitoring = {
  incident?: Observation['issue']
  start: number
  cutoff: number
  next: number
  checks: Check[]
  progress: Comparison
}

// Replaying the weekly calendar also handles delayed imports and corrections.
// Each review reuses its original 14-day baseline, discarding users already
// observed in either earlier window. Polling cannot create another week.
export function detect(
  pair: string[],
  rows: Observation[],
  start: number,
  cutoff: number,
  hours: number,
  holdInconclusive = true,
): Monitoring {
  const ordered = rows.slice().sort((a, b) => a.at - b.at)
  const checks: Check[] = []
  let next = start + 3 * week
  let left = 0,
    right = 0
  for (; next <= cutoff; next += week) {
    const prior = checks.at(-1)
    const review = prior?.status === 'warning'
    // A transition during a week may leave that week without a clear leader.
    // Decide before reading the next outcomes. Carry a clean baseline once,
    // never across a quality failure or insufficient sample.
    const hold =
      holdInconclusive &&
      prior?.status === 'stable' &&
      prior.baseline.end === next - 2 * week &&
      prior.baseline.leader &&
      !prior.recent.leader
    const from = review || hold ? prior!.baseline.start : next - 3 * week
    while (left < ordered.length && ordered[left].at < from) left++
    while (right < ordered.length && ordered[right].at < next) right++
    const window = ordered.slice(left, right)
    const seen = new Set<string>()
    const baseline = compare(pair, window, from, from + 2 * week, seen)
    if (baseline.end < next - week) compare(pair, window, baseline.end, next - week, seen)
    const recent = compare(pair, window, next - week, next, seen)
    let status: Check['status'] = 'stable'
    if (baseline.issue || recent.issue) status = 'quality'
    else if (!baseline.enough || !recent.enough) status = 'insufficient'
    else if (baseline.leader && recent.leader && baseline.leader !== recent.leader)
      status = review ? 'confirmed' : 'warning'
    else if (review) status = 'dismissed'
    else if (
      baseline.arms.every((a, i) => a.rate! - recent.arms[i].rate! >= 0.05) &&
      (baseline.arms[0].rate! - baseline.arms[1].rate!) *
        (recent.arms[0].rate! - recent.arms[1].rate!) >=
        0
    )
      status = 'decline'
    checks.push({ baseline, recent, status, review })
  }
  const progress = compare(
    pair,
    ordered,
    Math.max(start, cutoff - week),
    Math.max(start, cutoff),
    new Set(),
  )
  return { start, cutoff, next: next + hours * hour, checks, progress }
}

export const statusNames: Record<Check['status'], string> = {
  warning: '疑似反转，待复核',
  confirmed: '已确认相对效果反转',
  stable: '未发现反转',
  decline: '两条路径效果同步下降',
  insufficient: '随机样本不足',
  quality: '数据异常，暂停判断',
  dismissed: '未复现反转',
}
