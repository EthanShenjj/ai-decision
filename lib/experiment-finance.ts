import { reviewReleases } from './rollout'
import { refreshValueModel } from './value-learning'
import { z } from 'zod'
import {
  check,
  day,
  DomainError,
  hour,
  key,
  player,
  timestamp,
  type Binding,
  type Decision,
} from './domain'
import { digest, type Store } from './store'

// These are complete statements for individual assignments, including those
// without a login, order or send. A correction replaces a statement; an order
// is never re-attributed and a refund never changes the conversion label.
const cents = z.number().int().min(0).max(1_000_000_000)
const refund = z.strictObject({
  refund_id: player,
  occurred_at: timestamp,
  amount_cents: cents.positive(),
})
const order = z.strictObject({
  order_id: player,
  paid_at: timestamp,
  amount_cents: cents,
  refunds: z.array(refund).max(5000),
})
const statement = z.strictObject({
  decision_id: player,
  player_key: player,
  revision: z.number().int().positive(),
  // Fulfilment and subsidies not already deducted from the payment. Send and
  // AI costs have their own independent sources and are never submitted here.
  cost_cents: cents,
  orders: z.array(order).max(5000),
})
const total = z.number().int().nonnegative()
const batch = z.strictObject({
  source_id: key,
  run_id: key,
  currency: z.string().regex(/^[A-Z]{3}$/),
  batch_id: player,
  operator: player,
  reason: z.string().trim().min(1).max(200),
  complete_through: timestamp,
  rows: z.array(statement).min(1).max(5000),
  // Independently exported source totals, not totals of one transport page
  // when the upstream query has been truncated.
  control: z.strictObject({
    users: total,
    orders: total,
    refunds: total,
    gross_cents: total,
    refund_cents: total,
    cost_cents: total,
  }),
})
export type FinanceStatementInput = z.input<typeof statement>
type Batch = z.infer<typeof batch>
type ControlRow = {
  cost_cents: number
  orders: readonly { amount_cents: number; refunds: readonly { amount_cents: number }[] }[]
}

export function financeControl(rows: readonly ControlRow[]) {
  const totals = {
    users: rows.length,
    orders: 0,
    refunds: 0,
    gross_cents: 0,
    refund_cents: 0,
    cost_cents: 0,
  }
  for (const row of rows) {
    totals.cost_cents += row.cost_cents
    for (const o of row.orders) {
      totals.orders++
      totals.gross_cents += o.amount_cents
      for (const r of o.refunds) {
        totals.refunds++
        totals.refund_cents += r.amount_cents
      }
    }
  }
  return totals
}

export type UserFinance = {
  grossCents: number
  refundCents: number
  revenueCents: number
  costCents: number
}
type Balance = UserFinance & {
  id: string
  orders: number
  refunds: number
  through: number
  revision: number
  version: number
}
export type FinanceReport = {
  status: 'pending' | 'blocked' | 'ready'
  version: number
  reasons: string[]
  through: number | null
  requiredThrough: number | null
  users: Map<string, UserFinance>
  summary: { assigned: number; settled: number; orders: number; refunds: number }
}

const scope = (b: Binding) => 'experiment-finance:' + b.id
const owners = (b: Binding) => 'experiment-finance-owners:' + b.config.source

function unique<T>(items: T[], id: (x: T) => string) {
  const seen = new Map<string, T>()
  for (const item of items) {
    const prior = seen.get(id(item))
    check(!prior || digest(prior) === digest(item), 'FINANCE_DUPLICATE_CONFLICT')
    seen.set(id(item), item)
  }
  return [...seen.values()].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0))
}

