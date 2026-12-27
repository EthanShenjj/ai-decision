import {
  actionIds,
  expectedNet,
  individualPolicy,
  personal,
  simulator,
  type CoffeeScenario,
} from './coffeebar-simulation'
import { choose, fitModel, random, transform, type Observation } from './engine'
import { refreshRapid } from './uplift'
import { check, day, revenueReward, schema, type Evaluation, type SegmentGate } from './domain'
import { coverage } from './segment-gate'

export const scenarios = ['mixed', 'heterogeneous', 'base', 'weak', 'higher', 'lower', 'fade'] as const
export type Scenario = (typeof scenarios)[number]
export const labels: Record<Scenario, string> = {
  mixed: '混合差异',
  heterogeneous: '明显差异',
  base: '原始场景',
  weak: '弱差异',
  higher: '短信授权者自然购买率偏高',
  lower: '短信授权者自然购买率偏低',
  fade: '中途差异消失',
}
export const design = { warm: 40000, batch: 5000, periods: 8, paths: 12, seed: 213000000 }
export const fastScenarios = [...scenarios, 'return'] as const
export type FastScenario = (typeof fastScenarios)[number]
export const fastLabels = { ...labels, return: '差异消失后恢复' }
// Each unit is 15 days. Keep 5,000 monthly decisions and identical monthly
// member streams, including the original month 5 shock.
export const fastDesign = { ...design, seed: 317000000, batch: 2500, periods: 24 }
export const memoryDesign = { ...fastDesign, seed: 682000000 }
export const guardDesign = { ...fastDesign, seed: 913000000 }
export const guardScenarios = [...fastScenarios, 'shock'] as const
export const guardPairs = ['base', 'fade', 'return', 'shock'] as const
export type GuardScenario = (typeof guardScenarios)[number]
export const guardLabels = { ...fastLabels, shock: '渠道响应突降' }
export const resilienceDesign = { ...fastDesign, seed: 1249000000 }
export const swiftDesign = { ...fastDesign, seed: 1583000000 }
export const resilienceLabels = { ...guardLabels, rebound: '渠道突降后恢复' }
export type ResilienceScenario = keyof typeof resilienceLabels
export const resilienceScenarios = Object.keys(resilienceLabels) as ResilienceScenario[]
export const resiliencePairs = ['mixed', 'base', 'higher', 'fade', 'return', 'shock', 'rebound'] as const
export type Parameters = typeof design
const prior = individualPolicy(1000, true)
const policy = schema.parse({
  ...prior,
  revenue: { ...prior.revenue, uplift: { ...prior.revenue!.uplift, recover: true } },
})
const continualPolicy = schema.parse({
  ...policy,
  revenue: { ...policy.revenue, uplift: { ...policy.revenue!.uplift, continual: true } },
})
const rapidPolicy = schema.parse({
  ...continualPolicy,
  revenue: { ...continualPolicy.revenue, uplift: { ...continualPolicy.revenue!.uplift, rapid: true } },
})
const memoryPolicy = schema.parse({
  ...rapidPolicy,
  revenue: { ...rapidPolicy.revenue, uplift: { ...rapidPolicy.revenue!.uplift, memory: true } },
})
const guardPolicy = schema.parse({
  ...memoryPolicy,
  revenue: { ...memoryPolicy.revenue, uplift: { ...memoryPolicy.revenue!.uplift, actionGuard: true } },
})
const resiliencePolicy = schema.parse({
  ...guardPolicy,
  revenue: { ...guardPolicy.revenue, uplift: { ...guardPolicy.revenue!.uplift, resilience: true } },
})
const swiftPolicy = schema.parse({
  ...resiliencePolicy,
  revenue: { ...resiliencePolicy.revenue, uplift: { ...resiliencePolicy.revenue!.uplift, swift: true } },
})
const full = individualPolicy(0, false)
const group = schema.parse({
  ...personal,
  revenue: { ...personal.revenue, uplift: { minSamples: 100, adaptive: true, exploreBps: 0 } },
})

