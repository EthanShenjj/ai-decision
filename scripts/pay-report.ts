import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import type { run } from './pay-comparison'
import { mean, summarize } from './pay-trial'

type Run = ReturnType<typeof run>
type Daily = Run['daily'][number]
function describe(days: Daily[], traffic: number) {
  const sum = (key: keyof Daily) => days.reduce((a, d) => a + d[key], 0)
  const count = sum('count')
  const n = traffic * days.length
  return {
    paid: sum('paid') / days.length,
    pass: sum('pass') / days.length,
    sms: sum('sms') / days.length,
    net: sum('net') / days.length,
    corrected: count,
    averageBps: count ? sum('sumBps') / count : null,
    atCeiling: sum('atCeiling'),
    ceilingShare: sum('atCeiling') / n,
    shocks: sum('shocks'),
    shockDays: days.filter((d) => d.shocks > 0).length,
    reduced: sum('reduced'),
    belowFloor: sum('belowFloor'),
    lossShare: sum('positiveBaseCents') ? sum('costCents') / sum('positiveBaseCents') : null,
    peakLoss: Math.max(...days.map((d) => d.peakLoss)),
  }
}

export function reportVersion(
  runs: Run[],
  affected: Run[],
  { days, daily }: { days: number; daily: number },
  shock?: number,
) {
  const metrics = summarize(runs.map((r) => r.metrics)) as Run['metrics']
  const times = affected
    .map((p) => p.elapsed)
    .filter((t) => t >= 0)
    .sort((a, b) => a - b)
  const q = (f: number) => times[Math.ceil(f * affected.length) - 1] ?? null
  const series = Array.from({ length: days }, (_, i) => ({
    day: i + 1,
    ...describe(
      runs.map((r) => r.daily[i]),
      daily,
    ),
  }))
  const period = runs.flatMap((r) => r.daily.slice(shock ?? 0))
  return {
    ...metrics,
    passed: runs.filter((r) => r.metrics.pass).length,
    recovery:
      shock == null
        ? undefined
        : {
            affected: affected.length,
            censored: affected.length - times.length,
            meanDays: times.length === affected.length && times.length ? mean(times) : null,
            medianDays: q(0.5),
            p90Days: q(0.9),
            within2Days: times.filter((t) => t <= 2).length,
            within3Days: times.filter((t) => t <= 3).length,
            within7Days: times.filter((t) => t <= 7).length,
            passNextDay: affected.filter((p) => p.daily[shock + 1].pass).length,
          },
    checked: series.reduce((a, d) => a + d.corrected, 0),
    window: describe(period, daily),
    series,
  }
}

export function paired(differences: number[]) {
  const delta = mean(differences)
  const t = differences.length === 20 ? 2.093 : 2.023
  const half = t * Math.sqrt(mean(differences.map((d) => (d - delta) ** 2)) / (differences.length - 1))
  return { delta, ci95: [delta - half, delta + half] }
}

export function writeReport(file: string, output: unknown) {
  const rounded = (_: string, v: unknown) => (typeof v === 'number' ? +v.toFixed(8) : v)
  if (process.argv.includes('--sync-view')) {
    const html = readFileSync(file, 'utf8')
    const slot = /(<script id="experiment" type="application\/json">)[^<]*(<\/script>)/
    assert.ok(slot.test(html))
    writeFileSync(
      file,
      html.replace(slot, (_, start, end) => start + JSON.stringify(output, rounded) + end),
    )
  }
  console.log(JSON.stringify(output, rounded, 2))
}
