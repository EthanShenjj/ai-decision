import { revenueTask } from './profit'
import {
  check,
  effectiveActions,
  day,
  hour,
  reward,
  type Binding,
  type Decision,
  type Model,
  type Policy,
  type WarmPreview,
  type WarmSource,
} from './domain'
import type { GlobalPrior, Observation } from './engine'
import { compatibleHistory, trainable } from './history'
import { isLoginPolicy } from './login-model'
import { adaptation, report } from './monitoring'
import { decayWeight, type Period } from './adaptation'
import { digest, type Store } from './store'

const graduateAt = 400
const horizon = 28
const scope = 'warm-members'
type Frozen = { ids: string[]; periods: Period[] }
type Candidate = { source: WarmSource; members: Frozen; weight: number; support: number }

export function matchesTask(target: Policy, donor: Policy) {
  if (target.id === donor.id || isLoginPolicy(donor)) return false
  if (
    donor.algorithm !== 'thompson' &&
    !(
      donor.algorithm === 'contextual' &&
      target.algorithm === 'contextual' &&
      digest(donor.features) === digest(target.features)
    )
  )
    return false
  // A route ID alone does not identify a treatment. Name, conditions,
  // audience rules, identity, goal, window and delivery mode must agree.
  const task = (p: Policy) =>
    digest([
      p.source,
      p.identity,
      p.identityType,
      p.point,
      p.multiTouch,
      revenueTask(p),
      p.event,
      p.mode,
      !!p.audienceSync,
      p.rules ?? null,
      effectiveActions(p).sort((a, b) => a.id.localeCompare(b.id)),
    ])
  return task(target) === task(donor)
}
const population = (p: Policy) =>
  p.population.endsWith('_' + p.run) ? p.population.slice(0, -1 - p.run.length) : p.population

// Only raw, complete observations can travel. A borrowed model or its
// parameter counts are never inputs to the next transfer.
function usable(candidates: string[], d: Decision, at: number) {
  // Do not pool forced allocations or different eligibility cohorts.
  return (
    trainable(d) &&
    d.end <= at &&
    d.at >= at - 84 * day &&
    candidates.includes(d.eval.action) &&
    d.eval.scores.length === candidates.length &&
    d.eval.scores.every((a) => candidates.includes(a.id))
  )
}
function arms(p: Policy) {
  return p.actions.filter((a) => !p.audienceSync || a.id !== 'no_action').map((a) => a.id)
}

function priorFactor(local: number, ageDays: number) {
  return Math.max(0, 1 - local / graduateAt) * Math.max(0, 1 - Math.max(0, ageDays) / horizon)
}

// Weight each arm separately. Large source campaigns cannot swamp the new
// task, and normalizing to raw counts keeps the age discount after capping.
function buildPrior(p: Policy, source: WarmSource, rows: Decision[], periods: Period[], factor: number) {
  const global: GlobalPrior[] = [],
    contextual: Observation[] = []
  let weight = 0,
    support = Infinity
  for (const action of arms(p)) {
    const selected = rows.filter((d) => d.eval.action === action)
    if (selected.length < 20) return
    const scale = Math.min(0.25, (source.samePopulation ? 40 : 20) / selected.length)
    let mass = 0,
      hits = 0
    for (const d of selected) {
      const raw = decayWeight(d.at, source.at, periods)
      mass += raw
      hits += raw * reward(d)!
      // Keep the distribution of payer amounts and the mass of non-payers.
      if (source.kind === 'global' && p.revenue)
        global.push({
          action,
          value: reward(d)!,
          paidCosts: d.rewards.at(-1)?.paidCosts,
          weight: raw * scale * factor,
        })
      if (source.kind === 'contextual')
        contextual.push({
          action,
          features: d.eval.features,
          touch: d.eval.touch,
          value: reward(d)!,
          paidCosts: d.rewards.at(-1)?.paidCosts,
          weight: raw * scale * factor,
          fold: digest(d.player)[0] < '8',
        })
    }
    if (mass < 10) return
    support = Math.min(support, mass)
    weight += mass * scale * factor
    if (source.kind === 'global' && !p.revenue) {
      global.push(
        { action, value: 1, weight: hits * scale * factor },
        { action, value: 0, weight: (mass - hits) * scale * factor },
      )
    }
  }
  return { global, contextual, weight, support }
}