// Stage the whole transport batch first. Even a rejected correction must
// invalidate the previous clean result, without partially applying new sums.
function stage(s: Store, b: Binding, body: Batch, decisions: Map<string, Decision>, version: number) {
  check(body.currency === 'CNY', 'FINANCE_CURRENCY_MISMATCH')
  const ns = scope(b)
  const claims = new Map<string, string>()
  const balances: Balance[] = []
  const revisions = new Map<string, string>()
  const through = body.complete_through
  for (const row of body.rows) {
    const d = decisions.get(row.decision_id)!
    const end = d.at + b.config.hours * hour
    const cutoff = end + b.config.experiment!.confirmation!.refundHours * hour
    check(through >= end, 'FINANCE_WINDOW_INCOMPLETE')
    for (const o of row.orders) o.refunds = unique(o.refunds, (r) => r.refund_id)
    row.orders = unique(row.orders, (o) => o.order_id)

    const hash = digest([row, through])
    const revisionKey = JSON.stringify([d.id, row.revision])
    const seen = s.get('meta', revisionKey, ns + ':revisions')
    if (seen) {
      check(seen === hash, 'FINANCE_REVISION_CONFLICT')
      continue
    }
    const prior = s.get('meta', d.id, ns)
    const previous: Balance | undefined = prior ? JSON.parse(prior) : undefined
    check(row.revision === (previous?.revision ?? 0) + 1, 'FINANCE_REVISION_GAP')
    check(through >= (previous?.through ?? 0), 'FINANCE_COVERAGE_REGRESSED')
    // Keep ownership even if a later revision voids an order. Never assign
    // one source voucher to another user/round or move a refund to a new order.
    const claim = (kind: 'order' | 'refund', id: string, orderId?: string) => {
      const ref = digest([kind, id])
      const owner = digest([b.id, d.id, orderId])
      const existing = claims.get(ref) ?? s.get('meta', ref, owners(b))
      check(!existing || existing === owner, 'FINANCE_OWNER_CONFLICT')
      claims.set(ref, owner)
    }
    for (const o of row.orders) {
      claim('order', o.order_id)
      check(o.paid_at >= d.at && o.paid_at < end, 'FINANCE_ORDER_WINDOW')
      let refunded = 0
      for (const r of o.refunds) {
        claim('refund', r.refund_id, o.order_id)
        check(
          r.occurred_at >= o.paid_at && r.occurred_at < Math.min(cutoff, through),
          'FINANCE_REFUND_WINDOW',
        )
        refunded += r.amount_cents
      }
      check(refunded <= o.amount_cents, 'FINANCE_REFUND_EXCEEDS_ORDER')
    }
    const sum = financeControl([row])
    revisions.set(revisionKey, hash)
    balances.push({
      id: d.id,
      revision: row.revision,
      through,
      version,
      orders: sum.orders,
      refunds: sum.refunds,
      grossCents: sum.gross_cents,
      refundCents: sum.refund_cents,
      revenueCents: sum.gross_cents - sum.refund_cents,
      costCents: sum.cost_cents,
    })
  }
  check(digest(financeControl(body.rows)) === digest(body.control), 'FINANCE_CONTROL_MISMATCH')
  return { claims, balances, revisions }
}

type ImportResult = {
  status: 'accepted' | 'duplicate' | 'blocked'
  version: number
  updated: number
  duplicate: number
  code?: string
}

// The API and local replay both call this inside one Store.tx. A domain
// conflict returns a blocked result (HTTP 409) so its quarantine is committed.
export function importFinance(s: Store, b: Binding, input: unknown): ImportResult {
  check(b.config.experiment?.confirmation, 'FINANCE_NOT_ENABLED')
  const body = batch.parse(input)
  check(body.source_id === b.config.source && body.run_id === b.config.run, 'FINANCE_SCOPE_MISMATCH')
  const now = s.now()
  check(body.complete_through <= now, 'FINANCE_FUTURE_COVERAGE')
  const ns = scope(b)
  const current = s.get('clock', 'version', ns) ?? 0
  const version = current + 1
  const ref = digest([body.batch_id, body])
  const prior = s.get('meta', ref, ns + ':receipts')
  if (prior) {
    const result: ImportResult = JSON.parse(prior)
    if (result.status === 'blocked') return result
    return { status: 'duplicate', version: result.version, updated: 0, duplicate: body.rows.length }
  }
  const decisions = new Map<string, Decision>()
  for (const row of body.rows) {
    const d = s.get('decision', row.player_key, b.id)
    check(
      d?.eval.arm && d.binding === b.id && d.id === row.decision_id && d.player === row.player_key,
      'FINANCE_ASSIGNMENT_MISMATCH',
    )
    check(!decisions.has(d.id), 'FINANCE_DUPLICATE_ASSIGNMENT')
    decisions.set(d.id, d)
  }
  const original = s.get('meta', body.batch_id, ns + ':batches')
  const affected = new Set<string>(original ? JSON.parse(original) : [])
  for (const id of decisions.keys()) affected.add(id)
  let result: ImportResult
  try {
    check(!original, 'FINANCE_BATCH_CONFLICT')
    const { claims, balances, revisions } = stage(s, b, body, decisions, version)
    for (const [key, owner] of claims) s.put('meta', key, owner, owners(b))
    for (const [key, hash] of revisions) s.put('meta', key, hash, ns + ':revisions')
    for (const balance of balances) s.put('meta', balance.id, JSON.stringify(balance), ns)
    result = {
      status: balances.length ? 'accepted' : 'duplicate',
      version: balances.length ? version : current,
      updated: balances.length,
      duplicate: body.rows.length - balances.length,
    }
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    for (const id of affected)
      s.put('meta', id, JSON.stringify({ id, version, code: e.code }), ns + ':issues')
    result = { status: 'blocked', version, code: e.code, updated: 0, duplicate: 0 }
  }
  if (!original) s.put('meta', body.batch_id, JSON.stringify([...affected]), ns + ':batches')
  s.put('meta', ref, JSON.stringify(result), ns + ':receipts')
  if (result.status !== 'duplicate') {
    s.put('clock', 'version', version, ns)
    s.put('meta', String(version), JSON.stringify({ body, received: now, result }), ns + ':history')
    if (b.config.experiment.adaptiveLearning?.objective === 'incremental_net_value')
      refreshValueModel(s, b, s.all('decision', b.id))
    if (b.config.experiment.optimization) reviewReleases(s)
    s.log('财务对账 · 版本 ' + version + ' · ' + (result.code ?? '更新 ' + result.updated + ' 人'), b.id)
  }
  return result
}

