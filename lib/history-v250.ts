import { z } from 'zod'
import {
  check,
  dateKey,
  day,
  player,
  type Binding,
  type Decision,
  type Model,
  type Policy,
} from './domain'
import { compatibleHistory, trainable } from './history'
import { futureReader, winner } from './history-v280'
import { corrections, type Ledger } from './ledger-v295'
import { rankSources, type Candidate } from './transfer-v295'
import { digest, type Store } from './store'
import { matchesTask } from './warm-start'

const horizon = 90 * day
const donorScope = 'v250-donor'
const autoScope = 'v280-donors'
const balancedScope = 'v295-donors'
const labelScope = (bindingId: string) => 'v250-future/' + bindingId
const label = z.strictObject({
  bindingId: player,
  decisionId: player,
  from: z.number().int().nonnegative(),
  through: z.number().int().positive(),
  futureNetCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).nullable(),
})
type Label = z.infer<typeof label>
type Frozen = { bindings: string[]; members: { id: string; mature: boolean; thirty?: boolean }[] }
type Automatic = {
  sources: (Frozen & { policy: string; best: string; cellWinners?: Record<string, string> })[]
  rejected: string[]
}

// Reject overlapping cohorts even across rounds and canvases. The decision
// table uses the player key as its indexed primary key within a binding.
function overlapReader(s: Store) {
  const query = s.db.prepare(`
    SELECT 1 FROM decision d
    JOIN binding b ON b.scope='' AND b.id=d.scope
    JOIN binding original ON original.scope='' AND original.id=?
    WHERE d.id=? AND d.scope<>original.id
      AND json_extract(d.data,'$.write')<>'rejected'
      AND json_extract(d.data,'$.at')>? AND json_extract(d.data,'$.at')<?
      AND json_extract(b.data,'$.config.source')=json_extract(original.data,'$.config.source')
      AND json_extract(b.data,'$.config.identityType')=json_extract(original.data,'$.config.identityType')
      AND json_extract(b.data,'$.config.event')=json_extract(original.data,'$.config.event')
    LIMIT 1`)
  return (d: Decision) => !!query.get(d.binding, d.player, d.at - horizon, d.at + horizon)
}

// Offline, complete post-window net amounts. Zero is observed, null explicitly
// withdraws a label. Never synthesize zero from a missing row or coverage gap.
// Called inside the same transaction as the model refresh.
export function storeFutureNets(s: Store, input: unknown) {
  const entries = z.array(label).min(1).max(100_000).parse(input)
  const bindings = new Map(s.all('binding').map((b) => [b.id, b]))
  const visited = new Set<string>()
  const changed = new Map<Binding, number>()
  const decisions = new Map<string, Map<string, Decision>>()
  const overlaps = overlapReader(s)
  const now = s.now()
  for (const entry of entries) {
    const { bindingId, decisionId, from, through, futureNetCents } = entry
    const b = bindings.get(bindingId)
    check(b?.config.revenue?.uplift, 'FUTURE_BINDING_INVALID', bindingId)
    check(!visited.has(decisionId), 'FUTURE_DUPLICATE', decisionId)
    visited.add(decisionId)
    if (!decisions.has(bindingId))
      decisions.set(bindingId, new Map(s.all('decision', bindingId).map((d) => [d.id, d])))
    const d = decisions.get(bindingId)!.get(decisionId)
    check(d && d.binding === bindingId, 'FUTURE_DECISION_INVALID', decisionId)
    check(
      from === d.end && through === d.at + horizon && from < through,
      'FUTURE_WINDOW_INVALID',
      decisionId,
    )
    check(through <= now, 'FUTURE_NOT_MATURE', decisionId)
    if (futureNetCents != null) {
      check(d.eval.uplift && trainable(d), 'FUTURE_NOT_TRAINABLE', decisionId)
      check(!overlaps(d), 'FUTURE_OVERLAP', decisionId)
    }
    const scope = labelScope(bindingId)
    const previous = s.get('meta', decisionId, scope)
    // An explicit withdrawal must also suppress automatic reconstruction.
    if (previous && (JSON.parse(previous) as Label).futureNetCents === futureNetCents) continue
    s.put('meta', decisionId, JSON.stringify(entry), scope)
    changed.set(b, (changed.get(b) ?? 0) + 1)
  }
  return changed
}