function bestSource(s: Store, p: Policy, all: Binding[], at: number, root: string) {
  const byPolicy = new Map<string, Binding[]>()
  for (const b of all) {
    const id = b.config.id
    if (p.warmStart?.from && id !== p.warmStart.from) continue
    if (!byPolicy.has(id)) byPolicy.set(id, [])
    byPolicy.get(id)!.push(b)
  }
  const choices: Candidate[] = []
  const candidates = arms(p)
  if (candidates.length < 2) return
  for (const versions of byPolicy.values()) {
    const latest = versions.at(-1)!,
      q = latest.config
    if (!matchesTask(p, q) || latest.start > at) continue
    const health = adaptation(s, latest.id),
      monitor = report(s, latest.id)
    if (
      health?.unhealthy ||
      monitor?.incident ||
      monitor?.progress.issue ||
      ['quality', 'warning', 'confirmed'].includes(monitor?.checks.at(-1)?.status ?? '')
    )
      continue
    const bindings = compatibleHistory(q, versions)
      .filter((b) => b.version >= (latest.learningEpoch ?? 1))
      .map((b) => b.id)
    const unique = new Map<string, Decision>()
    for (const id of bindings) {
      for (const d of s.all('decision', id)) {
        if (!usable(candidates, d, at) || d.rewards.at(-1)!.at > at) continue
        const key = d.player + '|' + d.eval.action
        if ((unique.get(key)?.at ?? -Infinity) < d.at) unique.set(key, d)
      }
    }
    const rows = [...unique.values()],
      periods = health?.periods ?? []
    const source: WarmSource = {
      root,
      at,
      policy: q.id,
      name: q.name,
      bindings,
      kind: q.algorithm === 'contextual' ? 'contextual' : 'global',
      samePopulation: population(p) === population(q),
      count: rows.length,
    }
    const prior = buildPrior(p, source, rows, periods, 1)
    if (prior)
      choices.push({
        source,
        members: { ids: rows.map((d) => d.id), periods },
        support: prior.support,
        weight: prior.weight,
      })
  }
  return choices.sort(
    (a, b) =>
      Number(b.source.kind === 'contextual') - Number(a.source.kind === 'contextual') ||
      Number(b.source.samePopulation) - Number(a.source.samePopulation) ||
      b.support - a.support ||
      a.source.policy.localeCompare(b.source.policy),
  )[0]
}

// A compatible continuation keeps the original membership, clock and decay.
// Neither reset nor restore implicitly opts a policy into external history.
function plan(s: Store, p: Policy, root: string, at: number): WarmPreview & { members?: Frozen } {
  check(p.warmStart, 'WARM_START_REQUIRED')
  check(!isLoginPolicy(p), 'SHARED_LEARNING')
  const all = s.all('binding')
  const prior = compatibleHistory(
    p,
    all.filter((b) => b.config.id === p.id),
  ).at(-1)
  if (prior) {
    if (prior.warmStart && (!p.warmStart.from || prior.warmStart.policy === p.warmStart.from))
      return { source: prior.warmStart, message: '延续原预热进度，不会重复引入历史。' }
    return { message: '沿用本策略已有学习周期，不追加其他策略的历史。' }
  }
  const candidate = bestSource(s, p, all, at, root)
  if (!candidate) return { message: '没有足量且兼容的健康历史，将从空模型开始。' }
  const { source, members, weight } = candidate
  return {
    source,
    members,
    weight,
    message:
      source.kind === 'contextual' ? '按相同特征重新拟合个性化先验。' : '按各路径整体转化表现预热。',
  }
}

export function previewWarmStart(s: Store, p: Policy): WarmPreview {
  const { source, weight, message } = plan(s, p, 'preview', s.now())
  return { source, weight, message }
}
export function attachWarmStart(s: Store, b: Binding) {
  const p = b.config
  if (!p.warmStart || b.learningChange) return
  const { source, members, message } = plan(s, p, b.id, b.start)
  if (source) {
    b.warmStart = source
    if (members) s.put('meta', b.id, JSON.stringify(members), scope)
  }
  s.log(
    '智能冷启动 · ' + message + (source ? ' · ' + source.policy + ' · ' + source.count + ' 条' : ''),
    b.id,
  )
}

// Membership is immutable, labels can be corrected or withdrawn. The source
// never contributes to n, inherited, reward windows, costs or drift evidence.
export function resolvePrior(
  s: Store,
  b: Binding,
  local: number,
  cutoff: number,
  rounds: Map<string, Decision[]>,
) {
  const source = b.warmStart!
  const first = Math.floor((source.at + 8 * hour) / day) * day - 8 * hour
  const factor = priorFactor(local, (cutoff - first) / day)
  const frozen = factor > 0 ? s.get('meta', source.root, scope) : undefined
  const members: Frozen = frozen ? JSON.parse(frozen) : { ids: [], periods: [] }
  const rows: Decision[] = []
  if (members.ids.length) {
    const ids = new Set(members.ids)
    const candidates = arms(b.config)
    for (const id of source.bindings) {
      for (const d of rounds.get(id) ?? s.all('decision', id)) {
        if (ids.has(d.id) && usable(candidates, d, source.at)) {
          rows.push(d)
          ids.delete(d.id)
        }
      }
    }
  }
  const prior = factor > 0 ? buildPrior(b.config, source, rows, members.periods, factor) : undefined
  const stage = !factor ? 'local' : !prior ? 'withdrawn' : local ? 'blend' : 'prior'
  const status: NonNullable<Model['warm']> = {
    stage,
    count: prior ? rows.length : 0,
    weight: prior?.weight ?? 0,
    cutoff,
    signature: digest([
      source.root,
      stage,
      prior ? factor : 0,
      rows.map((d) => [d.id, d.rewards.length, reward(d)]),
    ]),
  }
  return { prior, status }
}
