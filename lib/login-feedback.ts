import {
  check,
  day,
  hour,
  isEffective,
  reward,
  type Binding,
  type Decision,
  type LoginMonitor,
  type Model,
} from './domain'
import { ingest, settle } from './feedback'
import { choose } from './engine'
import { fitDecisions, sampleKey, trainable } from './learning'
import { isLoginExperiment, isLoginPolicy, pool } from './login-model'
import { digest, Store } from './store'
import type { ReadLogins, LoginResult } from './login-query'

const grace = hour / 4
const lookback = 7 * day
type Entry = { s: Store; b: Binding; d: Decision }
function targets(stores: Store[]) {
  const skipped = { demo: 0, delivery: 0, overlap: 0 }
  const byUser = new Map<string, Entry[]>()
  const ids = new Set<string>()
  for (const s of stores) {
    check(s.env === 'test', 'LOGIN_TEST_ONLY')
    for (const b of s.all('binding')) {
      if (!isLoginPolicy(b.config)) continue
      for (const d of s.all('decision', b.id)) {
        if (!isEffective(d)) continue
        if (d.player.startsWith('demo-')) {
          skipped.demo++
          continue
        }
        if (d.delivery === 'failed' || d.delivery === 'blocked') {
          skipped.delivery++
          continue
        }
        check(!ids.has(d.id) && d.binding === b.id && d.end === d.at + 72 * hour, 'LOGIN_BAD_DECISION')
        ids.add(d.id)
        const group = byUser.get(d.player) ?? []
        group.push({ s, b, d })
        byUser.set(d.player, group)
      }
    }
  }
  const rows: Entry[] = []
  for (const group of byUser.values()) {
    group.sort((a, b) => a.d.at - b.d.at)
    for (const [i, r] of group.entries()) {
      if (
        (i > 0 && group[i - 1].d.end > r.d.at) ||
        (i + 1 < group.length && group[i + 1].d.at < r.d.end)
      ) {
        skipped.overlap++
        continue
      }
      rows.push(r)
    }
  }
  rows.sort((a, b) => a.d.at - b.d.at || a.d.id.localeCompare(b.d.id))
  return { rows, skipped }
}

function apply({ s, b, d }: Entry, hit: LoginResult, now: number) {
  const p = b.config
  const eventAt = hit.first
  // Full-window re-reads pick up delayed logins. An empty response alone never certifies a zero.
  const complete =
    now >= d.end &&
    (eventAt !== null || (now >= d.end + grace && hit.latest !== null && hit.latest >= d.end))
  if (eventAt === null && !complete) return false
  const eventId = eventAt === null ? undefined : 'login_' + digest([p.population, d.player, eventAt])
  const batch = 'ta72_' + digest([d.id, eventId, complete])
  if (s.get('receipt', batch, p.source)) return false
  const iso = (t: number) => new Date(t).toISOString()
  const receipt = ingest(
    s,
    {
      source_id: p.source,
      population_id: p.population,
      batch_id: batch,
      event_name: p.event,
      coverage_start: iso(d.at),
      coverage_end: iso(complete ? d.end : Math.min(d.end, now)),
      is_complete: complete,
      events:
        eventAt === null
          ? []
          : [
              {
                event_id: eventId,
                event_name: p.event,
                player_key: d.player,
                occurred_at: iso(eventAt),
              },
            ],
    },
    d.id,
  )
  check(!receipt.errors.length, 'LOGIN_INGEST_ERROR')
  return true
}

// Unlike legacy shared learning, the experiment has to observe *every*
// assignment, including rejected writes and failed sends. Such decisions
// intentionally have no training reward. Use warehouse receipts, not the
// reward or delivery status, to decide when to stop polling them.
function experimentLabels(s: Store, bindings: Binding[]) {
  const labels = new Map<string, { complete: boolean; hit: boolean }>()
  if (!bindings.length) return labels
  // Every 1772 experiment uses the same TA event source and a private
  // population. Scan the shared receipt stream only once for all rounds.
  const populations = new Set(bindings.map((b) => b.config.population))
  for (const r of s.all('receipt', bindings[0].config.source)) {
    if (
      !r.decisionId ||
      !r.batch_id.startsWith('ta72_') ||
      !populations.has(r.population_id) ||
      r.event_name !== 'login' ||
      r.errors.length
    )
      continue
    const label = labels.get(r.decisionId) ?? { complete: false, hit: false }
    label.complete ||= r.is_complete
    label.hit ||= r.accepted + r.duplicate > 0
    labels.set(r.decisionId, label)
  }
  return labels
}