// The optional statement sink is for reserving risk only. It never contributes to settled outcomes.
export function readFinance(
  s: Store,
  b: Binding,
  decisions: readonly Decision[],
  interim?: Map<string, UserFinance>,
): FinanceReport {
  const plan = b.config.experiment?.confirmation
  check(plan, 'FINANCE_NOT_ENABLED')
  const ns = scope(b)
  const balances = new Map<string, Balance>()
  for (const raw of s.all('meta', ns)) {
    const balance: Balance = JSON.parse(raw)
    balances.set(balance.id, balance)
  }
  const blocked = new Set<string>()
  const reasons = new Set<string>()
  for (const raw of s.all('meta', ns + ':issues')) {
    const issue = JSON.parse(raw)
    if ((balances.get(issue.id)?.version ?? 0) >= issue.version) continue
    blocked.add(issue.id)
    if (issue.code === 'FINANCE_CURRENCY_MISMATCH') reasons.add('币种异常，当前实验仅支持人民币账单')
    if (issue.code === 'FINANCE_CONTROL_MISMATCH') reasons.add('财务明细与来源总账笔数或金额不符')
    if (issue.code === 'FINANCE_OWNER_CONFLICT') reasons.add('订单或退款单归属与原始记录冲突')
    if (issue.code === 'FINANCE_REFUND_EXCEEDS_ORDER') reasons.add('累计退款超过原订单实付金额')
  }
  const now = s.now()
  const ta = s.env === 'test' && b.config.source === 'coffeebar_1772'
  const users = new Map<string, UserFinance>()
  const summary = { assigned: 0, settled: 0, orders: 0, refunds: 0 }
  let through = Infinity,
    requiredThrough = 0,
    mismatch = false
  if (blocked.size) reasons.add(`财务对账异常影响 ${blocked.size} 人，需核对后按新批次提交完整修订`)
  for (const d of decisions) {
    if (!d.eval.arm) continue
    check(d.binding === b.id, 'FINANCE_SCOPE_MISMATCH')
    summary.assigned++
    const end = d.at + b.config.hours * hour
    const due = end + Math.max(plan.refundHours * hour, ta ? 7 * day : 0)
    requiredThrough = Math.max(requiredThrough, due)
    const balance = balances.get(d.id)
    through = Math.min(through, balance?.through ?? 0)
    if (blocked.has(d.id)) continue
    if (!balance) {
      reasons.add('等待三组完整财务账单，无订单也须确认')
      continue
    }
    if (interim && balance.through >= end && balance.through <= now && balance.through < due)
      interim.set(d.id, {
        grossCents: balance.grossCents,
        refundCents: balance.refundCents,
        revenueCents: balance.revenueCents,
        costCents: balance.costCents,
      })
    if (balance.through < due || balance.through > now) {
      reasons.add('等待财务水位覆盖退款及迟到回查期')
      continue
    }
    if (ta) {
      // A TA payment observation alone is not a refund or cost statement.
      const observed = d.experimentRevenue
      if (
        !observed ||
        observed.orders == null ||
        !Number.isSafeInteger(observed.checked) ||
        observed.checked < end + 7 * day ||
        observed.checked > now
      ) {
        reasons.add('等待 TA 完成 7 天支付回查及订单笔数核对')
        continue
      }
      if (observed.cents !== balance.grossCents || observed.orders !== balance.orders) {
        reasons.add('TA 实付金额或订单笔数与财务账单不一致')
        mismatch = true
        continue
      }
    }
    const { grossCents, refundCents, revenueCents, costCents } = balance
    users.set(d.id, { grossCents, refundCents, revenueCents, costCents })
    summary.orders += balance.orders
    summary.refunds += balance.refunds
    summary.settled++
  }
  if (!summary.assigned) reasons.add('等待实验用户入组')
  return {
    version: s.get('clock', 'version', ns) ?? 0,
    status: blocked.size || mismatch ? 'blocked' : reasons.size ? 'pending' : 'ready',
    reasons: [...reasons],
    through: through && Number.isFinite(through) ? through : null,
    requiredThrough: requiredThrough || null,
    users,
    summary,
  }
}