function labels(
  s: Store,
  bindings: string[],
  now: number,
  rounds?: Map<string, Decision[]>,
  automatic?: Set<string>,
  ledger?: Ledger,
  length = 90,
) {
  const values = new Map<string, number>()
  let overlaps: ReturnType<typeof overlapReader> | undefined
  for (const id of bindings) {
    const available = new Map<string, number | null>()
    for (const raw of s.all('meta', labelScope(id))) {
      const entry: Label = JSON.parse(raw)
      if (entry.through <= now) available.set(entry.decisionId, entry.futureNetCents)
    }
    if (!available.size && !automatic) continue
    // Batches can arrive in parts or omit all nonpayers. Do not let selective
    // coverage bias the effect estimate. Withhold the whole assignment day
    // until all trainable, non-overlapping users (including controls) arrive.
    const days = new Map<string, Decision[]>()
    for (const d of rounds?.get(id) ?? s.all('decision', id)) {
      if (!d.eval.uplift || !trainable(d)) continue
      const date = dateKey(d.at)
      if (!days.has(date)) days.set(date, [])
      days.get(date)!.push(d)
    }
    let read: ReturnType<typeof futureReader> | undefined
    for (const group of days.values()) {
      // Never mix externally reconciled and observed-only costs within
      // one cohort. Even a partial manual import takes precedence.
      const manual = group.some((d) => available.has(d.id))
      if (manual && length !== 90) continue
      if (!manual && (!automatic || group.every((d) => d.at + length * day > now))) continue
      const eligible = group.filter((d) => !(overlaps ??= overlapReader(s))(d))
      const batch = new Map<string, number>()
      for (const d of eligible) {
        const net = manual
          ? available.get(d.id)
          : (read ??= futureReader(s, s.get('binding', id)!, now, length, ledger))(d)
        if (net == null) break
        batch.set(d.id, net)
      }
      if (batch.size !== eligible.length) continue
      for (const [key, net] of batch) {
        values.set(key, net)
        if (!manual) automatic!.add(key)
      }
    }
  }
  return values
}

function compatibleBindings(p: Policy, versions: Binding[]) {
  const last = versions.at(-1)
  if (!last || !matchesTask(p, last.config)) return []
  // A route ID and its displayed name can survive a change of channel.
  const channels = new Map(p.actions.map((a) => [a.id, a.channel ?? a.id]))
  const sameChannels = (b: Binding) =>
    b.config.actions.every((a) => channels.get(a.id) === (a.channel ?? a.id))
  if (!sameChannels(last)) return []
  return compatibleHistory(last.config, versions)
    .filter((b) => b.version >= (last.learningEpoch ?? 1) && sameChannels(b))
    .map((b) => b.id)
}

function donorBindings(s: Store, p: Policy, donorId: string) {
  return compatibleBindings(
    p,
    s.all('binding').filter((b) => b.config.id === donorId),
  )
}

function recentMembers(s: Store, b: Binding, bindings: string[]) {
  const unique = new Map<string, Decision>()
  for (const id of bindings) {
    for (const d of s.all('decision', id)) {
      if (
        !d.eval.uplift ||
        !trainable(d) ||
        d.at < b.start - 180 * day ||
        d.end > b.start ||
        d.rewards.at(-1)!.at > b.start
      )
        continue
      if ((unique.get(d.player)?.at ?? -Infinity) < d.at) unique.set(d.player, d)
    }
  }
  return [...unique.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, 10_000)
}

