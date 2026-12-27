import {
  dateKey,
  isEffective,
  reward,
  converted,
  settledCents,
  status,
  attributionStart,
  failedExecution,
  type State,
  type Policy,
  type Decision,
} from './domain'
import { paySummary } from './pay-guard'
import { profitSummary } from './profit'
function summarize(rows: Decision[], now: number, p?: Policy) {
  const capCents = p?.revenue?.capCents
  const settled = rows.filter((d) => reward(d) != null),
    success = settled.filter(converted).length
  const amounts = capCents ? settled.map((d) => settledCents(d)!) : []
  const totalCents = amounts.reduce((sum, v) => sum + v, 0)
  const waiting = rows.filter((d) => status(d, now) === '待补数据').length
  const tracked = rows.filter((d) => d.attributionFrom && d.attributionFrom !== 'decision')
  const confirmed = tracked.filter((d) => attributionStart(d) !== undefined)
  const failed = tracked.filter(failedExecution).length
  return {
    ...(p?.revenue?.payGuard && { payGuard: paySummary(p.revenue.payGuard, rows) }),
    ...(p?.revenue?.costs && { profit: profitSummary(p, rows, totalCents) }),
    total: rows.length,
    settled: settled.length,
    success,
    mean: settled.length ? success / settled.length : null,
    ...(capCents !== undefined && {
      revenue: {
        totalCents,
        perSettledCents: settled.length ? totalCents / settled.length : null,
        perPayerCents: success ? totalCents / success : null,
        capped: amounts.filter((v) => v > capCents).length,
        excessCents: amounts.reduce((sum, v) => sum + Math.max(0, v - capCents), 0),
        meanReward: settled.length
          ? settled.reduce((sum, d) => sum + reward(d)!, 0) / settled.length
          : null,
      },
    }),
    waiting,
    execution: {
      tracked: tracked.length,
      confirmed: confirmed.length,
      failed,
      pending: tracked.length - confirmed.length - failed,
      rate: confirmed.length + failed ? confirmed.length / (confirmed.length + failed) : null,
      meanDelayMs: confirmed.length
        ? Math.round(
            confirmed.reduce((sum, d) => sum + attributionStart(d)! - d.at, 0) / confirmed.length,
          )
        : null,
    },
  }
}
function inRange(t: number, from: string, to: string) {
  const k = dateKey(t)
  return (!from || k >= from) && (!to || k <= to)
}
export function filteredRecords(s: State, from: string, to: string, action: string) {
  // Keep failures and retries in request metrics, even if the original decision predates the filter.
  const candidates = action ? s.decisions.filter((d) => d.eval.action === action) : s.decisions
  const ids = action ? new Set(candidates.map((d) => d.id)) : null
  const requests = s.requests.filter(
    (r) => inRange(r.at, from, to) && (!ids || ids.has(r.decision ?? '')),
  )
  const generated = candidates.filter((d) => inRange(d.at, from, to))
  const rows = generated.filter(isEffective)
  const predictions = s.batches
    .filter((b) => inRange(b.at, from, to))
    .flatMap((b) => b.rows)
    .filter((r) => !action || r.eval?.action === action)
  return { rows, requests, generated, predictions }
}
export function metrics(s: State, from = '', to = '', action = '') {
  const { rows, requests, generated, predictions } = filteredRecords(s, from, to, action)
  const p = s.bindings.find((b) => b.id === s.id)?.config
  const days = new Map<string, Decision[]>()
  for (const d of rows) {
    const k = dateKey(d.at)
    if (!days.has(k)) days.set(k, [])
    days.get(k)!.push(d)
  }
  const delays = rows
    .filter((d) => d.visible !== undefined && d.accepted !== undefined)
    .map((d) => d.visible! - d.accepted!)
  const confirmed = requests.filter((r) => !r.error && r.write === 'accepted').length
  const missing = requests.filter((r) => r.error?.startsWith('PRECOMPUTE_')).length
  const touches = p?.multiTouch
    ? { history: 0, crossChannel: 0, direct: 0, unique: 0, last: 0, assisted: 0, unresolved: 0 }
    : undefined
  if (touches)
    for (const d of rows) {
      if (d.eval.touch?.count) touches.history++
      if (Object.keys(d.eval.touch?.channels ?? {}).length > 1) touches.crossChannel++
      if (d.attribution) touches[d.attribution.method]++
    }
  return {
    ...summarize(rows, s.now, p),
    ...(touches && { touches }),
    rows,
    requested: new Set(requests.map((r) => r.player).filter(Boolean)).size,
    missed: new Set(requests.filter((r) => r.error && !r.decision && r.player).map((r) => r.player))
      .size,
    predicted: predictions.filter((r) => r.eval).length,
    successRate: requests.length ? confirmed / requests.length : null,
    missingRate: p?.mode === 'batch' && requests.length ? missing / requests.length : null,
    generated: generated.length,
    unconfirmed: generated.length - rows.length,
    visibleDelay: delays.length ? Math.round(delays.reduce((x, y) => x + y, 0) / delays.length) : null,
    series: [...days.keys()].sort().map((day) => {
      const group = days.get(day)!
      return {
        day,
        ...summarize(group, s.now, p),
        split: (p?.actions ?? []).map((a) => group.filter((d) => d.eval.action === a.id).length),
      }
    }),
    actions: (p?.actions ?? []).map((a, i) => ({
      ...a,
      i,
      ...summarize(
        rows.filter((d) => d.eval.action === a.id),
        s.now,
        p,
      ),
    })),
  }
}
