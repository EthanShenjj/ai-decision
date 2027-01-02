import { check, dateKey, hour, type Binding, type Policy, type Evaluation } from './domain'
import { ruleExclusions, sharedLimit, sharedUnit, type Usage } from './constraints'
import type { Store } from './store'
import { transform } from './engine'

// A precomputation uses one in-memory spend snapshot. Only activation reserves real capacity.
export function usageReader(s: Store, p: Policy, at = s.now()) {
  const spent: Record<string, number> = {}
  const daily = sharedLimit(p)
  let reserved = 0
  if (daily != null) {
    // Carry today's charges across version changes at the original frozen
    // prices, including a route that was later removed. Earlier policies may
    // have recorded only a channel budget, or zero when none was configured.
    const versions = new Map<string, Policy>()
    for (const r of s.db
      .prepare(
        `SELECT binding,action,sum(cents) AS cents,count(*) AS n FROM contact_usage
          WHERE policy=? AND day=? GROUP BY binding,action`,
      )
      .all(p.id, dateKey(at))) {
      const id = String(r.binding)
      const action = String(r.action)
      const source =
        versions.get(id) ??
        s.get('binding', id)?.config ??
        (/_D[a-f0-9]{24}$/.test(id) ? s.get('binding', id.slice(0, -26))?.config : undefined)
      if (source) versions.set(id, source)
      const cents = Number(r.cents)
      spent[action] = (spent[action] ?? 0) + cents
      reserved += source ? Math.max(cents, Number(r.n) * sharedUnit(source, action)) : cents
    }
  } else if (p.rules?.budgets.length) {
    for (const r of s.db
      .prepare(
        'SELECT action,sum(cents) AS cents FROM contact_usage WHERE policy=? AND day=? GROUP BY action',
      )
      .all(p.id, dateKey(at)))
      spent[String(r.action)] = Number(r.cents)
  }
  const cap = p.rules?.frequency
  const initial = daily ? Math.min(1, reserved / daily) : 0
  const count =
    cap &&
    s.db.prepare('SELECT count(*) AS n FROM contact_usage WHERE kind=? AND player=? AND at>? AND at<=?')
  return {
    read(player: string, batchProgress?: number): Usage {
      const contacts =
        cap && count ? Number(count.get(p.identityType, player, at - cap.hours * hour, at)?.n) : 0
      return {
        contacts,
        spent: { ...spent },
        ...(daily != null && {
          shared: {
            dailyCents: daily,
            spentCents: reserved,
            ...(batchProgress != null && { batchProgress: initial + (1 - initial) * batchProgress }),
          },
        }),
      }
    },
    add(action: string) {
      const unit = daily == null ? 0 : sharedUnit(p, action)
      reserved += unit
      const price = p.rules?.budgets.find((b) => b.action === action)?.unitCents ?? unit
      if (price) spent[action] = (spent[action] ?? 0) + price
    },
  }
}

// Invoke in the same BEGIN IMMEDIATE as the outgoing write. Replays share a reservation.
export function reserveContact(s: Store, b: Binding, player: string, e: Evaluation, preview = false) {
  if (e.action === 'no_action') return
  const p = b.config,
    at = s.now()
  const held = s.db
    .prepare('SELECT day,action FROM contact_usage WHERE binding=? AND player=?')
    .get(b.id, player)
  if (held) {
    check(held.action === e.action, 'RESERVATION_MISMATCH')
    check(
      held.day === dateKey(at) ||
        (!p.rules?.budgets.some((b) => b.action === e.action) &&
          (sharedLimit(p) == null || sharedUnit(p, e.action) === 0)),
      'RESERVATION_EXPIRED',
    )
    return
  }
  const usage = usageReader(s, p, at).read(player)
  check(!ruleExclusions(p, e.features, usage)[e.action], 'CONSTRAINT_CHANGED')
  if (preview) return
  const cents =
    p.rules?.budgets.find((v) => v.action === e.action)?.unitCents ??
    (sharedLimit(p) == null ? 0 : sharedUnit(p, e.action))
  s.db
    .prepare(
      'INSERT INTO contact_usage(binding,player,kind,policy,action,at,day,cents) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(b.id, player, p.identityType, p.id, e.action, at, dateKey(at), cents)
}

export function reconcileContact(s: Store, binding: string, player: string, outcome: string) {
  if (outcome === 'unknown')
    s.db
      .prepare('UPDATE contact_usage SET uncertain=1 WHERE binding=? AND player=?')
      .run(binding, player)
  if (outcome === 'rejected')
    s.db
      .prepare('DELETE FROM contact_usage WHERE binding=? AND player=? AND uncertain=0')
      .run(binding, player)
}

// Batch inputs may only contain the ID. Prefer fresh audience values when supplied.
export function refreshEligibility(
  p: Policy,
  e: Evaluation,
  signals: Record<string, unknown>,
  usage: Usage,
): Evaluation {
  if (
    (!p.rules && sharedLimit(p) == null) ||
    (e.action === 'no_action' && !e.uplift && !e.conversionUplift)
  )
    return e
  const facts = audienceFacts(p, e, signals)
  const excluded = ruleExclusions(p, facts, usage)
  const assigned = e.uplift?.candidates ?? e.conversionUplift?.candidates ?? [e.action]
  if (!assigned.some((id) => excluded[id])) return { ...e, usage }
  return {
    ...(e.arm && { arm: e.arm }),
    ...(e.coldStart && { coldStart: e.coldStart }),
    action: 'no_action',
    probe: e.probe,
    model: e.model,
    x: e.x,
    features: e.features,
    ...(e.touch ? { touch: e.touch } : {}),
    usage,
    blocked: true,
    scores: [],
    excluded: { ...e.excluded, ...excluded },
  }
}

// A provided value, even null, overrides the CSV snapshot. For realtime retries require fresh inputs.
export function audienceFacts(p: Policy, e: Evaluation, input: Record<string, unknown>) {
  if (!p.rules?.audience.length) return e.features
  const merged = { ...e.features }
  for (const { field } of p.rules.audience) {
    if (p.mode === 'realtime' || Object.hasOwn(input, field)) merged[field] = input[field]
  }
  return transform(p, merged).features
}
