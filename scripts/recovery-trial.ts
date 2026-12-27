import assert from 'node:assert/strict'
import { day, type Policy } from '../lib/domain'
import { random } from '../lib/engine'
import { addOutcome, newCohort } from '../lib/pay-correction'
import { pace } from './pay-comparison'
import {
  causalReplay,
  ledger,
  population,
  start,
  warm,
  days,
  drop,
  restore,
  floor,
  type Member,
} from './value-trial'

function dailyStats() {
  return {
    members: 0,
    memberSms: 0,
    sms: 0,
    paid: 0,
    net: 0,
    probes: 0,
    loss: 0,
    spend: 0,
    drift: 0,
    recovered: 0,
    pooled: 0,
    triggered: 0,
    bad: 0,
    impaired: 0,
  }
}
export type Day = ReturnType<typeof dailyStats>
function learner(p: Policy) {
  const log = ledger(p, 'v250')
  const trace: Day[] = []
  function freeze(at: number) {
    const row = dailyStats()
    trace.push(row)
    const replay = causalReplay(p, log.model(at), at)
    const cohort = newCohort(at)
    log.past.push(cohort)
    return (m: Member, impaired: boolean, verify: boolean) => {
      const e = replay(m, verify)
      const u = e.uplift!,
        diag = u.v250!,
        fact = m.facts[e.action],
        plan = e.payPlan
      assert.ok(u.probability > 0 && u.probability < 1 && u.actualExploreRate! <= 0.02)
      const paid = Number(fact.gross > 0)
      row.members += Number(m.features.member)
      row.memberSms += Number(m.features.member && e.action === 'sms')
      row.sms += Number(e.action === 'sms')
      row.net += fact.net
      row.paid += paid
      row.impaired += Number(impaired)
      row.bad += Number(impaired && e.action === 'sms')
      row.drift += Number(diag.drift.length > 0)
      row.recovered += Number(diag.recovered.length > 0)
      row.triggered += Number(diag.drift.length + diag.recovered.length > 0)
      row.pooled += Number(!!diag.fastRecovery?.pooled.length)
      if (u.exploring) {
        row.probes++
        row.spend += fact.gross - fact.net
        const regular =
          plan?.mix.reduce((v, r) => v + m.facts[r.id].expected * r.share, 0) ??
          m.facts[diag.best].expected
        row.loss += Math.max(0, regular - fact.expected)
      }
      addOutcome(
        cohort,
        floor,
        paid,
        e.action,
        plan && !plan.partial ? e.scores.find((s) => s.id === e.action)?.payRate : undefined,
        plan?.partial ? undefined : plan?.lossLimit,
      )
      // The day's model and all plans are frozen until the next 24h boundary.
      log.record(m, e.action, at, u)
    }
  }
  return { record: log.record, freeze, trace }
}
export function recoveryTrial(
  base: Policy,
  candidate: Policy,
  env: 'drop' | 'restore' | 'stable',
  daily: number,
  seed: number,
  partial: boolean,
  baseline?: Day[],
) {
  const a = baseline ? undefined : learner(base),
    b = learner(candidate)
  const next = population(env, seed, base, partial)
  const training = random(seed + 2)
  for (let i = 0; i < warm; i++) {
    const m = next(-1),
      action = m.ids[Math.floor(training() * m.ids.length)]
    const assignment = {
      action,
      probability: 1 / m.ids.length,
      candidates: m.ids,
      exploring: true,
      actualExploreRate: 1,
    }
    for (const model of [a, b]) model?.record(m, action, start - 100 * day, assignment, true)
    if (i % 128 === 0) pace()
  }
  for (let d = 0; d < days; d++) {
    const at = start + d * day
    const first = a?.freeze(at)
    pace()
    const second = b.freeze(at)
    pace()
    for (let i = 0; i < daily; i++) {
      const m = next(d)
      const impaired =
        env !== 'stable' &&
        d >= drop &&
        (d < restore || env === 'drop' || (partial && !m.features.member))
      first?.(m, impaired, i % 256 === 0)
      second(m, impaired, i % 256 === 0)
      if (i % 64 === 0) pace()
    }
    if (
      a &&
      !candidate.revenue?.uplift?.v250?.responsive &&
      (d <= drop || (env === 'stable' && !candidate.revenue?.uplift?.v250?.adaptive))
    )
      assert.deepEqual(a.trace[d], b.trace[d])
    pace()
  }
  return { a: a ?? { trace: baseline! }, b }
}
