import { dateKey, isEffective, reward, status, type State, type Decision } from './domain'
function summarize(rows: Decision[], now: number) {
  const settled = rows.filter((d) => reward(d) != null),
    success = settled.filter((d) => reward(d) === 1).length
  const waiting = rows.filter((d) => status(d, now) === '待补数据').length
  return {
    total: rows.length,
    settled: settled.length,
    success,
    mean: settled.length ? success / settled.length : null,
    waiting,
  }
}
export function metrics(s: State, from = '', to = '', action = '') {
  function inRange(t: number) {
    const k = dateKey(t)
    return (!from || k >= from) && (!to || k <= to)
  }
  // Keep failures and retries in request metrics, even if the original decision predates the filter.
  const candidates = action ? s.decisions.filter((d) => d.eval.action === action) : s.decisions
  const ids = action ? new Set(candidates.map((d) => d.id)) : null
  const requests = s.requests.filter((r) => inRange(r.at) && (!ids || ids.has(r.decision ?? '')))
  const generated = candidates.filter((d) => inRange(d.at))
  const rows = generated.filter(isEffective)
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
  return {
    ...summarize(rows, s.now),
    rows,
    requested: new Set(requests.map((r) => r.player).filter(Boolean)).size,
    missed: new Set(requests.filter((r) => r.error && !r.decision && r.player).map((r) => r.player))
      .size,
    predicted: s.batches
      .filter((b) => inRange(b.at))
      .flatMap((b) => b.rows)
      .filter((r) => r.eval && (!action || r.eval.action === action)).length,
    successRate: requests.length ? confirmed / requests.length : null,
    missingRate: p?.mode === 'batch' && requests.length ? missing / requests.length : null,
    generated: generated.length,
    unconfirmed: generated.length - rows.length,
    visibleDelay: delays.length ? Math.round(delays.reduce((x, y) => x + y, 0) / delays.length) : null,
    series: [...days.keys()].sort().map((day) => {
      const group = days.get(day)!
      return {
        day,
        ...summarize(group, s.now),
        split: (p?.actions ?? []).map((a) => group.filter((d) => d.eval.action === a.id).length),
      }
    }),
    actions: (p?.actions ?? []).map((a, i) => ({
      ...a,
      i,
      ...summarize(
        rows.filter((d) => d.eval.action === a.id),
        s.now,
      ),
    })),
  }
}
