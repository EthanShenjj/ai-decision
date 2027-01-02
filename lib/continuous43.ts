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
  // The V4.3 response prior can initialize timing but cannot certify a
  // sequential policy. Later contacts are excluded from single-send cells.
  const single = structuredClone(p)
  delete single.experiment!.optimization!.intelligence!.program!.autopilot!.journey!.sequence
  const contracts = new Set([key, modelContract(single)])
  const donors: string[] = []
  let newest = 0
  const pool = new Map<string, { action_id: string; hour: number; sent: number; converted: number }>()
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
        contracts.has(modelContract(t.config)),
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
      const sent = d.executions?.find((x) => x.delivery === 'sent')?.at
      if (
        auto.journey.sequence &&
        (!sent || d.hermes.observed > b.start || d.steps44?.some((t) => t.hermes?.sent))
      )
        continue
      const action_id = d.eval.action,
        slot = localHour42(d.dispatch43?.at ?? d.at)
      if (!auto.hours.includes(slot)) continue
      const k = action_id + '/' + slot,
        cell = cells.get(k) ?? { action_id, hour: slot, sent: 0, converted: 0 }
      cell.sent++
      if (
        hits
          .get(d.player)
          ?.some((t) => t >= (auto.journey!.sequence ? sent! : d.at) && t < d.at + p.hours * hour)
      )
        cell.converted++
      cells.set(k, cell)
    }
    if (!cells.size) continue
    if (auto.journey.sequence) {
      newest ||= old.end
      const decay = 2 ** (-(newest - old.end) / (60 * day))
      for (const [k, x] of cells) {
        const total = pool.get(k) ?? { ...x, sent: 0, converted: 0 }
        total.sent += decay * x.sent
        total.converted += decay * x.converted
        pool.set(k, total)
      }
      donors.push(old.config.run)
      if (donors.length === 5) break
      continue
    }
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
  if (donors.length) {
    const cells = [...pool.values()]
      .map((x) => ({ ...x, sent: Math.round(x.sent), converted: Math.round(x.converted) }))
      .filter((x) => x.sent > 0)
    const version = importHistory42(s, b, {
      source_id: p.source,
      run_id: p.run,
      reference: donors[0],
      complete_through: new Date(newest).toISOString(),
      cells,
    })
    s.put('meta', b.id, donors.join('、'), 'donor43')
    s.log('V4.4 · 已冻结历史响应 ' + version.slice(0, 12), b.id)
    return version
  }
}
