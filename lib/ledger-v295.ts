import { z } from 'zod'
import { attributionEnd, key, player, type Decision, type Policy } from './domain'
import type { Store, Tables } from './store'

// Event ids are unique only within the original event source. Revisions
// replace the full snapshot for that order, never deltas to add again.
const cents = z.number().int().min(0).max(1_000_000_000)
export const costEntry = z.strictObject({
  sourceId: key,
  eventId: player,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  refundCents: cents,
  fulfillmentCents: cents,
  otherCents: cents,
})
export type CostEntry = z.infer<typeof costEntry>
export const ledgerScope = (source: string) => 'v295-costs/' + source
export const revisionsScope = (source: string) => 'v295-revisions/' + source
type Adjustment = { entry: CostEntry; received: number }
type Payment = Tables['event']

export function readEntries(s: Store, source: string, asOf: number) {
  const entries = new Map<string, CostEntry>()
  const read = (raw: string) => {
    const { entry, received }: Adjustment = JSON.parse(raw)
    if (received > asOf) return
    const old = entries.get(entry.eventId)
    if (!old || old.revision < entry.revision) entries.set(entry.eventId, entry)
  }
  const snapshot = asOf < s.now()
  for (const raw of s.all('meta', snapshot ? revisionsScope(source) : ledgerScope(source))) read(raw)
  return entries
}

export function corrections(s: Store, p: Policy, now: number) {
  const entries = readEntries(s, p.source, now)
  const byPlayer = new Map<string, Payment[]>()
  const totals = new Map<string, number>()
  const populations = new Map(s.all('binding').map((b) => [b.id, b.config.population]))
  const extended = new Map<string, Record<string, number>>()
  for (const entry of entries.values()) {
    const e = s.get('event', entry.eventId, p.source)
    if (!e || e.event_name !== p.event || e.received > now) continue
    totals.set(e.event_id, entry.refundCents + entry.fulfillmentCents + entry.otherCents)
    if (!byPlayer.has(e.player_key)) byPlayer.set(e.player_key, [])
    byPlayer.get(e.player_key)!.push(e)
  }
  const event = (id: string) => totals.get(id) ?? 0
  const actual = new Map<string, number>()
  function deduction(d: Decision, comparison?: string) {
    if (!actual.has(d.id)) {
      const owned = new Set(d.rewards.at(-1)?.eventIds ?? [])
      const adjusted = Array.from(owned).filter((id) => totals.has(id))
      if (adjusted.length)
        actual.set(
          d.id,
          adjusted.reduce((v, id) => v + event(id), 0),
        )
      if (d.controlCents && byPlayer.has(d.player)) {
        const control: Record<string, number> = {}
        for (const id of Object.keys(d.controlCents)) {
          const end = attributionEnd(p, id, d.at)
          let value = 0
          for (const e of byPlayer.get(d.player)!) {
            if (e.population !== populations.get(d.binding) || e.occurred_at >= end) continue
            if (owned.has(e.event_id) || (e.occurred_at >= d.end && !e.decision_id))
              value += event(e.event_id)
          }
          control[id] = value
        }
        extended.set(d.id, control)
      }
    }
    return comparison == null ? (actual.get(d.id) ?? 0) : (extended.get(d.id)?.[comparison] ?? 0)
  }
  return { event, deduction, actual, extended }
}
export type Ledger = ReturnType<typeof corrections>
