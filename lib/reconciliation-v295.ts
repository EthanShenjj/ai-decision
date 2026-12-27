import { z } from 'zod'
import { check } from './domain'
import { costEntry, ledgerScope, revisionsScope, type CostEntry } from './ledger-v295'
import { rebuildModels } from './learning'
import { digest, type Store } from './store'

// Local finance import. Never change a Hermes order, pay label, action,
// issued route or attribution. Rebuild each affected lineage once per batch.
export function importReconciliations(s: Store, input: unknown) {
  const rows = z.array(costEntry).min(1).max(100_000).parse(input)
  return s.tx(() => {
    const sources = new Set<string>()
    const now = s.now()
    let updated = 0,
      duplicate = 0,
      stale = 0
    for (const entry of rows) {
      const { sourceId, eventId, revision } = entry
      const e = s.get('event', eventId, sourceId)
      check(e && e.received <= now && e.amount_cents != null, 'RECONCILIATION_PAYMENT_INVALID', eventId)
      check(entry.refundCents <= e.amount_cents, 'RECONCILIATION_REFUND_INVALID', eventId)
      const currentScope = ledgerScope(sourceId)
      const previous = s.get('meta', eventId, currentScope)
      const old: CostEntry | undefined = previous && JSON.parse(previous).entry
      if (old && revision < old.revision) {
        stale++
        continue
      }
      if (old && revision === old.revision) {
        check(digest(old) === digest(entry), 'RECONCILIATION_CONFLICT', eventId, 409)
        duplicate++
        continue
      }
      const raw = JSON.stringify({ entry, received: now })
      s.put('meta', eventId, raw, currentScope)
      s.put('meta', JSON.stringify([eventId, revision]), raw, revisionsScope(sourceId))
      sources.add(sourceId)
      updated++
    }
    if (updated) {
      const policies = new Set(
        s
          .all('binding')
          .filter((b) => sources.has(b.config.source) && b.config.revenue?.uplift?.v250?.balanced)
          .map((b) => b.config.id),
      )
      const rounds = s
        .all('binding')
        .filter((b) => policies.has(b.config.id))
        .map((b) => ({ b, rows: s.all('decision', b.id) }))
      rebuildModels(s, rounds)
      s.log(
        '订单成本对账 · 更新 ' + updated + ' 条，重复 ' + duplicate + ' 条，过期 ' + stale + ' 条',
        'reconciliations',
      )
    }
    return { updated, duplicate, stale }
  })
}