function stagePolicy(cells = new Map<string, { n: number; net: number }>()) {
  function observe(segment: string, action: string, value: number) {
    const key = segment + '/' + action
    const s = cells.get(key) ?? { n: 0, net: 0 }
    s.n++
    s.net += value
    cells.set(key, s)
  }
  function best(segment: string, ids: string[]) {
    let best = 'no_action',
      v = -Infinity
    for (const id of ids) {
      const s = cells.get(segment + '/' + id)
      if (s && s.net / s.n > v) {
        v = s.net / s.n
        best = id
      }
    }
    return best
  }
  return { observe, best, cells }
}

type Outcome = { gross: number; cost: number; giftCents: number }
function logged(
  features: Observation['features'],
  fold: boolean,
  uplift: NonNullable<Evaluation['uplift']>,
  paid: Outcome,
  at?: number,
): Observation {
  const { action, candidates, probability, exploring, actualExploreRate, explorationShares } = uplift
  return {
    ...(at != null && { at }),
    features,
    fold,
    action,
    value: revenueReward(paid.gross, policy.revenue!.capCents),
    paidCosts: { giftCents: paid.giftCents },
    uplift: {
      action,
      candidates,
      probability,
      exploring,
      actualExploreRate,
      explorationShares,
      ...(uplift.tracking && { tracking: uplift.tracking }),
      ...(uplift.audit && { audit: uplift.audit }),
      ...(uplift.contest && { contest: uplift.contest }),
      ...(uplift.guard && { guard: uplift.guard }),
    },
  }
}

export type GuardCounters = {
  pendingSwitches?: number
  pendingLoss?: number
  maxPendingLoss?: number
  checks?: Record<
    string,
    { n: number; raw: number; calibrated: number; regular: number; reviewed: number }
  >
  reviewed?: number
  reviewMass?: number
  reviewCost?: number
  targetCost?: number
  assigned: Record<string, number>
  switched: { margin: number; decay: number; stop: number }
  targeted: number
  targetMass: number
  expensive: number
  cost: number
  delta: number
  fixedDelta: number
  expectedSwitch: number
  giftVsCheaper: number
  giftVsCheaperDelta: number
}
type Opportunity = {
  guard?: GuardCounters
  on: boolean
  before: boolean
  benefit: number
  changed: number
  eligible: number
  monitor?: SegmentGate['monitor']
  auditN?: number
  probes?: number
  fallbackChanges?: number
  contests?: number
  currentDraws?: number
  historyDraws?: number
  reviewCost?: number
  reviewDraws?: number
}
export type Period = {
  anchorN?: number
  shadow?: number
  expectedExplorationCost?: number
  greedy?: number
  ai: number
  stage: number
  fixedStage: number
  fixedAI: number
  oldGate: number
  all: number
  expectedAI: number
  expectedStage: number
  trained: number
  feedback: number
  explored: number
  marketing: number
  feedbackWeight: number
  stageChanges: number
  policyChanges: number
  groups: Record<string, Opportunity>
}
export type Trajectory = { seed: number; months: Period[] }
export type Study = { config: Parameters; runs: Record<Scenario, Trajectory[]> }
export type FastStudy = { config: Parameters; runs: Record<FastScenario, Trajectory[]> }
export type MemoryStudy = FastStudy & { prior: Record<'fade' | 'return', Trajectory[]> }
export type GuardStudy = {
  config: Parameters
  runs: Record<GuardScenario, Trajectory[]>
  prior: Record<(typeof guardPairs)[number], Trajectory[]>
}
export type ResilienceStudy = {
  config: Parameters
  runs: Record<ResilienceScenario, Trajectory[]>
  prior: Record<(typeof resiliencePairs)[number], Trajectory[]>
}
// Immutable logs and model snapshots shared only by exactly matched scenarios.
type Fitted = ReturnType<typeof fitModel>
export type Branch = {
  seed: number
  experiment: 'guard' | 'resilience' | 'swift'
  next: number
  source: ResilienceScenario
  logs: Observation[]
  live: ReturnType<typeof stagePolicy>['cells']
  fixed: ReturnType<typeof stagePolicy>['cells']
  frozen: Fitted
  anchor: Fitted
  anchorN: number
  latest: Fitted
}
type Member = ReturnType<ReturnType<typeof simulator>['member']>
const candidates = (m: Member) =>
  actionIds.filter((id, i) => {
    const condition = personal.actions[i].condition
    return !condition || !!m.features[condition as keyof Member['features']]
  })
