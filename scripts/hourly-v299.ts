import assert from 'node:assert/strict'
import {
  day,
  hour,
  schema,
  v295Defaults,
  v299Defaults,
  type Decision,
  type Evaluation,
  type Policy,
} from '../lib/domain'
import { random } from '../lib/engine'
import { hourlyProtection } from '../lib/hourly-signal-v270'
import type { HourlyProtection } from '../lib/hourly-v270'
import { pace } from './pay-comparison'
import { causalReplay, floor, ledger, policies, population, recoveryDaily, start } from './value-trial'

type Scene = 'failure' | 'payment' | 'stable' | 'missing' | 'delay'
type Hour = { sms: number; paid: number; net: number; alarms: number; n: number }

// Each batch is released on the hour. Expose exactly one hour of events
// when its coverage closes. Later purchases affect only the business ledger.
function evidence(
  id: string,
  at: number,
  e: Evaluation,
  early: number,
  failed: boolean,
  missing: boolean,
): Decision {
  const end = at + day
  const d: Decision = {
    id,
    player: id,
    binding: 'trial',
    at,
    end,
    eval: e,
    route: e.action,
    attempts: 1,
    write: 'accepted',
    gaps: [[at, end]],
    rewards: [],
  }
  if (missing) return d
  if (failed) {
    d.delivery = 'failed'
    d.executions = [{ delivery: 'failed', at, received: at + hour }]
    return d
  }
  d.gaps = [[at + hour, end]]
  d.revenue = { amountCents: early, eventIds: early ? [id] : [] }
  if (early) {
    d.eventAt = at + hour / 2
    d.eventReceived = at + hour
  }
  return d
}

function policy(candidate: boolean) {
  const p = policies('restore').v250
  p.revenue!.uplift!.v250 = candidate ? v299Defaults : v295Defaults
  return schema.parse(p)
}

function prepare(p: Policy, seed: number) {
  const next = population('restore', seed + 10, p)
  const pick = random(seed + 12),
    timing = random(seed + 13)
  const log = ledger(p, 'v250')
  const rows: Decision[] = []
  const at = start - 3 * day
  for (let i = 0; i < 3600; i++) {
    const m = next(-1)
    const action = m.ids[Math.floor(pick() * m.ids.length)]
    const uplift = {
      action,
      candidates: m.ids,
      probability: 1 / m.ids.length,
      actualExploreRate: 1,
      exploring: true,
    }
    log.record(m, action, at, uplift)
    const e = { action, uplift, scores: [], excluded: {}, x: [], features: m.features, model: 'warm' }
    rows.push(evidence('warm' + i, at, e, timing() < 0.72 ? m.facts[action].gross : 0, false, false))
    if (i % 128 === 0) pace()
  }
  const model = log.model(start)
  pace()
  return { p, rows, model }
}

function replay(history: ReturnType<typeof prepare>, scene: Scene, seed: number, daily: number) {
  const { p, model } = history
  const next = population('restore', seed, p)
  const timing = random(seed + 2)
  const rows: Decision[] = []
  const hours: Hour[] = []
  let firstWindow: number | null = null
  let hourly: HourlyProtection | undefined
  // No 24-hour sample matures within this first-day trace. The existing
  // daily learner is frozen equally on both sides, only early evidence moves.
  for (let h = 0; h < 24; h++) {
    const at = start + h * hour
    hourly = hourlyProtection(p, [history, { rows }], at, hourly)
    if (hourly?.sms && firstWindow == null) firstWindow = hourly.sms.hours ?? 1
    const decide = causalReplay(p, { ...model, hourly }, at)
    const stat = { sms: 0, paid: 0, net: 0, alarms: 0, n: 0 }
    const end = Math.floor(((h + 1) * daily) / 24)
    for (let i = Math.floor((h * daily) / 24); i < end; i++) {
      const person = next(scene === 'payment' || scene === 'missing' ? 6 : -1)
      const e = decide(person, i % 128 === 0)
      const sms = e.action === 'sms'
      const failed = sms && scene === 'failure'
      // Failed sends are not charged. Retain organic payment and net
      // in the business ledger, never attribute them to failed contacts.
      const fact = person.facts[failed ? 'no_action' : e.action]
      // Delay only changes when payments become visible. Neither potential
      // orders nor the day-end ledger change before the policy intervenes.
      const observed = scene === 'delay' && h < 3 ? 0.5 : 0.72
      const early = timing() < observed ? fact.gross : 0
      rows.push(evidence(String(i), at, e, early, failed, scene === 'missing'))
      stat.n++
      stat.sms += Number(sms)
      stat.paid += Number(fact.gross > 0)
      stat.net += fact.net
      stat.alarms += Number(!!e.uplift?.v250?.hourly?.length)
      if (e.uplift?.v250?.hourly?.includes('sms') && sms) assert.ok(e.uplift.exploring)
      if (i % 128 === 0) pace()
    }
    hours.push(stat)
    pace()
  }
  const low = (x: Hour) => x.sms <= 0.2 * x.n
  const cut = hours.findIndex((x, i) => i + 1 < hours.length && low(x) && low(hours[i + 1]))
  return { hours, firstWindow, cut: cut < 0 || hours[0].sms < 0.8 * hours[0].n ? null : cut }
}

export function runHourly(seed: number, daily = recoveryDaily) {
  const base = prepare(policy(false), seed)
  const current = prepare(policy(true), seed)
  function compare(scene: Scene) {
    const v295 = replay(base, scene, seed, daily)
    const v299 = replay(current, scene, seed, daily)
    assert.equal(
      v295.hours.reduce((n, h) => n + h.n, 0),
      daily,
    )
    assert.equal(
      v299.hours.reduce((n, h) => n + h.n, 0),
      daily,
    )
    if (scene === 'missing') assert.ok(!v295.firstWindow && !v299.firstWindow)
    return { v295, v299 }
  }
  return {
    seed,
    daily,
    floor,
    drop: 0,
    scenes: {
      failure: compare('failure'),
      payment: compare('payment'),
      stable: compare('stable'),
      missing: compare('missing'),
      delay: compare('delay'),
    },
  }
}
