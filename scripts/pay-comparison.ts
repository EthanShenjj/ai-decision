// One serial worker, paired seeds. stdout is a recoverable JSONL file.
// A short CPU-time budget keeps even single-core machines responsive.
import assert from 'node:assert/strict'
import previous from '../docs/learning-v203.json'
import { trial, type Scenario } from './pay-trial'

export const scenarios = {
  stable: previous.results.stable,
  drop: previous.results.drop,
}
// A fraction of a single logical core, independent of machine size.
export const budget = 0.1
const sleeper = new Int32Array(new SharedArrayBuffer(4))
const started = performance.now()
const initial = process.cpuUsage()
export function pace() {
  const { user, system } = process.cpuUsage(initial)
  const cpuMs = (user + system) / 1000
  const delay = cpuMs / budget - (performance.now() - started)
  if (delay > 0) Atomics.wait(sleeper, 0, 0, delay)
  const elapsedMs = performance.now() - started
  return { cpuMs, elapsedMs, cpuCores: cpuMs / elapsedMs }
}

export type Name = keyof typeof scenarios
export const ceiling = 2000
export type RecoveryDay = { count: number; savedCents: number; margin: number }
export function run(
  name: Name,
  seed: number,
  adaptive: boolean,
  fastCorrection = false,
  recovery?: RecoveryDay[],
  control?: RecoveryDay[],
  recent?: RecoveryDay[],
  reuseDailyPlans = false,
) {
  const source = scenarios[name]
  const s: Scenario = {
    ...source,
    fastCorrection,
    trimAfterRecovery: !!recovery,
    controlLoss: !!control,
    useRecentCost: !!recent,
    reuseDailyPlans,
    costs: source.costs as Scenario['costs'],
    guard: {
      ...source.guard,
      maxCorrectionLossBps: ceiling,
      ...(adaptive && { adaptiveCorrectionLimit: true }),
    },
    shock: 'shockIndex' in source ? source.shockIndex : undefined,
  }
  const limits = Array.from({ length: s.days }, () => ({
    count: 0,
    shocks: 0,
    sumBps: 0,
    atCeiling: 0,
    reduced: 0,
    belowFloor: 0,
    costCents: 0,
    positiveBaseCents: 0,
    peakLoss: 0,
  }))
  let events = 0
  const { trace, metrics } = trial(s, true, seed, (plan, d) => {
    if (++events % 128 === 0) pace()
    if (!plan?.correction) return
    const limit = plan.lossLimit
    assert.ok(limit && !!limit.adaptive === adaptive)
    const bps = limit.maxLossBps
    assert.ok(Number.isInteger(bps) && bps >= 0 && bps <= ceiling)
    assert.equal(adaptive ? limit.adaptive?.ceilingBps : bps, ceiling)
    const base = Math.max(0, limit.baselineNetCents)
    const cost = Math.max(0, limit.baselineNetCents - limit.planNetCents)
    assert.ok(cost <= (base * bps) / 10000 + 1e-7)
    const m = limits[d]
    m.count++
    if (limit.adaptive?.shock) {
      assert.ok(fastCorrection && bps === ceiling && limit.adaptive.headroom > 0)
      m.shocks++
    }
    const saving = limit.adaptive?.saving
    if (saving) {
      assert.ok(recovery && !limit.adaptive?.shock)
      const before = saving.beforeNetCents
      assert.ok(before < limit.planNetCents && limit.planNetCents >= limit.minimumNetCents - 1e-7)
      const budget = plan.correction.recovery!
      const next = limit.adaptive?.control
      const short = limit.adaptive?.recentSaving
      const weeklyRate = short?.beforeRate ?? plan.planRate
      const weeklyNet = short?.beforeNetCents ?? limit.planNetCents
      const rate = next?.beforeRate ?? weeklyRate
      const revenue = next?.beforeNetCents ?? weeklyNet
      if (revenue > before) {
        assert.ok(rate + 1e-10 >= plan.floorRate + Math.max(plan.reserve, budget.dailyReserve))
        assert.ok(saving.beforeRate - rate <= Math.min(plan.correction.extra, 0.005) + 1e-10)
        recovery[d].count++
        recovery[d].savedCents += revenue - before
        recovery[d].margin += saving.beforeRate - rate
      }
      if (next || short) {
        assert.ok(plan.planRate + 1e-10 >= plan.floorRate + plan.reserve)
        assert.ok(saving.beforeRate - plan.planRate <= budget.allowance + 1e-10)
      }
      if (next) {
        assert.ok(control && next.lossRate > next.targetRate && revenue < weeklyNet)
        assert.ok(rate - weeklyRate <= next.credit + 1e-10)
        control[d].count++
        control[d].savedCents += weeklyNet - revenue
        control[d].margin += rate - weeklyRate
      }
      if (short) {
        assert.ok(recent && short.lossRate > short.targetRate && weeklyNet < limit.planNetCents)
        assert.ok(weeklyNet < base * (1 - short.targetRate))
        assert.ok(rate - plan.planRate <= short.credit + 1e-10)
        recent[d].count++
        recent[d].savedCents += limit.planNetCents - weeklyNet
        recent[d].margin += weeklyRate - plan.planRate
      }
    }
    m.sumBps += bps
    if (bps === ceiling) m.atCeiling++
    if (limit.status === 'reduced') {
      m.reduced++
      if (plan.infeasible && limit.requestedRate + 1e-12 >= plan.floorRate) m.belowFloor++
    }
    m.costCents += cost
    m.positiveBaseCents += base
    if (base) m.peakLoss = Math.max(m.peakLoss, cost / base)
  })
  assert.equal(events, s.days * s.daily)
  const period = trace.slice(s.shock ?? 0)
  const elapsed = period.findIndex((r, i) => i > 0 && r.pass && period[i - 1].pass)
  return {
    metrics,
    elapsed,
    missed: !period[0].pass,
    daily: trace.map(({ paid, pass, net, sms, active }, d) => ({
      paid,
      pass,
      net,
      sms,
      active,
      ...limits[d],
    })),
  }
}