function freezeAutomatic(s: Store, b: Binding) {
  const versions = new Map<string, Binding[]>()
  for (const r of s.all('binding')) {
    if (r.config.id === b.config.id) continue
    if (!versions.has(r.config.id)) versions.set(r.config.id, [])
    versions.get(r.config.id)!.push(r)
  }
  const candidates = []
  const targeted: Candidate[] = []
  const snapshot: Automatic = { sources: [], rejected: [] }
  const minimum = Math.max(8, b.config.revenue!.uplift!.minSamples)
  for (const [policy, history] of versions) {
    const bindings = compatibleBindings(b.config, history)
    if (!bindings.length) continue
    const rows = recentMembers(s, b, bindings)
    if (b.config.revenue!.uplift!.v250?.balanced) {
      if (rows.length) targeted.push({ policy, bindings, rows })
      continue
    }
    const best = winner(b.config, rows, minimum)
    if (best) candidates.push({ policy, bindings, best, rows })
    else if (rows.length) snapshot.rejected.push(policy)
  }
  if (b.config.revenue!.uplift!.v250?.balanced) {
    const ledger = corrections(s, b.config, b.start)
    const votes = rankSources(b.config, targeted, [], ledger, b.start)
    const chosen = [...new Set(votes.map((v) => v.policy))].slice(0, 3)
    const players = new Set<string>()
    const cap = Math.floor(10_000 / Math.max(1, chosen.length))
    const long = b.config.revenue!.uplift!.v250.longTerm
    for (const policy of chosen) {
      const cells = votes.filter((v) => v.policy === policy)
      const { bindings } = cells[0]
      const mature = long ? labels(s, bindings, b.start, undefined, new Set(), ledger) : new Map()
      const thirty = long ? labels(s, bindings, b.start, undefined, new Set(), ledger, 30) : new Map()
      const members = []
      for (const cell of cells) {
        for (const row of cell.rows) {
          if (members.length >= cap) break
          if (players.has(row.player)) continue
          players.add(row.player)
          members.push({ id: row.id, mature: mature.has(row.id), thirty: thirty.has(row.id) })
        }
      }
      if (members.length)
        snapshot.sources.push({
          policy,
          bindings,
          best: cells[0].best,
          members,
          cellWinners: Object.fromEntries(cells.map((c) => [c.key, c.best])),
        })
    }
    snapshot.rejected = targeted
      .map((c) => c.policy)
      .filter((id) => !snapshot.sources.some((a) => a.policy === id))
    s.put('meta', b.id, JSON.stringify(snapshot), balancedScope)
    s.log('分群冷启动 · 筛选 ' + chosen.length + ' 个来源 · 暂停 ' + snapshot.rejected.length, b.id)
    return
  }
  candidates.sort(
    (a, b) =>
      b.rows[0].at - a.rows[0].at || b.rows.length - a.rows.length || a.policy.localeCompare(b.policy),
  )
  // An ambiguous vote cannot seed a new canvas. Balance the maximum
  // contribution of each agreeing source before pooling observations.
  const votes = new Map<string, number>()
  for (const c of candidates) votes.set(c.best, (votes.get(c.best) ?? 0) + 1)
  const agreed = candidates.filter((c) => votes.get(c.best)! > candidates.length / 2).slice(0, 3)
  for (const c of candidates) {
    if (!agreed.includes(c)) {
      snapshot.rejected.push(c.policy)
      continue
    }
    const mature = b.config.revenue!.uplift!.v250!.longTerm
      ? labels(s, c.bindings, b.start, undefined, new Set())
      : new Map()
    const members = c.rows
      .slice(0, Math.floor(10_000 / agreed.length))
      .map((d) => ({ id: d.id, mature: mature.has(d.id) }))
    snapshot.sources.push({ policy: c.policy, bindings: c.bindings, best: c.best, members })
  }
  s.put('meta', b.id, JSON.stringify(snapshot), autoScope)
  s.log('跨画布自动筛选 · 入选 ' + snapshot.sources.length + ' · 暂停 ' + snapshot.rejected.length, b.id)
}

// Freeze only the identities of eligible *decisions* on the first publication.
// Changes to a source reward may revoke or correct it, but later assignments
// cannot enter a target's history and a borrowed prior cannot travel again.
export function freezeDonor(s: Store, b: Binding, older: Binding[]) {
  const config = b.config.revenue?.uplift?.v250
  const donorId = config?.donorId
  if ((!donorId && !config?.intelligent) || b.learningChange) return
  const prior = compatibleHistory(b.config, older).filter((r) => r.version >= (b.learningEpoch ?? 1))
  if (prior[0]?.learningChange?.action === 'reset') return
  if (!donorId) {
    const scope = config?.balanced ? balancedScope : autoScope
    if (!prior.some((r) => s.get('meta', r.id, scope))) freezeAutomatic(s, b)
    return
  }
  if (prior.some((r) => r.config.revenue?.uplift?.v250?.donorId === donorId)) return
  const bindings = donorBindings(s, b.config, donorId)
  const mature = labels(s, bindings, b.start, undefined, config?.intelligent ? new Set() : undefined)
  const thirty =
    config?.balanced && config.longTerm
      ? labels(s, bindings, b.start, undefined, new Set(), corrections(s, b.config, b.start), 30)
      : undefined
  const members = recentMembers(s, b, bindings).map((d) => ({
    id: d.id,
    mature: mature.has(d.id),
    thirty: thirty?.has(d.id),
  }))
  const snapshot: Frozen = { bindings, members }
  s.put('meta', b.id, JSON.stringify(snapshot), donorScope)
  s.log('跨画布冷启动 · ' + donorId + ' · 可用随机历史 ' + members.length + ' 条', b.id)
}

