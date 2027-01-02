import { day, hour, type Binding } from './domain'
import { modelContract } from './confirmation'
import { buildExperimentReport } from './experiment-report'
import { history42, importHistory42, localHour42 } from './timing42'
import type { Store } from './store'

// Eligible closed runs supply observational rates only, never records for fitting.
export function seedHistory43(s: Store, b: Binding) {
  const p = b.config,
    auto = p.experiment?.optimization?.intelligence?.program?.autopilot
  if (
    !auto?.journey ||
    p.experiment?.confirmation?.mode !== 'pilot' ||
    s.now() >= b.end ||
    history42(s, b) ||
    s.get('meta', b.id, 'permit42') ||
    s.all('decision', b.id).length
  )
    return
  const key = modelContract(p)
  for (const old of s
    .all('binding')
    .filter(
      (t) =>
        t.id !== b.id &&
        !t.paused &&
        t.config.source === p.source &&
        t.end <= Math.min(s.now(), b.start) &&
        t.end >= b.start - 180 * day &&
        t.config.experiment?.confirmation?.mode === 'pilot' &&
        modelContract(t.config) === key,
    )
    .sort((a, c) => c.end - a.end)) {
    const report = buildExperimentReport(s, old)
    if (
      !report.final ||
      !report.autonomy?.reconciled ||
      report.autonomy.risk.stop ||
      report.allocationWarning ||
      report.confirmation?.status === 'blocked'
    )
      continue
    const rows = s.all('decision', old.id).filter((d) => d.eval.arm)
    if (!rows.length || rows.some((d) => d.at + p.hours * hour > b.start)) continue
    const hits = new Map<string, number[]>()
    for (const e of s.all('event', p.source)) {
      if (e.population !== old.config.population || e.event_name !== p.event || e.received > b.start)
        continue
      const times = hits.get(e.player_key) ?? []
      times.push(e.occurred_at)
      hits.set(e.player_key, times)
    }
    const cells = new Map<string, { action_id: string; hour: number; sent: number; converted: number }>()
    for (const d of rows) {
      if (!d.hermes?.sent || d.eval.action === 'no_action') continue
      const action_id = d.eval.action,
        slot = localHour42(d.dispatch43?.at ?? d.at)
      if (!auto.hours.includes(slot)) continue
      const k = action_id + '/' + slot,
        cell = cells.get(k) ?? { action_id, hour: slot, sent: 0, converted: 0 }
      cell.sent++
      if (hits.get(d.player)?.some((t) => t >= d.at && t < d.at + p.hours * hour)) cell.converted++
      cells.set(k, cell)
    }
    if (!cells.size) continue
    const version = importHistory42(s, b, {
      source_id: p.source,
      run_id: p.run,
      reference: old.config.run,
      complete_through: new Date(old.end).toISOString(),
      cells: [...cells.values()],
    })
    s.put('meta', b.id, old.config.run, 'donor43')
    s.log('V4.3 · 已冻结同口径历史响应 ' + version.slice(0, 12), b.id)
    return version
  }
}