export async function syncExperimentLogins(s: Store, read: ReadLogins) {
  check(s.env === 'test', 'LOGIN_TEST_ONLY')
  const now = s.now()
  // Enrollment can stop before an observation window closes.
  const bindings = s.all('binding').filter((b) => isLoginExperiment(b.config) && !b.demoExperiment)
  const due: Entry[] = []
  const ids = new Set<string>()
  const labels = experimentLabels(s, bindings)
  for (const b of bindings) {
    for (const d of s.all('decision', b.id)) {
      if (!d.eval.arm) continue
      check(!ids.has(d.id) && d.binding === b.id && d.end === d.at + 72 * hour, 'LOGIN_BAD_DECISION')
      ids.add(d.id)
      const label = labels.get(d.id)
      if (d.at >= now || (label?.hit && now < d.end)) continue
      if (!label?.complete || (!label.hit && now < d.end + lookback)) due.push({ s, b, d })
    }
  }
  // No transaction during the potentially batched read. Validate every page
  // before committing any of the assignments or correcting late events.
  const results = due.length
    ? await read(
        due.map(({ d: { id, player, at, end } }) => ({ id, player, at, end })),
        now,
      )
    : new Map<string, LoginResult>()
  check(results.size === due.length, 'LOGIN_QUERY_INCOMPLETE')
  return s.tx(() => {
    const changed = new Map<string, Set<string>>()
    for (const entry of due) {
      const { b, d } = entry
      const hit = results.get(d.id)
      check(hit, 'LOGIN_QUERY_INCOMPLETE')
      const current = s.get('decision', d.player, b.id)
      // Concurrent new entrants and delivery updates are fine. Never attach
      // a result to a different assignment or a changed observation window.
      check(
        current?.id === d.id &&
          current.at === d.at &&
          current.end === d.end &&
          current.eval.arm === d.eval.arm &&
          current.player === d.player,
        'LOGIN_STATE_CHANGED',
      )
      if (!apply(entry, hit, now)) continue
      const corrections = changed.get(b.id) ?? new Set<string>()
      if (
        hit.first !== null &&
        reward(current) === 0 &&
        s.get('receipt', 'ta72_' + digest([d.id, undefined, true]), b.config.source)?.decisionId === d.id
      )
        corrections.add(d.id)
      changed.set(b.id, corrections)
    }
    // One settlement and one model rebuild per changed binding even when
    // hundreds of previously negative labels are revised in the same poll.
    for (const [id, corrections] of changed) settle(s, undefined, id, corrections)
    let ready = 0,
      hits = 0
    for (const [id, label] of changed.size ? experimentLabels(s, bindings) : labels) {
      if (!ids.has(id) || !label.complete) continue
      ready++
      if (label.hit) hits++
    }
    return {
      checked: now,
      bindings: bindings.length,
      assigned: ids.size,
      queried: due.length,
      hits,
      ready,
      samples: bindings.reduce((n, b) => n + s.model(b.id).n, 0),
    }
  })
}

// A manual CSV coverage declaration must never override 1772's data freshness check.
function fromTA({ s, b, d }: Entry) {
  if (reward(d) == null || d.ambiguous || d.conflict) return false
  const eventId =
    d.eventAt == null ? undefined : 'login_' + digest([b.config.population, d.player, d.eventAt])
  const batch = 'ta72_' + digest([d.id, eventId, true])
  return s.get('receipt', batch, b.config.source)?.decisionId === d.id
}

// Compare posterior means, without sampling noise or extrapolating to actions
// that have not been observed at both ends of the feature range.
function progressCheck(rows: Entry[], model: Model) {
  if (!rows.length) return
  const p = rows[0].b.config
  const low = new Set<string>(),
    high = new Set<string>()
  for (const { d } of rows) {
    const value = d.eval.features.member_progress
    if (typeof value !== 'number') continue
    if (value <= 15) low.add(d.eval.action)
    if (value >= 85) high.add(d.eval.action)
  }
  const actions = p.actions.map((a) => a.id).filter((a) => low.has(a) && high.has(a))
  if (actions.length < 2) return
  const best = (member_progress: number) => {
    const row = {
      order_count: 10,
      total_paid_cents: 5500,
      member_progress,
      menu_allowed: true,
      member_allowed: true,
      cart_allowed: true,
    }
    const scores = choose(p, row, model, 42)
      .scores.filter((a) => actions.includes(a.id))
      .sort((a, b) => b.mean! - a.mean!)
    return scores[0].mean === scores[1].mean ? 'tie' : scores[0].id
  }
  return { low: best(15), high: best(85), actions }
}

