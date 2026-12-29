import { reserveProbes } from './engine'
import {
  check,
  dateKey,
  day,
  hour,
  isEffective,
  attributionStart,
  usesReceipts,
  monitorWindow,
  reward,
  type Binding,
  type Decision,
  type Evaluation,
  type Policy,
  type State,
} from './domain'
import {
  capped,
  detect,
  probeChoice,
  probeCosts,
  probeRate,
  statusNames,
  week,
  type Monitoring,
  type Observation,
} from './drift'
import {
  activeBoost,
  advanceAdaptation,
  boostRate,
  endBoost,
  explorationRate,
  type Adaptation,
} from './adaptation'
import { digest, type Store } from './store'
import { learningArm } from './history'

type Config = NonNullable<Policy['monitor']>
type Round = { b: Binding; rows: Decision[] }
type Usage = NonNullable<State['probeUsage']>
const scope = 'monitoring'
const key = (p: Policy, at: number) => p.id + '@' + dateKey(at)

export function monitorUsage(s: Store, p: Policy, at: number): Usage {
  const data = s.get('meta', key(p, at), scope)
  return data ? JSON.parse(data) : { count: 0, cents: 0 }
}
export function report(s: Store, id: string): Monitoring | undefined {
  const data = s.get('meta', id, scope)
  return data ? JSON.parse(data) : undefined
}
export function matches(e: Evaluation, config: Config) {
  return (
    learningArm(e) &&
    !e.blocked &&
    e.scores.length === config.candidates.length &&
    e.scores.every((score) => config.candidates.includes(score.id))
  )
}
export function adaptation(s: Store, id: string): Adaptation | undefined {
  const data = s.get('meta', id, 'adaptation')
  return data ? JSON.parse(data) : undefined
}
function persist(s: Store, b: Binding, state: Adaptation) {
  s.put('meta', b.id, JSON.stringify(state), 'adaptation')
}
function interrupt(s: Store, b: Binding, state: Adaptation, at: number, reason: string) {
  if (activeBoost(state, at)) {
    endBoost(state, at, reason)
    s.log('自动适应 · 结束加速 · ' + reason, b.id)
  }
  persist(s, b, state)
}
export function stopAdaptation(s: Store, b: Binding, reason: string) {
  check(b.end > s.now(), 'RUN_EXPIRED')
  const state = adaptation(s, b.id)
  check(b.config.monitor?.autoAdapt && state, 'ADAPTATION_REQUIRED')
  if (state.disabled) return
  state.disabled = true
  interrupt(s, b, state, s.now(), '已手动停用')
  s.log('自动适应 · 停用本轮随机与加速 · ' + reason, b.id)
}

// Called only for fresh, committed choices in the same transaction as the
// decision or precomputation. A retry reuses its original assignment.
export function assignProbe(
  s: Store,
  b: Binding,
  player: string,
  at: number,
  e: Evaluation,
): Evaluation {
  const p = b.config,
    config = p.monitor
  if (!config || !learningArm(e)) return e
  if (!matches(e, config)) {
    const state = config.autoAdapt && !e.blocked ? adaptation(s, b.id) : undefined
    if (state && !state.mixed) {
      state.mixed = true
      s.log('自动适应 · 存在其他候选集，仅保留预警', b.id)
      interrupt(s, b, state, at, '存在其他候选集')
    }
    return e
  }
  const seed = digest(['monitor-v1', b.id, player])
  const group = parseInt(seed.slice(0, 8), 16) / 2 ** 32
  if (!e.payPlan && group >= (config.autoAdapt ? boostRate : probeRate)) return e
  const state = config.autoAdapt ? adaptation(s, b.id) : undefined
  const choice = parseInt(seed.slice(8, 16), 16) / 2 ** 32
  const rate = explorationRate(state, at)
  const probe = probeChoice(group, choice, config.candidates, rate)
  if ((!probe && !e.payPlan) || !rate || s.get('meta', b.id, 'monitor-paused')) return e
  const usage = monitorUsage(s, p, at),
    prices = probeCosts(p, config)
  // Check the most expensive arm before looking at the sampled assignment.
  // Selectively dropping expensive draws would bias the comparison.
  if (capped(config, usage, prices)) {
    if (state && activeBoost(state, at)) interrupt(s, b, state, at, '随机额度已达上限')
    return e
  }
  const adjusted = reserveProbes(p, e, rate)
  if (!probe) return adjusted
  usage.count++
  const cost = prices[config.candidates.indexOf(probe.action)]
  usage.cents += cost
  if (probe.baseline === false) {
    usage.extra = (usage.extra ?? 0) + 1
    usage.extraCents = (usage.extraCents ?? 0) + cost
  }
  s.put('meta', key(p, at), JSON.stringify(usage), scope)
  if (state && activeBoost(state, at) && capped(config, usage, prices))
    interrupt(s, b, state, at, '随机额度已达上限')
  return { ...adjusted, action: probe.action, probe }
}

