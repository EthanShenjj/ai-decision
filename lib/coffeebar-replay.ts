import { check, example, hour, type Row } from './domain'
import { chooseWindow42 } from './timing42'
import { plan42 } from './policy42'
import { businessPlan } from './commercial-plan'
import { fixtureManual } from './baseline41'
import {
  autonomousCommercialExperiment,
  journeyCommercialExperiment,
  sequentialCommercialExperiment,
  adaptiveCommercialExperiment,
  commercialCoffeebarExperiment,
} from './coffeebar-v310'
import { learningCapacity } from './intelligent-plan'
import { capacityPlan, supplyPlan } from './exploration'
import {
  intelligentCoffeebarExperiment,
  autonomousCoffeebarExperiment,
  optimizedCoffeebarExperiment,
  coffeebarRelease,
} from './coffeebar-v310'
import { buildExperimentReport } from './experiment-report'
import { ingest, settle } from './feedback'
import { paymentReader, referencePayments } from './experiment-revenue'
import { loginReader } from './login-query'
import { finish, prepare, publish, save } from './service'
import { Store } from './store'
import { cli, taTarget, type Command } from './ta'
import { readTaFeatures } from './ta-features'
import { followupAt, read1772Reference, read1772Followup } from './ta-feature-cohort'
import { routeExperiment } from './experiment'
import { smartPlan } from './smart-planning'
import type { Binding, Model } from './domain'

// Fixed completed window, Beijing time. Reuse anonymous IDs and a stable binding.
// V3.5+ also salts by run and eligible actions, so arm counts can vary by release.
export const replayStart = Date.parse('2026-12-25T17:00:00+08:00')
const end = replayStart + 72 * hour
const checked = Date.parse('2026-12-29T00:05:00+08:00')
export type ReplayRow = { features: Row; hit: boolean }

// The disjoint later cohort has no labels. Both versions see identical
// anonymous identities and seeds and never write these previews to a store.
function scoreFollowup(b: Binding, model: Model, rows: Row[]) {
  const counts = { ai: 0, manual: 0, holdout: 0 }
  const modes = { released: 0, baseline: 0, explore: 0 }
  let confidence = 0,
    changed = 0
  for (const [i, features] of rows.entries()) {
    const decision = routeExperiment(
      b.id,
      'followup' + i,
      b.config,
      { ...features, menu_allowed: true, member_allowed: true, cart_allowed: true },
      model,
      1772 + i,
    )
    check(decision.arm, 'REPLAY_DECISION')
    counts[decision.arm]++
    if (decision.arm === 'manual') check(decision.action === 'normal', 'REPLAY_BASELINE')
    if (decision.arm === 'holdout') check(decision.action === 'no_action', 'REPLAY_HOLDOUT')
    if (decision.arm === 'ai') {
      const audit = decision.coldStart
      check(audit && audit.samples === model.n, 'REPLAY_MODEL')
      modes[audit.mode]++
      confidence += audit.adaptive?.confidence ?? 0
      if (decision.action !== audit.baseline) changed++
    }
  }
  return {
    at: followupAt,
    total: rows.length,
    ...counts,
    ...modes,
    changed,
    confidence:
      b.config.experiment?.coldStart?.adaptive && counts.ai ? confidence / counts.ai : undefined,
  }
}

