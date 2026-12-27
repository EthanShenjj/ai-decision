import {
  attributionStart,
  day,
  hour,
  isEffective,
  converted,
  type Decision,
  type Policy,
  type TouchContext,
} from './domain'
import type { Store } from './store'

export type Touch = { at: number; channel: string; responded: boolean }

export function summarizeTouches(asOf: number, lookbackHours: number, history: Touch[]): TouchContext {
  const out: TouchContext = { asOf, count: 0, recent24: 0, channels: {} }
  let latest = -Infinity
  for (const { at, channel, responded } of history) {
    if (at >= asOf || at < asOf - lookbackHours * hour) continue
    const c = (out.channels[channel] ??= { count: 0, lastAt: at, responses: 0 })
    c.count++
    c.lastAt = Math.max(c.lastAt, at)
    if (responded) c.responses++
    out.count++
    if (at >= asOf - day) out.recent24++
    if (at > latest) {
      latest = at
      out.last = channel
    } else if (at === latest && out.last !== channel) delete out.last
  }
  return out
}

// A receipt can arrive after the next decision. Never reconstruct a training
// snapshot from today's ledger. Read once per prediction, including batch mode.
export function touchReader(s: Store, p: Policy, asOf: number) {
  if (!p.multiTouch) return () => undefined
  const { lookbackHours } = p.multiTouch
  const query = s.db.prepare(`
    SELECT d.data AS decision, b.data AS binding
    FROM decision d JOIN binding b ON b.scope='' AND b.id=d.scope
    WHERE d.id=? AND json_extract(b.data,'$.config.source')=?
      AND json_extract(b.data,'$.config.identity')=? AND json_extract(b.data,'$.config.identityType')=?
      AND json_extract(d.data,'$.write')='accepted' AND json_extract(d.data,'$.executions') IS NOT NULL
  `)
  return (player: string) => {
    const history: Touch[] = []
    for (const row of query.all(player, p.source, p.identity, p.identityType)) {
      const d: Decision = JSON.parse(String(row.decision))
      if (d.eval.blocked || d.eval.action === 'no_action' || (d.accepted ?? d.at) > asOf) continue
      const receipt = d.executions?.find((e) => e.delivery === d.attributionFrom)
      if (!receipt || receipt.received > asOf || attributionStart(d) === undefined) continue
      const prior: Policy = JSON.parse(String(row.binding)).config
      const channel = prior.actions.find((a) => a.id === d.eval.action)?.channel ?? d.eval.action
      history.push({
        channel,
        at: receipt.at,
        responded:
          prior.event === p.event &&
          !d.conflict &&
          (!d.creditAudit || !!d.event) &&
          converted(d) &&
          d.rewards.at(-1)!.at <= asOf &&
          (d.eventReceived ?? Infinity) <= asOf,
      })
    }
    return summarizeTouches(asOf, lookbackHours, history)
  }
}

function channels(p: Policy) {
  return [...new Set(p.actions.filter((a) => a.id !== 'no_action').map((a) => a.channel ?? a.id))]
}

// Keep the dimension independent of which channels happened to be observed.
export function touchVector(p: Policy, t?: TouchContext) {
  if (!p.multiTouch) return []
  const bounded = (n = 0) => Math.min(n, 4) / 4
  return [
    bounded(t?.count),
    bounded(t?.recent24),
    bounded(Object.keys(t?.channels ?? {}).length),
    ...channels(p).flatMap((id) => {
      const c = t?.channels[id]
      return [
        bounded(c?.count),
        Number(t?.last === id),
        Number(!!c?.responses),
        c ? Math.exp(-(t!.asOf - c.lastAt) / day) : 0,
      ]
    }),
  ]
}

// Bound the number of cells even when other canvases have arbitrary channel IDs.
export function touchCell(p: Policy, action: string, t?: TouchContext) {
  if (!p.multiTouch || !t?.count) return
  const channel = p.actions.find((a) => a.id === action)?.channel ?? action
  const same = t.channels[channel]
  const last = !t.last ? '-' : channels(p).includes(t.last) ? t.last : '*'
  return [
    action,
    last,
    Math.min(2, t.count),
    Math.min(2, same?.count ?? 0),
    Number(!!t.recent24),
    Number(!!same?.responses),
    Number(Object.keys(t.channels).length > 1),
  ].join('|')
}

export type Candidate = {
  d: Pick<Decision, 'id' | 'write' | 'attributionFrom' | 'delivery' | 'at' | 'end' | 'executions'>
  action: string
  p: Policy
}
export type Ownership = { owner?: string; method: 'unique' | 'direct' | 'last' | 'unresolved' }

// Candidates have already passed the same player, event, population and window checks.
export function resolveTouch(matches: Candidate[], reference?: string): Ownership {
  const unresolved = { method: 'unresolved' } as const
  if (!matches.length) return unresolved
  const first = matches[0].p
  if (matches.length === 1 && !first.multiTouch && reference && first.revenue?.uplift?.v250?.adaptive) {
    const { d, action } = matches[0]
    return isEffective(d) && d.id === reference && action !== 'no_action'
      ? { method: 'direct', owner: reference }
      : unresolved
  }
  if (
    matches.some(
      ({ p }) => !p.multiTouch || p.identity !== first.identity || p.identityType !== first.identityType,
    )
  )
    return matches.length === 1 && !first.multiTouch
      ? { method: 'unique', owner: matches[0].d.id }
      : unresolved
  if (matches.some(({ d }) => !isEffective(d))) return unresolved
  const actual = matches.filter(({ action }) => action !== 'no_action')
  if (
    actual.some(
      ({ d }) =>
        !d.attributionFrom || d.attributionFrom === 'decision' || attributionStart(d) === undefined,
    )
  )
    return unresolved
  if (reference)
    return actual.some(({ d }) => d.id === reference)
      ? { method: 'direct', owner: reference }
      : unresolved
  if (matches.length === 1) return { method: 'unique', owner: matches[0].d.id }
  const latest = Math.max(...actual.map(({ d }) => attributionStart(d)!))
  const winners = actual.filter(({ d }) => attributionStart(d) === latest)
  return winners.length === 1 ? { method: 'last', owner: winners[0].d.id } : unresolved
}