export function forecast(s: Store, p: Policy, history: Binding[]) {
  const config = p.monitor!
  const users = new Set<string>(),
    now = s.now()
  for (const b of history) {
    if (b.end <= now - 7 * day) continue
    for (const d of s.all('decision', b.id)) {
      if (d.at >= now - 7 * day && d.at < now && isEffective(d) && matches(d.eval, config))
        users.add(d.player)
    }
  }
  const prices = probeCosts(p, config)
  const highest = Math.max(...prices)
  const limit = Math.min(
    config.dailyLimit,
    highest ? Math.floor((config.dailyCents ?? 0) / highest) : Infinity,
  )
  const probes = Math.min(7 * limit, users.size * probeRate)
  const boosted = Math.min(7 * limit, users.size * boostRate)
  const meanPrice = prices.reduce((sum, v) => sum + v, 0) / prices.length
  return {
    users: users.size,
    perArm: Math.floor(probes / config.candidates.length),
    cost: Math.round(probes * meanPrice),
    ...(config.autoAdapt
      ? {
          boosted: Math.round(boosted),
          boostedCost: Math.round(boosted * meanPrice),
          tight: users.size > 0 && users.size * boostRate >= 7 * limit,
        }
      : {}),
  }
}

const signature = (m: Config) => digest([m.pair, m.candidates.slice().sort()])
function signals(m?: Monitoring) {
  const entries = new Map<number, string>()
  for (const c of m?.checks ?? []) {
    if (!['warning', 'confirmed', 'decline', 'quality'].includes(c.status)) continue
    const direction =
      c.baseline.leader && c.recent.leader && c.baseline.leader !== c.recent.leader
        ? ' · ' + c.baseline.leader + ' → ' + c.recent.leader
        : ''
    entries.set(c.recent.end, statusNames[c.status] + direction)
  }
  return entries
}

// The learning lineage has already been restricted to compatible versions.
// Restart monitoring after reset/restore, disablement, or a different cohort.
export function updateMonitoring(
  s: Store,
  history: Round[],
  cutoff: number,
  trainable: (d: Decision) => boolean,
) {
  const { b } = history.at(-1)!
  const p = b.config,
    config = p.monitor
  if (!config) return
  const signatureNow = signature(config)
  let first = history.length - 1
  while (first > 0 && !history[first].b.learningChange) {
    const prior = history[first - 1].b.config.monitor
    if (!prior || signature(prior) !== signatureNow) break
    first--
  }
  const start = Math.ceil((history[first].b.start + 8 * hour) / day) * day - 8 * hour
  let end = Math.min(cutoff, Math.floor((b.end + 8 * hour) / day) * day - 8 * hour)
  const rows: Observation[] = []
  const now = s.now()
  // Align the comparison by decision day even when delivery moved the
  // true end beyond its nominal deadline. Missing receipts are quality issues.
  let waitUntil = 0
  if (usesReceipts(p)) {
    for (const r of history.slice(first))
      for (const d of r.rows) {
        if (
          !d.eval.probe ||
          d.eval.probe.baseline === false ||
          !config.pair.includes(d.eval.action) ||
          d.at < start ||
          d.at >= cutoff ||
          d.end <= now ||
          attributionStart(d) === undefined
        )
          continue
        end = Math.min(end, Math.floor((d.at + 8 * hour) / day) * day - 8 * hour)
        waitUntil = Math.max(waitUntil, d.end)
      }
  }
  let incident: Observation['issue']
  for (const r of history.slice(first)) {
    for (const d of r.rows) {
      const probe = d.eval.probe
      if (!probe) continue
      const issue =
        d.delivery === 'failed' ||
        d.delivery === 'blocked' ||
        (d.at < end && d.end <= now && attributionStart(d) === undefined) ||
        d.eval.blocked ||
        probe.action !== d.eval.action
          ? 'delivery'
          : d.at < end && d.end <= now && isEffective(d) && d.gaps.length
            ? 'coverage'
            : undefined
      // A failed delivery is known immediately. Missing feedback is only
      // actionable after maturity. Extra probes can stop, never start, a boost.
      if (config.autoAdapt && d.at >= end - week && issue) incident = issue
      if (
        d.at < start ||
        d.at >= end ||
        !(
          probe.probability === probeRate ||
          (probe.probability === boostRate && probe.baseline === true)
        ) ||
        probe.conditional !== 1 / config.candidates.length ||
        probe.candidates.length !== config.candidates.length ||
        !probe.candidates.every((id) => config.candidates.includes(id))
      )
        continue
      rows.push({
        at: d.at,
        player: d.player,
        action: probe.action,
        issue,
        // Wilson intervals and the existing reversal alarm monitor conversion only.
        value: trainable(d) ? Number(reward(d)! > 0) : undefined,
      })
    }
  }
  const current = detect(config.pair, rows, start, end, monitorWindow(p))
  current.next = Math.max(current.next, waitUntil)
  if (incident) current.incident = incident
  const old = report(s, b.id)
  if (old && digest(old) === digest(current)) return current
  const prior = old ?? (first < history.length - 1 ? report(s, history.at(-2)!.b.id) : undefined)
  const before = signals(prior),
    after = signals(current)
  for (const time of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(time) === after.get(time)) continue
    const note = before.has(time)
      ? '修订 · ' + before.get(time) + ' → ' + (after.get(time) ?? '已撤回')
      : after.get(time)
    s.log('路径监测 · ' + dateKey(time - 1) + ' · ' + note, b.id)
  }
  s.put('meta', b.id, JSON.stringify(current), scope)
  s.put('meta', b.id, current.checks.at(-1)?.status === 'quality' ? '1' : '', 'monitor-paused')
  return current
}