export function replay1772(
  rows: ReplayRow[],
  adaptive = false,
  followup?: Row[],
  verified = false,
  uplift = false,
  confirmation = false,
  learning = false,
  optimization = false,
  autonomy = false,
  intelligence = false,
  commercial = false,
  v41 = false,
  v42 = false,
  v43 = false,
  v44 = false,
) {
  v43 ||= v44
  v42 ||= v43
  v41 ||= v42
  commercial ||= v41
  intelligence ||= commercial
  autonomy ||= intelligence
  optimization ||= autonomy
  learning ||= optimization
  confirmation ||= learning
  uplift ||= confirmation
  verified ||= uplift
  const s = new Store('simulation', ':memory:')
  try {
    const release = coffeebarRelease({
      v42,
      v43,
      v44,
      v41,
      commercial,
      intelligence,
      autonomy,
      optimization,
      learning,
      confirmation,
      uplift,
      verified,
      adaptive,
    })
    const p = release.create()
    // Project the untrained schedule independently, before the fixed-time replay.
    // The anonymous cohort has no linked contact history, labels or prior.
    const cfg = v42 ? p.experiment!.optimization!.intelligence!.program!.autopilot : undefined
    const slots42 = cfg?.hours.map((hour) => ({ hour, planned: 0 }))
    if (cfg && slots42)
      rows.forEach((_, i) => {
        const slot = chooseWindow42({
          cfg,
          now: replayStart,
          group: 'all',
          records: [],
          seed: 'B1772000000000001|profile' + i,
        })
        slots42.find((x) => x.hour === slot.hour)!.planned++
      })
    // Historical rows are simultaneous. Preserve this single reference
    // hour in memory only, without fabricating observations at other times.
    if (v42 && !v43)
      p.experiment!.optimization!.intelligence!.program!.autopilot!.hours = [
        new Date(replayStart + 8 * 3600000).getUTCHours(),
      ]
    // Only the in-memory no-send replay may represent the whole anonymous cohort at once.
    const risk = p.experiment?.optimization?.autonomy
    if (risk) {
      risk.openUsers = 10000
      risk.openCents = risk.openUsers * risk.unitCents
    }
    // The suggested allocation only plans a future conversion experiment.
    // It never alters this replay or uses the following outcome labels.
    const plan = learning && smartPlan(p.experiment!)
    p.validHours = followup || v43 ? 73 : 1
    s.put('clock', 'time', replayStart)
    const draft = save(s, p, 0)
    const binding = publish(s, p.id, draft.revision, example(p))
    // Only the in-memory fixture has a fixed binding; actual launches use a new UUID.
    const b = { ...binding, id: 'B1772000000000001' }
    s.db.prepare('UPDATE binding SET id=?,data=? WHERE id=?').run(b.id, JSON.stringify(b), binding.id)
    if (v41 && rows.length)
      fixtureManual(
        s,
        b,
        rows.map((_, i) => ({ player_key: 'profile' + i, action_id: 'normal' })),
      )
    const events = []
    const queue: { data: Parameters<typeof prepare>[2]; player: string; id: string; due: number }[] = []
    const modes = { probe: 0, fallback: 0, uplift: 0, suppress: 0 }
    const stages = { protected: 0, sampling: 0, shadow: 0, confirmed: 0 }
    const protection = { no_price: 0, no_profile: 0 }
    let baseline = 0,
      explore = 0,
      missing = 0,
      withHistory = 0,
      coverage = 0,
      planned = 0
    for (const [i, row] of rows.entries()) {
      const player = 'profile' + i
      const data = {
        params: { run_id: p.run },
        custom_params: {
          ...row.features,
          player_key: player,
          menu_allowed: true,
          member_allowed: true,
          cart_allowed: true,
        },
      }
      const job = prepare(s, b.id, data, i + 1, 'replay', false, { simulationSeed: 1772 + i })
      const deferred = v43 && job.item.error === 'V430_SCHEDULED'
      check(job.d && (!job.item.error || deferred) && job.d.eval.arm, 'REPLAY_DECISION')
      if (deferred) queue.push({ player, data, id: job.d.id, due: job.d.dispatch43!.planned })
      else finish(s, job, 'accepted')
      const e = job.d.eval
      if (e.arm === 'manual') check(e.action === 'normal', 'REPLAY_BASELINE')
      if (e.arm === 'holdout') check(e.action === 'no_action', 'REPLAY_HOLDOUT')
      if (e.coldStart?.mode === 'baseline') baseline++
      if (e.coldStart?.mode === 'explore') explore++
      if (e.coldStart?.reason === 'missing') missing++
      if (uplift && e.arm === 'ai') {
        const audit = e.conversionUplift
        check(
          audit && audit.control === null && (audit.mode === 'probe' || audit.mode === 'fallback'),
          'REPLAY_PREMATURE_RELEASE',
        )
        modes[audit.mode]++
        if (learning) {
          const state = e.adaptiveLearning
          check(
            state &&
              state.stage === 'protected' &&
              (state.reason === 'no_price' || state.reason === 'no_profile') &&
              state.probeRate === 0 &&
              state.releaseRate === 0 &&
              !state.candidate &&
              state.probability === 1 &&
              state.probabilities[e.action] === 1 &&
              audit.mode === 'fallback' &&
              e.action === audit.baseline,
            'REPLAY_UNPRICED_ACTION',
          )
          stages[state.stage]++
          protection[state.reason]++
        }
      } else if (adaptive && e.arm === 'ai') {
        const audit = e.coldStart?.adaptive
        check(audit && audit.releasePercent === 0, 'REPLAY_PREMATURE_RELEASE')
        coverage += audit.coverage
        planned += audit.explorePercent
      }
      if (Number(row.features.login_count_30d) > 0) withHistory++
      const repeat = prepare(s, b.id, data, i + 1, 'retry', false, { simulationSeed: 999 })
      check(
        repeat.d?.id === job.d.id &&
          repeat.d.eval.arm === e.arm &&
          repeat.d.eval.action === e.action &&
          (!repeat.item.error ||
            (v43 && repeat.item.error === (deferred ? 'V430_SCHEDULED' : 'V430_ALREADY_ROUTED'))),
        'REPLAY_RETRY',
      )
      // The source only supplies a binary outcome. Never infer a real send time.
      if (row.hit)
        events.push({
          event_id: 'event_' + i,
          player_key: player,
          event_name: p.event,
          occurred_at: new Date(replayStart + hour).toISOString(),
        })
    }
    // Exercise the real retry path without inventing the order of historical
    // outcomes relative to slots. The binary labels are loaded only afterwards.
    for (const [i, entry] of queue.sort((a, b) => a.due - b.due).entries()) {
      s.put('clock', 'time', entry.due)
      const job = prepare(s, b.id, entry.data, i + 1, 'queued')
      check(
        job.d?.id === entry.id &&
          job.d.at === replayStart &&
          job.d.player === entry.player &&
          job.d.attempts === 1 &&
          !job.item.error,
        'REPLAY_QUEUE',
      )
      finish(s, job, 'accepted')
      const repeat = prepare(s, b.id, entry.data, i + 1, 'duplicate')
      check(repeat.item.error === 'V430_ALREADY_ROUTED', 'REPLAY_DUPLICATE')
    }
    s.put('clock', 'time', followup ? followupAt : checked)
    const iso = (t: number) => new Date(t).toISOString()
    for (let i = 0; i < Math.max(events.length, 1); i += 5000) {
      const receipt = ingest(s, {
        source_id: p.source,
        population_id: p.population,
        batch_id: 'read_' + i,
        event_name: p.event,
        coverage_start: iso(replayStart),
        coverage_end: iso(end),
        is_complete: true,
        events: events.slice(i, i + 5000),
      })
      check(!receipt.errors.length, 'REPLAY_RECEIPT')
    }
    settle(s)
    const r = buildExperimentReport(s, b)
    const training = s.model(b.id).n
    check(
      r.ready === rows.length &&
        r.assigned === rows.length &&
        (verified ? 0 : r.arms[0].assigned) === training &&
        r.arms.reduce((n, g) => n + g.converted, 0) === events.length,
      'REPLAY_INCOMPLETE',
    )
    return {
      start: replayStart,
      end,
      ...(v43 && {
        ...(v44 && {
          sequence44: {
            maxSteps: cfg!.journey!.sequence!.maxSteps,
            verifiedMessages: 0,
            followups: 0,
            reason: 'no_message_receipts',
          },
        }),
        journey43: {
          simulation: true,
          planned: rows.length,
          manualSchedule: 'synthetic_fixed',
          hour: cfg!.hours[0],
          queued: queue.length,
          duplicateBlocked: queue.length,
          enrolled: 0,
          sent: 0,
          training: 0,
          study: false,
        },
      }),
      ...(slots42 && { slots42 }),
      ...(v41 && {
        adaptive41: {
          manual: 'synthetic_normal',
          actualImported: 0,
          rows: rows.length,
          matched: s.all('decision', b.id).filter((d) => d.eval.assignment?.manualVersion).length,
          eligibleRoutes: [...new Set(s.all('decision', b.id).map((d) => d.eval.assignment?.stratum))],
        },
      }),
      ...(commercial && {
        commercial: {
          routes: p.experiment!.optimization!.intelligence!.program!.bank,
          released: stages.confirmed,
          actualSent: 0,
        },
      }),
      assigned: r.assigned,
      ready: r.ready,
      withHistory,
      hits: events.length,
      baseline,
      explore,
      missing,
      ...(uplift && { uplift: modes }),
      ...(verified && { impact: r.impact }),
      ...(learning && {
        learning: {
          objective: p.experiment!.adaptiveLearning!.objective,
          stages,
          protection,
          training,
          shadow: stages.shadow,
          estimatedNetCents: null,
          reason:
            '缺少发送和 AI 单价，AI 组保护回退。回放没有实际触达、消息级回执及逐人账单，无法训练或估计净收益。',
          plan: plan
            ? {
                metric: 'conversion' as const,
                split: plan.split,
                total: plan.total,
                currentTotal: plan.currentTotal,
                baselinePercent: p.experiment!.verification!.baselinePercent,
                holdoutBaselinePercent: p.experiment!.confirmation!.holdoutBaselinePercent,
                targetPercent: p.experiment!.verification!.targetPercent,
              }
            : null,
        },
      }),
      ...(r.confirmation && {
        confirmation: {
          status: r.confirmation.status,
          label: r.confirmation.label,
          reasons: r.confirmation.reasons,
          plan: r.confirmation.plan,
          finance: r.confirmation.finance.status,
        },
      }),
      ...(adaptive &&
        !uplift &&
        r.arms[0].assigned > 0 && {
          coverage: coverage / r.arms[0].assigned,
          planned: planned / r.arms[0].assigned,
        }),
      arms: r.arms.map(({ arm, assigned, converted, actions }) => ({
        arm,
        assigned,
        ...(!learning && { converted }),
        actions,
      })),
      training,
      ...(r.reconciliation && {
        expected: r.reconciliation.expected,
        missingExecution: r.reconciliation.missing,
        noAction: r.reconciliation.noAction,
        validation: r.validation,
      }),
      followup: followup ? scoreFollowup(b, s.model(b.id), followup) : undefined,
    }
  } finally {
    s.db.close()
  }
}

