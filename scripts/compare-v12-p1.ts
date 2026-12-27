// Synthetic monitoring only. No external services, writes, scheduled tasks or live data.
import assert from 'node:assert/strict'
import { day, hour } from '../lib/domain'
import {
  detect,
  minimum,
  probeChoice,
  probeRate,
  wilson,
  type Check,
  type Observation,
} from '../lib/drift'
import { random } from '../lib/engine'
import { matureCutoff } from '../lib/learning'

const start = Date.UTC(2026, 0, 1) - 8 * hour,
  hours = 72,
  firstSeed = 20300101
const candidates = ['webhook', 'email', 'in_app', 'no_action']
const pair = ['email', 'in_app']
type Trial = {
  warning: number | null
  confirmed: number | null
  windows: number
  alerts: number
  confirmations: number
  declines: number
  short: number
}
type Scenario = 'boundary' | 'midweek' | 'stable' | 'equal' | 'weekend' | 'temporary'
const names: Scenario[] = ['boundary', 'midweek', 'stable', 'equal', 'weekend', 'temporary']
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
const rate = (n: number, total: number) => ({
  n,
  total,
  pct: (n / total) * 100,
  intervalPct: wilson(n, total).map((x) => 100 * x),
})
function summarize(trials: Trial[]) {
  function delays(kind: 'warning' | 'confirmed') {
    const days = trials.flatMap((t) => t[kind] ?? []).sort((a, b) => a - b)
    const counts: Record<number, number> = {}
    for (const d of days) counts[d] = (counts[d] ?? 0) + 1
    return {
      ...rate(days.length, trials.length),
      missed: trials.length - days.length,
      medianDays: days[Math.ceil(days.length * 0.5) - 1] ?? null,
      p90Days: days[Math.ceil(days.length * 0.9) - 1] ?? null,
      counts,
    }
  }
  return {
    warning: delays('warning'),
    confirmed: delays('confirmed'),
    windows: trials.reduce((n, t) => n + t.windows, 0),
    alerts: trials.reduce((n, t) => n + t.alerts, 0),
    confirmations: trials.reduce((n, t) => n + t.confirmations, 0),
    trialsWithDecline: trials.filter((t) => t.declines > 0).length,
    trialsWithEitherNotice: trials.filter((t) => t.declines > 0 || t.warning !== null).length,
    short: trials.reduce((n, t) => n + t.short, 0),
  }
}

function experiment(daily: number, repeats: number, scenarios: Scenario[], hold = true) {
  const trials = new Map(scenarios.map((name) => [name, [] as Trial[]]))
  const sampleSizes: number[] = []
  for (let seed = firstSeed; seed < firstSeed + repeats; seed++) {
    const group = random(seed),
      path = random(seed ^ 0x749a32c1),
      response = random(seed ^ 0x9271b63)
    const probes: Observation[] = [],
      uniforms: number[] = []
    // Geometric gaps generate the exact Bernoulli(2%) membership process for
    // independent users without iterating over 98% non-monitor decisions.
    const gap = () => Math.floor(Math.log1p(-group()) / Math.log1p(-probeRate))
    for (let i = gap(); i < daily * 59; i += 1 + gap()) {
      const assignment = probeChoice(0, path(), candidates)!
      // Every ID here is distinct, so dropping unrelated arms is lossless.
      if (!pair.includes(assignment.action)) continue
      probes.push({
        player: String(i),
        at: start + Math.floor(i / daily) * day,
        action: assignment.action,
      })
      uniforms.push(response())
    }
    sampleSizes.push(((probes.length / 59) * 7) / 2)
    for (const name of scenarios) {
      const shift = name === 'boundary' || name === 'temporary' ? 28 : name === 'midweek' ? 31 : null
      const days = shift === null ? 56 : shift + 28
      const rows: Observation[] = []
      for (let i = 0; i < probes.length; i++) {
        const p = probes[i],
          d = (p.at - start) / day
        if (d >= days) break
        const weekend = (new Date(p.at + 8 * hour).getUTCDay() + 6) % 7 >= 5
        const emailBest = shift === null || d < shift || (name === 'temporary' && d >= 35)
        const probability =
          name === 'equal'
            ? 0.17
            : ((p.action === 'email') === emailBest ? 0.22 : 0.12) *
              (name === 'weekend' && weekend ? 0.7 : 1)
        rows.push({ ...p, value: Number(uniforms[i] < probability) })
      }
      // Stable tests observe all 56 decision days plus their full feedback
      // windows. Reversal deadline is exactly 28 elapsed days after the shift.
      const now = start + days * day + (shift === null ? hours * hour : 0)
      const { checks } = detect(pair, rows, start, matureCutoff(now, hours), hours, hold)
      const relevant = (c: Check) =>
        shift === null ||
        (c.recent.end > start + shift * day &&
          c.baseline.leader === 'email' &&
          c.recent.leader === 'in_app')
      const warnings = checks.filter((c) => c.status === 'warning' && relevant(c))
      const confirmations = checks.filter(
        (c) =>
          c.status === 'confirmed' &&
          relevant(c) &&
          warnings.some((w) => w.recent.end === c.recent.start),
      )
      const delay = (c?: Check) =>
        c ? (c.recent.end + hours * hour - start) / day - (shift ?? 0) : null
      trials.get(name)!.push({
        warning: delay(warnings[0]),
        confirmed: delay(confirmations[0]),
        windows: checks.length,
        alerts: warnings.length,
        confirmations: confirmations.length,
        declines: checks.filter((c) => c.status === 'decline').length,
        short: checks.filter((c) => c.status === 'insufficient').length,
      })
    }
  }
  const results = Object.fromEntries([...trials].map(([name, list]) => [name, summarize(list)]))
  for (const result of Object.values(results)) assert.ok(result.confirmed.n <= result.warning.n)
  return { daily, repeats, meanPerArmWeek: mean(sampleSizes), results }
}
const quick = process.argv.includes('--quick')
const output = {
  source: 'synthetic-only',
  firstSeed,
  probeRate,
  minimum,
  hours,
  candidates,
  pair,
  main: experiment(10000, quick ? 10 : 2000, names),
  rolling: experiment(10000, quick ? 10 : 2000, ['boundary', 'midweek'], false),
  larger: experiment(50000, quick ? 5 : 500, ['boundary', 'midweek']),
  small: experiment(1000, quick ? 5 : 500, ['boundary', 'stable']),
}
console.log(JSON.stringify(output, null, 2))