export function trainingHistory250(
  s: Store,
  included: Binding[],
  local: Decision[],
  rounds: Map<string, Decision[]>,
  now: number,
) {
  const b = included.at(-1)!
  const config = b.config.revenue?.uplift?.v250
  if (!config) return
  const { donorId, longTerm, intelligent, balanced } = config
  const scope = balanced ? balancedScope : autoScope
  const ledger = balanced ? corrections(s, b.config, now) : undefined
  const sourceWeights = new Map<string, number>()
  const thirty =
    balanced && longTerm
      ? labels(
          s,
          included.map((r) => r.id),
          now,
          rounds,
          new Set(),
          ledger,
          30,
        )
      : new Map<string, number>()
  const automatic = intelligent ? new Set<string>() : undefined
  const future = longTerm
    ? labels(
        s,
        included.map((r) => r.id),
        now,
        rounds,
        automatic,
        ledger,
      )
    : new Map<string, number>()
  const localLabels = local.filter((d) => future.has(d.id)).map((d) => [d.id, future.get(d.id)])
  const donors: Decision[] = []
  const autoSources: string[] = []
  const rejectedSources: string[] = []
  const root = donorId
    ? included.find((r) => r.config.revenue?.uplift?.v250?.donorId === donorId)
    : intelligent && included.find((r) => s.get('meta', r.id, scope))
  if (root && local.length < 10_000 && now < root.start + horizon) {
    const frozen = s.get('meta', root.id, donorId ? donorScope : scope)
    if (frozen) {
      const { sources, rejected }: Automatic = donorId
        ? { sources: [{ ...JSON.parse(frozen), policy: donorId }], rejected: [] }
        : JSON.parse(frozen)
      rejectedSources.push(...rejected)
      const localBest = !donorId && !balanced && sources.length ? winner(b.config, local, 8) : undefined
      const players = new Set(local.map((d) => d.player))
      for (const { policy, bindings, members, best, cellWinners } of sources) {
        const active = new Set(donorBindings(s, b.config, policy))
        const valid = bindings.filter((id) => active.has(id))
        const eligible = new Map(members.map((d) => [d.id, d]))
        let rows = valid
          .flatMap((id) => rounds.get(id) ?? s.all('decision', id))
          .filter((d) => eligible.has(d.id) && !players.has(d.player) && trainable(d))
        if (!donorId && ledger && cellWinners) {
          const cells = rankSources(b.config, [{ policy, bindings, rows }], local, ledger, root.start)
          rows = cells.flatMap((cell) => {
            if (cellWinners[cell.key] !== cell.best) return []
            for (const d of cell.rows) sourceWeights.set(d.id, cell.score)
            return cell.rows
          })
          if (!rows.length) {
            rejectedSources.push(policy)
            continue
          }
          autoSources.push(policy)
        } else if (!donorId) {
          // Corrections, withdrawals and contrary evidence from the target
          // can invalidate a prior. They cannot admit new source members.
          const minimum = Math.max(8, b.config.revenue!.uplift!.minSamples)
          if ((localBest && localBest !== best) || winner(b.config, rows, minimum) !== best) {
            rejectedSources.push(policy)
            continue
          }
          autoSources.push(policy)
        }
        const prior =
          longTerm && members.some((d) => d.mature)
            ? labels(s, valid, now, rounds, intelligent ? new Set() : undefined, ledger)
            : new Map<string, number>()
        const firstMonth =
          balanced && longTerm && members.some((d) => d.thirty)
            ? labels(s, valid, now, rounds, new Set(), ledger, 30)
            : new Map<string, number>()
        for (const d of rows) {
          players.add(d.player)
          donors.push(d)
          if (eligible.get(d.id)?.mature && prior.has(d.id)) future.set(d.id, prior.get(d.id)!)
          if (eligible.get(d.id)?.thirty && firstMonth.has(d.id)) thirty.set(d.id, firstMonth.get(d.id)!)
        }
      }
    }
  }
  let reconciledN = 0,
    deductedCents = 0
  if (ledger) {
    for (const d of local) {
      deductedCents += ledger.deduction(d)
      if (ledger.actual.has(d.id)) reconciledN++
    }
    for (const d of donors) ledger.deduction(d)
  }
  // Keep prior and late-label revisions separate from the local n/manifest,
  // pay-rate evidence, short-window accounting and correction history.
  const intelligence = intelligent && {
    autoSources,
    rejectedSources,
    automaticN: local.filter((d) => automatic!.has(d.id)).length,
    ...(balanced && {
      reconciledN,
      deductedCents,
      thirtyN: local.filter((d) => thirty.has(d.id)).length,
    }),
  }
  const status: NonNullable<Model['history250']> = {
    donorId,
    ...intelligence,
    donorN: donors.length,
    maturedN: localLabels.length,
    donorMaturedN: donors.filter((d) => future.has(d.id)).length,
    signature: digest([
      localLabels,
      ...(ledger ? [[...sourceWeights], [...thirty], [...ledger.actual], [...ledger.extended]] : []),
      ...(intelligence ? [intelligence] : []),
      donors.map((d) => [
        d.id,
        d.rewards.at(-1),
        future.get(d.id),
        ...(d.controlCents ? [d.controlCents] : []),
      ]),
    ]),
  }
  return {
    donors,
    future,
    status,
    sourceWeights,
    thirty,
    deductions: ledger?.actual,
    controlDeductions: ledger?.extended,
  }
}