const schedule = (
  scenario: ResilienceScenario,
  period: number,
  total: number,
  rapid: boolean,
): CoffeeScenario =>
  scenario === 'shock' || scenario === 'rebound'
    ? 'base'
    : scenario === 'return'
      ? period < 8 || period >= 16
        ? 'mixed'
        : 'base'
      : scenario === 'fade'
        ? period < (rapid ? 8 : total / 2)
          ? 'mixed'
          : 'base'
        : scenario

// One path has its own history, initial model and ordered settlement windows.
// Periods never supply independent replicates to the uncertainty calculation.
export function* months(
  scenario: ResilienceScenario,
  seed: number,
  config: Parameters = design,
  continual = false,
  rapid = false,
  experiment?: 'memory' | 'paired' | 'guard' | 'guardBaseline' | 'resilience' | 'swift',
  trace?: (
    period: number,
    segment: string,
    action: string,
    stage: string,
    net: number,
    expected: number,
  ) => void,
  branch?: { from?: Branch; save?: (state: Branch) => void },
): Generator<Period> {
  check((!rapid || continual) && (scenario !== 'return' || rapid), 'INVALID_SCHEDULE')
  const resilient = experiment === 'resilience' || experiment === 'swift'
  const auditGuard = experiment === 'guard' || experiment === 'guardBaseline' || resilient
  const memory = experiment === 'memory' || auditGuard
  check(!experiment || rapid, 'INVALID_SCHEDULE')
  check((scenario !== 'shock' && scenario !== 'rebound') || auditGuard, 'INVALID_SCHEDULE')
  const active =
    experiment === 'swift'
      ? swiftPolicy
      : resilient
        ? resiliencePolicy
        : experiment === 'guard'
          ? guardPolicy
          : memory
            ? memoryPolicy
            : rapid
              ? rapidPolicy
              : continual
                ? continualPolicy
                : policy
  // Extra stress test only. Never put the shock flag or time into the features.
  function ratesAt(env: ReturnType<typeof simulator>, m: Member, t: number) {
    const rate = env.ratesFor(m.segment, m.features.sms_allowed, m.behavior)
    if (scenario !== 'shock' && scenario !== 'rebound') return rate
    const down = t >= 8 && (scenario === 'shock' || t < 16)
    return (action: string) => {
      if (action === 'gift' && ['basket', 'near'].includes(m.segment.id)) return down ? 0.1 : 0.5
      if (action === 'menu' && m.segment.id === 'first' && down) return 0.03
      return rate(action)
    }
  }
  const start = branch?.from
  if (start)
    check(
      start.seed === seed &&
        experiment === start.experiment &&
        ((scenario === 'fade' && start.source === 'mixed' && start.next === 8) ||
          (scenario === 'return' && start.source === 'fade' && start.next === 16) ||
          (scenario === 'rebound' && start.source === 'shock' && start.next === 16)),
      'INVALID_SCHEDULE',
    )
  const liveStage = stagePolicy(start && structuredClone(start.live)),
    fixedStage = stagePolicy(start && structuredClone(start.fixed))
  const logs: Observation[] = start?.logs.slice() ?? []
  const folds = random(seed + 4)
  for (let i = 0; i < logs.length; i++) folds()
  const initial = simulator(seed, schedule(scenario, 0, config.periods, rapid))
  for (let i = 0; !start && i < config.warm; i++) {
    const m = initial.member()
    const ids = candidates(m)
    const action = ids[Math.floor(random(m.draw)() * ids.length)]
    const rates = ratesAt(initial, m, -1)
    const out = initial.outcome(m.segment, rates)(action)
    if (ids.length === 1) continue
    for (const stage of [liveStage, fixedStage]) stage.observe(m.segment.id, action, out.net)
    logs.push(
      logged(
        { ...m.features, ...m.behavior },
        folds() < 0.5,
        { action, probability: 1 / ids.length, exploring: true, candidates: ids },
        out,
        continual ? 0 : undefined,
      ),
    )
  }
  let frozen = start?.frozen
  let anchor = start?.anchor
  let latest = start?.latest
  let anchorN = start?.anchorN ?? 0
  const stageFeedback: [string, string, number][] = []
  let phase = initial
  for (let t = start?.next ?? 0; t < config.periods; t++) {
    const month = rapid ? Math.floor(t / 2) : t
    if (!rapid || t % 2 === 0)
      phase = simulator(seed + 100 * (month + 1), schedule(scenario, t, config.periods, rapid))
    // Refit the expensive causal baseline quarterly; re-evaluate all recent
    // settled evidence every half-month, without touching the frozen model.
    if (!rapid || !anchor || t % 6 === 0) {
      anchor = fitModel(
        active,
        logs,
        [],
        memory
          ? { version: 'Q' + (1 + t / 6), previous: (resilient ? latest : anchor)?.uplift }
          : undefined,
      )
      anchorN = logs.length
    }
    const trained =
      rapid && t % 6 !== 0
        ? {
            ...anchor,
            uplift: refreshRapid(
              active,
              (resilient && latest ? latest : anchor).uplift!,
              logs.slice(-config.batch * (resilient ? 12 : memory ? 6 : 5)),
              (r) => transform(active, r).features,
            ),
          }
        : anchor
    frozen ??= trained
    latest = trained
    const snapshot = { ...trained, id: 'live' }
    const fixed = { ...frozen, id: 'frozen' }
    const row: Period = {
      ...(rapid && { anchorN }),
      ...(continual && { shadow: 0, expectedExplorationCost: 0, greedy: 0 }),
      ai: 0,
      stage: 0,
      fixedStage: 0,
      fixedAI: 0,
      oldGate: 0,
      all: 0,
      expectedAI: 0,
      expectedStage: 0,
      trained: logs.length,
      feedback: 0,
      explored: 0,
      marketing: 0,
      feedbackWeight: 0,
      stageChanges: 0,
      policyChanges: 0,
      groups: {},
    }
    const pending: Observation[] = []
    const cache = new Map<string, { stage: string; fixed: string; baseline: string }>()
    for (let i = 0; i < config.batch; i++) {
      const m = phase.member()
      const { segment, features, behavior, draw } = m
      const input = { ...features, ...behavior }
      const decision = choose(active, input, snapshot, draw)
      const a = decision.uplift
      const ids = a?.candidates ?? ['no_action']
      const key = segment.id + '/' + ids.join('/')
      let choices = cache.get(key)
      if (!choices) {
        choices = {
          stage: liveStage.best(segment.id, ids),
          fixed: fixedStage.best(segment.id, ids),
          baseline: auditGuard ? 'no_action' : choose(group, features, snapshot, draw).action,
        }
        cache.set(key, choices)
      }
      const fallback = a?.segmentGate?.monitor?.status === 'fallback'
      // The remembered coefficients and the fitted candidate may disagree.
      // Use the actual pre-draw recommendations in the assignment audit.
      const recommended = decision.scores[0].draw > 1e-12 ? decision.scores[0].id : 'no_action'
      const usingPersonal = auditGuard || (memory && (fallback || a?.segmentGate?.enabled))
      const always = usingPersonal
        ? (a?.audit?.personal ?? recommended)
        : a
          ? choose(full, input, snapshot, draw).action
          : 'no_action'
      const protectedAction = usingPersonal ? (a?.audit?.baseline ?? recommended) : choices.baseline
      // Same coefficients, without the live pause and extra audit draws.
      // This diagnostic does not have its own feedback loop.
      const shadow = auditGuard
        ? (a?.guard?.original ?? recommended)
        : continual && a && (fallback || a.audit)
          ? choose(policy, input, snapshot, draw).action
          : decision.action
      const previous =
        !auditGuard && a?.segmentGate?.recovered ? choose(prior, input, snapshot, draw).action : shadow
      const fixedAI =
        !a || (!experiment && t === 0)
          ? decision.action
          : choose(auditGuard ? active : rapid ? rapidPolicy : active, input, fixed, draw).action
      const greedy = a?.segmentGate?.enabled ? always : protectedAction
      // Reveal outcomes only after every action has been chosen.
      const rates = ratesAt(phase, m, t)
      const settle = phase.outcome(segment, rates)
      const own = settle(decision.action),
        control = settle(choices.stage)
      row.ai += own.net
      row.stage += control.net
      row.fixedStage += settle(choices.fixed).net
      const frozenNet = settle(fixedAI).net
      row.fixedAI += frozenNet
      row.oldGate += settle(previous).net
      row.all += settle(always).net
      if (continual) {
        row.shadow! += settle(shadow).net
        row.greedy! += settle(greedy).net
      }
      if (!a) continue
      check(
        a.candidates.includes(decision.action) && a.candidates.includes(choices.stage),
        'ACTION_INELIGIBLE',
      )
      const mean = (100 * segment.tickets.reduce((a, b) => a + b, 0)) / segment.tickets.length
      const expected = (id: string) => expectedNet(mean, id, rates(id))
      // Optional post-settlement diagnostics only. Pass no live model data.
      trace?.(
        t,
        segment.name,
        decision.action,
        choices.stage,
        own.net - control.net,
        expected(decision.action) - expected(choices.stage),
      )
      // Simulator truth has no path to the model, the logs or the stage lookup.
      const gate = a.segmentGate!
      const d = (row.groups[segment.name] ??= {
        ...(auditGuard && {
          guard: {
            assigned: {},
            switched: { margin: 0, decay: 0, stop: 0 },
            targeted: 0,
            targetMass: 0,
            expensive: 0,
            cost: 0,
            delta: 0,
            fixedDelta: 0,
            expectedSwitch: 0,
            giftVsCheaper: 0,
            giftVsCheaperDelta: 0,
          },
        }),
        ...(experiment && {
          contests: 0,
          currentDraws: 0,
          historyDraws: 0,
          reviewCost: 0,
          reviewDraws: 0,
        }),
        ...(continual && { monitor: gate.monitor, auditN: 0, probes: 0, fallbackChanges: 0 }),
        on: gate.enabled,
        before: gate.enabled && !gate.recovered,
        benefit: 0,
        changed: 0,
        eligible: 0,
      })
      if (auditGuard) {
        const g = d.guard!
        const log = a.guard
        check(experiment === 'guardBaseline' || log?.recommended === recommended, 'GUARD_RANK_MISMATCH')
        g.assigned[a.action] = (g.assigned[a.action] ?? 0) + 1
        if (log && log.reason !== 'none') {
          g.switched[log.reason]++
          g.expectedSwitch += expected(log.recommended) - expected(log.original)
          if (log.pendingLossCents != null) {
            check(log.pendingLossCents <= log.lossLimitCents! + 1e-7, 'PENDING_LOSS_LIMIT')
            g.pendingSwitches = (g.pendingSwitches ?? 0) + 1
            g.pendingLoss = (g.pendingLoss ?? 0) + log.pendingLossCents
            g.maxPendingLoss = Math.max(g.maxPendingLoss ?? 0, log.pendingLossCents)
          }
        }
        g.targeted += Number(!!log?.targeted)
        if (resilient || experiment === 'guard') {
          g.targetCost =
            (g.targetCost ?? 0) + (log?.targeted ? expected(greedy) - expected(a.action) : 0)
          if (resilient) {
            // Pre-draw predictions are scored against this batch only after settlement.
            const checks = (g.checks ??= {})
            const cell = (checks[a.action] ??= { n: 0, raw: 0, calibrated: 0, regular: 0, reviewed: 0 })
            cell.regular += Number(!a.exploring)
            cell.reviewed += Number(!!log?.reviewed)
            if (log?.forecastCents != null && log.calibratedForecastCents != null) {
              cell.n++
              cell.raw += own.net - log.forecastCents
              cell.calibrated += own.net - log.calibratedForecastCents
            }
            g.reviewed = (g.reviewed ?? 0) + Number(!!log?.reviewed)
            g.reviewMass = (g.reviewMass ?? 0) + (log?.reviewRate ?? 0)
            g.reviewCost =
              (g.reviewCost ?? 0) + (log?.reviewed ? expected(greedy) - expected(a.action) : 0)
            check(
              (log?.reviewRate ?? 0) + (log?.targetRate ?? 0) <= (a.actualExploreRate ?? 0) + 1e-9 &&
                (a.actualExploreRate ?? 0) <= 0.10000001 &&
                !(log?.targeted && log.reviewed),
              'EXPLORATION_LIMIT',
            )
          }
        }
        g.targetMass += log?.targetRate ?? 0
        g.expensive += Number(a.action === 'gift')
        g.cost += own.cost
        g.delta += own.net - control.net
        g.fixedDelta += own.net - frozenNet
        if (a.action === 'gift' && choices.stage !== 'gift') {
          g.giftVsCheaper++
          g.giftVsCheaperDelta += own.net - control.net
        }
      }
      if (experiment) {
        if (a.contest) {
          d.contests!++
          d.currentDraws! += Number(a.contest.current === decision.action)
          d.historyDraws! += Number(a.contest.history === decision.action)
        }
        if (fallback) {
          d.reviewDraws! += Number(a.exploring)
          d.reviewCost! += expected(greedy) - expected(decision.action)
        }
      }
      if (continual) {
        d.auditN! += Number(!!a.audit)
        d.probes! += Number(!!a.audit?.probe)
        d.fallbackChanges! += Number(fallback && decision.action !== shadow)
        row.expectedExplorationCost! += expected(greedy) - expected(decision.action)
      }
      d.eligible++
      d.benefit += expected(always) - expected(protectedAction)
      d.changed += Number(always !== protectedAction)
      row.expectedAI += expected(decision.action)
      row.expectedStage += expected(choices.stage)
      row.explored += Number(a.exploring)
      row.feedbackWeight += coverage(a)
      row.stageChanges += Number(choices.stage !== choices.fixed)
      row.policyChanges += Number(decision.action !== fixedAI)
      row.marketing += own.cost
      pending.push(
        logged(input, folds() < 0.5, a, own, continual ? (t + 1) * (rapid ? 15 : 30) * day : undefined),
      )
      stageFeedback.push([segment.id, choices.stage, control.net])
    }
    // Every period spans 15 or 30 days. The 72-hour outcome window has fully closed
    // before the next fit; the two rolling arms see only their own assignments.
    row.feedback = pending.length
    logs.push(...pending)
    if (!rapid || t % 2 === 1) {
      for (const [stage, action, value] of stageFeedback) liveStage.observe(stage, action, value)
      stageFeedback.length = 0
    }
    if (
      branch?.save &&
      (experiment === 'guard' || experiment === 'resilience' || experiment === 'swift') &&
      ((scenario === 'mixed' && t === 7) || ((scenario === 'fade' || scenario === 'shock') && t === 15))
    ) {
      branch.save({
        seed,
        source: scenario,
        experiment,
        next: t + 1,
        logs: logs.slice(),
        live: structuredClone(liveStage.cells),
        fixed: structuredClone(fixedStage.cells),
        anchor,
        anchorN,
        latest,
        frozen,
      })
    }
    yield row
  }
}