export function pairedReplay1772(rows: ReplayRow[], adaptive = true, followup?: Row[]) {
  const before = replay1772(rows, false, followup)
  const previous = adaptive
    ? {
        baseline: before.baseline,
        explore: before.explore,
        missing: before.missing,
        followup: before.followup,
      }
    : undefined
  const after = adaptive ? replay1772(rows, true, followup) : before
  if (followup)
    check(
      before.followup?.ai === after.followup?.ai &&
        before.followup?.manual === after.followup?.manual &&
        before.followup?.holdout === after.followup?.holdout,
      'REPLAY_FOLLOWUP_CHANGED',
    )
  check(
    before.hits === after.hits &&
      before.ready === after.ready &&
      before.arms.every((arm, i) => {
        const other = after.arms[i]
        return (
          arm.arm === other.arm &&
          arm.assigned === other.assigned &&
          arm.converted === other.converted &&
          (arm.arm === 'ai' || JSON.stringify(arm.actions) === JSON.stringify(other.actions))
        )
      }),
    'REPLAY_ASSIGNMENT_CHANGED',
  )
  return { ...after, previous }
}

function intelligentReplay(n: number, payers: number) {
  const p = intelligentCoffeebarExperiment()
  const rate = n ? (100 * payers) / n : 0
  const plan = learningCapacity(p, n, rate)
  p.experiment!.optimization!.intelligence!.seedAccepted = true
  return { plan, ifApproved: learningCapacity(p, n, rate), offline: null, priorSources: 0 }
}