// One snapshot per unique set of final labels. The compatibility check above
// prevents pooling different feature scales, action orders or optimization goals.
function publishPool(main: Store, rows: Entry[]) {
  const samples = rows.map((r) => r.d).filter(trainable)
  const manifest = samples.map(sampleKey)
  const prev = main.model(pool)
  if ((!prev.n || prev.encoding) && digest(prev.manifest) === digest(manifest)) return prev
  const version = {
    id: 'L' + String(main.all('model', pool).length + 1).padStart(3, '0'),
    ...(samples.length ? fitDecisions(rows[0].b.config, samples) : { params: {} }),
    manifest,
    at: main.now(),
    n: samples.length,
    parent: prev.id,
  }
  main.put('model', version.id, version, pool)
  main.log('1772 登录反馈 · ' + version.id + ' · ' + samples.length + ' 条样本', pool)
  return version
}

export function monitor(main: Store): LoginMonitor | undefined {
  const raw = main.get('meta', pool)
  return raw ? JSON.parse(raw) : undefined
}
export function recordFailure(main: Store, code: string) {
  const prev = monitor(main) ?? {
    checked: 0,
    latest: null,
    model: main.model(pool).id,
    samples: main.model(pool).n,
    skipped: { delivery: 0, demo: 0, overlap: 0 },
    rows: [],
  }
  main.put('meta', pool, JSON.stringify({ ...prev, error: code, failedAt: main.now() }))
}
export async function syncLogins(main: Store, isolated: Store[], query: ReadLogins) {
  const now = main.now()
  const stores = [main, ...isolated]
  const { rows, skipped } = targets(stores)
  const due = rows.filter(
    (e) => e.d.at < now && (!fromTA(e) || (reward(e.d) === 0 && now < e.d.end + lookback)),
  )
  // No database write transaction stays open while waiting for TA.
  const results = due.length
    ? await query(
        due.map(({ d }) => ({ id: d.id, player: d.player, at: d.at, end: d.end })),
        now,
      )
    : new Map<string, LoginResult>()
  check(results.size === due.length && due.every((e) => results.has(e.d.id)), 'LOGIN_QUERY_INCOMPLETE')
  const stateKey = (entries: Entry[]) =>
    digest(entries.map(({ d }) => [d.id, d.at, d.end, d.delivery, d.rewards.length]))
  check(stateKey(rows) === stateKey(targets(stores).rows), 'LOGIN_STATE_CHANGED')
  const byBinding = new Map<Binding, Entry[]>()
  for (const entry of due) {
    const matches = byBinding.get(entry.b) ?? []
    matches.push(entry)
    byBinding.set(entry.b, matches)
  }
  for (const [b, entries] of byBinding) {
    const s = entries[0].s
    s.tx(() => {
      for (const e of entries) apply(e, results.get(e.d.id)!, now)
      settle(s, undefined, b.id)
      for (const { d } of entries) {
        const current = s.get('decision', d.player, b.id)!
        // Only a confirmed, late TA hit may revise a zero assigned by this job.
        if (
          current.conflict &&
          !current.ambiguous &&
          reward(current) === 0 &&
          results.get(d.id)!.first !== null &&
          s.get('receipt', 'ta72_' + digest([d.id, undefined, true]), b.config.source)?.decisionId ===
            d.id
        )
          settle(s, d.id, b.id)
      }
    })
  }
  return main.tx(() => {
    for (const e of rows) e.d = e.s.get('decision', e.d.player, e.b.id)!
    const validated = rows.filter(fromTA)
    const included = new Set(validated)
    const model = publishPool(main, validated)
    const report: LoginMonitor = {
      checked: now,
      latest: due.length ? results.get(due[0].d.id)!.latest : (monitor(main)?.latest ?? null),
      model: model.id,
      samples: model.n,
      skipped,
      progressCheck: progressCheck(
        validated.filter(({ d }) => trainable(d)),
        model,
      ),
      rows: rows.map((entry) => {
        const { b, d } = entry
        return {
          id: d.id,
          run: b.config.run,
          action: d.eval.action,
          at: d.at,
          end: d.end,
          first: d.eventAt,
          reward: included.has(entry) ? reward(d) : undefined,
          conflict: d.conflict || d.ambiguous || (!included.has(entry) && reward(d) != null),
        }
      }),
    }
    main.put('meta', pool, JSON.stringify(report))
    return report
  })
}