// Periods belong to the learning history. A compatible republish can continue
// a boost, but must never buy another seven days for the same confirmation.
export function syncAdaptation(s: Store, history: Round[], cutoff: number, report?: Monitoring) {
  const { b } = history.at(-1)!
  const now = s.now(),
    p = b.config,
    config = p.monitor
  const existing = adaptation(s, b.id)
  if (b.end <= now) return existing
  const prior = !existing && !b.learningChange ? history.at(-2)?.b : undefined
  const inherited = prior && adaptation(s, prior.id)
  if (!config?.autoAdapt && !existing && !inherited?.periods.length) return
  const state: Adaptation = existing ?? {
    periods: inherited?.periods ?? [],
    processed: inherited?.processed,
    appliedThrough: inherited?.appliedThrough,
  }
  const last = state.periods.at(-1)
  if (!existing) {
    const prev = prior?.config.monitor
    const continuing =
      prev?.autoAdapt &&
      config?.autoAdapt &&
      signature(prev) === signature(config) &&
      !inherited?.disabled
    if (!continuing) {
      endBoost(state, now, '本轮未延续自动适应')
      // Do not activate on evidence already available before opting in.
      state.processed = report?.cutoff ?? cutoff
    } else if (activeBoost(state, now)) {
      s.log('自动适应 · 延续上一轮加速，保持原到期时间', b.id)
    }
  }
  if (!config?.autoAdapt || !report) {
    if (!existing) persist(s, b, state)
    return state
  }
  if (last && now >= last.end && !last.reason) {
    last.reason = '到期'
    s.log('自动适应 · 已到期，恢复常规学习', b.id)
  }
  if (
    !state.mixed &&
    history.some((r) => r.rows.some((d) => !d.eval.blocked && !matches(d.eval, config)))
  ) {
    state.mixed = true
    s.log('自动适应 · 存在其他候选集，仅保留预警', b.id)
  }
  const active = activeBoost(state, now),
    processed = state.processed,
    unhealthy = !!state.unhealthy
  const full = capped(config, monitorUsage(s, p, now), probeCosts(p, config))
  advanceAdaptation(state, report.checks, now, cutoff, {
    signalCutoff: report.cutoff,
    limitReached: full,
    quality: !!(report.incident || report.progress.issue),
    paused: b.paused,
  })
  if (active && active.reason) s.log('自动适应 · 结束加速 · ' + active.reason, b.id)
  if (state.processed !== processed) {
    const current = state.periods.at(-1)
    s.log(
      '自动适应 · ' +
        (state.blocked
          ? '未加速 · ' + state.blocked
          : '复核通过 · ' + current!.leader + ' · 8% 随机，半衰期 3.5 天，持续 7 天'),
      b.id,
    )
  }
  if (unhealthy !== !!state.unhealthy)
    s.log(
      '自动适应 · ' +
        (state.unhealthy
          ? usesReceipts(p)
            ? '暂停随机，按已核实的执行结果更新'
            : '暂停随机，沿用健康快照'
          : '数据恢复，重新核查'),
      b.id,
    )
  if (activeBoost(state, now)) state.appliedThrough = cutoff
  persist(s, b, state)
  return state
}