function feasibility(n: number, payers: number) {
  const p = optimizedCoffeebarExperiment()
  return supplyPlan(p.experiment!, p.actions.length, {
    layers: 1,
    coveragePercent: 100,
    users: n,
    ratePercent: n ? (100 * payers) / n : 0,
  })
}
export async function referenceReplay1772(
  call: Command = (args) => cli(args, 145000),
  adaptive = true,
  includeFollowup = false,
  verified = false,
  uplift = false,
  confirmation = false,
  learning = false,
  optimization = false,
  autonomy = false,
  intelligence = false,
  commercial = false,
  v41 = false,
  v42 = false,
  v43 = false,
  v44 = false,
) {
  v43 ||= v44
  v42 ||= v43
  v41 ||= v42
  commercial ||= v41
  intelligence ||= commercial
  autonomy ||= intelligence
  optimization ||= autonomy
  learning ||= optimization
  confirmation ||= learning
  uplift ||= confirmation
  verified ||= uplift
  const target = taTarget()
  check(
    target?.project === '1772' && target.host === 'https://web-ta-demo.thinkingdata.cn',
    'TA_TARGET_CHANGED',
  )
  check(Date.now() >= checked, 'TA_FEATURE_TIME')
  const cells = await read1772Reference(call)
  check(cells.reduce((total, cell) => total + cell.n, 0) <= 10000, 'TA_REFERENCE_LIMIT')
  const rows = cells.flatMap(({ n, hit, ...features }) =>
    Array.from({ length: n }, () => ({ features, hit })),
  )
  const replay = verified
    ? {
        ...replay1772(
          rows,
          true,
          undefined,
          true,
          uplift,
          confirmation,
          learning,
          optimization,
          autonomy,
          intelligence,
          commercial,
          v41,
          v42,
          v43,
          v44,
        ),
        previous: undefined,
      }
    : pairedReplay1772(rows, adaptive, includeFollowup ? await read1772Followup(call) : undefined)
  // The warehouse provides cell counts, never historical arm assignments.
  // A synthetic allocation of outcomes must not be reported as group conversions.
  const payment = uplift ? await referencePayments(call, replay.assigned, checked) : undefined
  return {
    ...replay,
    ...(payment && { payment }),
    ...(v42 &&
      payment && {
        autopilot42: plan42(
          v43
            ? v44
              ? sequentialCommercialExperiment()
              : journeyCommercialExperiment()
            : autonomousCommercialExperiment(),
          replay.assigned,
          (100 * payment.payers) / (replay.assigned || 1),
          (100 * replay.hits) / (replay.assigned || 1),
        ),
      }),
    ...(commercial &&
      payment && {
        businessPlan: businessPlan(
          v42
            ? v43
              ? v44
                ? sequentialCommercialExperiment()
                : journeyCommercialExperiment()
              : autonomousCommercialExperiment()
            : v41
              ? adaptiveCommercialExperiment()
              : commercialCoffeebarExperiment(),
          replay.assigned,
          (100 * payment.payers) / (replay.assigned || 1),
        ),
      }),
    ...(intelligence && payment && { intelligence: intelligentReplay(replay.assigned, payment.payers) }),
    ...(optimization && payment && { supply: feasibility(replay.assigned, payment.payers) }),
    ...(autonomy &&
      payment && {
        capacity: capacityPlan(autonomousCoffeebarExperiment(), replay.assigned, payment.payers),
      }),
    arms: replay.arms.map(({ arm, assigned, actions }) => ({ arm, assigned, actions })),
  }
}

export async function demoReplay1772(
  call: Command = (args) => cli(args, 145000),
  adaptive = true,
  verified = false,
  uplift = false,
  confirmation = false,
  learning = false,
  optimization = false,
  autonomy = false,
  intelligence = false,
  commercial = false,
  v41 = false,
  v42 = false,
  v43 = false,
  v44 = false,
) {
  v43 ||= v44
  v42 ||= v43
  v41 ||= v42
  commercial ||= v41
  intelligence ||= commercial
  autonomy ||= intelligence
  optimization ||= autonomy
  learning ||= optimization
  confirmation ||= learning
  uplift ||= confirmation
  verified ||= uplift
  const target = taTarget()
  check(
    target?.project === '1772' &&
      target.host === 'https://web-ta-demo.thinkingdata.cn' &&
      target.accounts.size === 10 &&
      [...target.accounts].every((id) => id.startsWith('demo-')),
    'TA_TARGET_CHANGED',
  )
  check(Date.now() >= checked, 'TA_FEATURE_TIME')
  const players = [...target.accounts].sort()
  const features = await readTaFeatures(target.accounts, call, { players, asOf: replayStart })
  const outcomes = await loginReader(call)(
    players.map((player, i) => ({ id: 'D' + i, player, at: replayStart, end })),
    checked,
  )
  const rows = players.map((id, i) => {
    const hit = outcomes.get('D' + i)
    check(hit && hit.latest != null && hit.latest >= end, 'LOGIN_QUERY_INCOMPLETE')
    return { features: features.get(id)!.values, hit: hit.first !== null }
  })
  const replay = verified
    ? replay1772(
        rows,
        true,
        undefined,
        true,
        uplift,
        confirmation,
        learning,
        optimization,
        autonomy,
        intelligence,
        commercial,
        v41,
        v42,
        v43,
        v44,
      )
    : pairedReplay1772(rows, adaptive)
  if (!uplift) return replay
  const results = await paymentReader(call)(
    players.map((player, i) => ({ id: 'D' + i, player, at: replayStart, end })),
    checked,
  )
  const payment = { orders: 0, payers: 0, revenueCents: 0 }
  for (const { orders, cents } of results.values()) {
    if (orders) payment.payers++
    payment.orders += orders
    payment.revenueCents += cents
  }
  return {
    ...replay,
    ...(commercial && {
      businessPlan: businessPlan(
        v42
          ? v43
            ? v44
              ? sequentialCommercialExperiment()
              : journeyCommercialExperiment()
            : autonomousCommercialExperiment()
          : v41
            ? adaptiveCommercialExperiment()
            : commercialCoffeebarExperiment(),
        replay.assigned,
        (100 * payment.payers) / (replay.assigned || 1),
      ),
    }),
    ...(intelligence && { intelligence: intelligentReplay(replay.assigned, payment.payers) }),
    ...(optimization && { supply: feasibility(replay.assigned, payment.payers) }),
    ...(autonomy && {
      capacity: capacityPlan(autonomousCoffeebarExperiment(), replay.assigned, payment.payers),
    }),
    payment,
    ...(v42 &&
      payment && {
        autopilot42: plan42(
          v43
            ? v44
              ? sequentialCommercialExperiment()
              : journeyCommercialExperiment()
            : autonomousCommercialExperiment(),
          replay.assigned,
          (100 * payment.payers) / (replay.assigned || 1),
          (100 * replay.hits) / (replay.assigned || 1),
        ),
      }),
    arms: replay.arms.map(({ arm, assigned, actions }) => ({ arm, assigned, actions })),
  }
}
