// Paired new-user cohorts. The potential-outcome table is only used by the
// evaluator. Each learner gets just its own realized arm after settlement.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { day, type Evaluation } from '../lib/domain'
import { choose, random, reserveProbes } from '../lib/engine'
import { newCohort, addOutcome } from '../lib/pay-correction'
import {
  ai,
  all,
  restricted,
  scenes,
  causalReplay,
  policies,
  population,
  ledger,
  start,
  warm,
  regularDaily,
  recoveryDaily,
  days,
  drop,
  restore,
  floor,
  type Member,
  type Scene,
} from './value-trial'
import { pairedDifferences } from '../lib/evaluation-stats'
import { probeChoice, probeRate } from '../lib/drift'
import { pace, budget } from './pay-comparison'
import { prepareDay } from './pay-replay'

const methods = ['rule', 'segment', 'v209', 'v210', 'v250'] as const
type Method = (typeof methods)[number]
const pilot = process.argv.includes('--pilot')
const runs = pilot ? 1 : 8
const column = () => ({
  paid: 0,
  net: 0,
  later: 0,
  passed: 0,
  none: 0,
  harm: 0,
  probes: 0,
  probeCost: 0,
  drift: 0,
  restored: 0,
  explanations: 0,
  delayed: 0,
  transfer: 0,
  dailyNet: [] as number[],
  sms: [] as number[],
  dailyPay: [] as number[],
})
const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length
function mapMethods<T>(fn: (k: Method) => T) {
  return Object.fromEntries(methods.map((k) => [k, fn(k)])) as Record<Method, T>
}
function trial(scene: Scene, seed: number) {
  const daily = scene === 'restore' ? recoveryDaily : regularDaily
  const config = policies(scene),
    next = population(scene, seed, config.v250)
  const models = {
    v209: ledger(config.v209, 'v209'),
    v210: ledger(config.v210, 'v210'),
    v250: ledger(config.v250, 'v250'),
  }
  const training = random(seed + 2),
    probes = random(seed + 3)
  const segment = new Map<string, { n: number; net: number }>()
  function observe(m: Member, id: string) {
    const key = m.segment + id
    let cell = segment.get(key)
    if (!cell) segment.set(key, (cell = { n: 0, net: 0 }))
    cell.n++
    cell.net += m.facts[id].net
  }
  function best(m: Member) {
    let id = 'no_action',
      value = -Infinity
    for (const arm of m.ids) {
      const history = segment.get(m.segment + arm)
      if (history && history.net / history.n > value) {
        value = history.net / history.n
        id = arm
      }
    }
    return id
  }
  // Cold launch includes one common local randomization day, in addition
  // to the disjoint history available to strategies with transfer enabled.
  for (let i = 0; i < warm + (scene === 'cold' ? daily : 0); i++) {
    const m = next(-1),
      id = m.ids[Math.floor(training() * m.ids.length)]
    const log = {
      action: id,
      probability: 1 / m.ids.length,
      candidates: m.ids,
      exploring: true,
      actualExploreRate: 1,
    }
    const donor = scene === 'cold' && i < warm
    const mature = scene !== 'sparse' && i < warm
    if (!donor) observe(m, id)
    for (const k of ai)
      if (!donor || k === 'v250')
        models[k].record(m, id, start - (mature ? 100 : 1) * day, log, mature, donor)
    if (i % 128 === 0) pace()
  }
  const total = mapMethods(column)
  let organic = 0,
    organicLater = 0
  for (let d = 0; d < days; d++) {
    const at = start + d * day
    const snapshots = {
      v209: models.v209.model(at),
      v210: models.v210.model(at),
      v250: models.v250.model(at),
    }
    pace()
    const cohorts = { v209: newCohort(at), v210: newCohort(at), v250: newCohort(at) }
    const old = new Map(
      [all, restricted].map((ids) => [
        ids,
        prepareDay(
          {
            ...config.v209,
            features: [],
            actions: config.v209.actions
              .filter((a) => ids.includes(a.id))
              .map((a) => ({ ...a, condition: '' })),
          },
          snapshots.v209,
          at,
        ),
      ]),
    )
    for (const k of methods) {
      total[k].dailyNet.push(0)
      total[k].dailyPay.push(0)
      total[k].sms.push(0)
    }
    const replay = {
      v210: causalReplay(config.v210, snapshots.v210, at),
      v250: causalReplay(config.v250, snapshots.v250, at),
    }
    const feedback: [Member, string][] = []
    for (let i = 0; i < daily; i++) {
      if (i % 40 === 0) pace()
      const m = next(d),
        organicFact = m.facts.no_action
      organic += organicFact.net
      organicLater += organicFact.later
      for (const k of methods) {
        let id: string,
          e: Pick<Evaluation, 'scores' | 'payPlan' | 'action' | 'uplift'> | undefined,
          probe = false
        if (k === 'segment') {
          id = best(m)
          feedback.push([m, id])
        } else if (k === 'rule') id = m.features.member || !m.features.allowed ? 'email' : 'sms'
        else {
          if (k === 'v209') {
            const exact = () =>
              reserveProbes(
                config[k],
                choose(config[k], m.features, snapshots[k], m.seed, undefined, undefined, at),
                probeRate,
              )
            e = old.get(m.ids)?.(m.seed) ?? exact()
            if (i % 128 === 0) {
              const reference = exact()
              assert.equal(e.action, reference.action)
              assert.deepEqual(e.payPlan, reference.payPlan)
            }
            const sampled = probeChoice(probes(), probes(), m.ids)
            id = sampled?.action ?? e.action
            probe = !!sampled
          } else {
            e = replay[k](m, i % 128 === 0)
            id = e.action
            assert.ok(e.uplift && e.uplift.probability > 0 && e.uplift.probability < 1)
            probe = e.uplift.exploring
          }
          const plan = e.payPlan
          addOutcome(
            cohorts[k],
            floor,
            Number(m.facts[id].gross > 0),
            id,
            plan && !plan.partial ? e.scores.find((s) => s.id === id)?.payRate : undefined,
            plan?.partial ? undefined : plan?.lossLimit,
          )
          // The current snapshot is immutable. This buffer is read only on d+1.
          models[k].record(m, id, at, e.uplift)
        }
        const t = total[k],
          o = m.facts[id],
          diag = e?.uplift?.v250
        t.paid += Number(o.gross > 0)
        t.net += o.net
        t.later += o.later
        t.dailyNet[d] += o.net
        t.dailyPay[d] += Number(o.gross > 0)
        t.sms[d] += Number(id === 'sms')
        t.none += Number(id === 'no_action')
        t.harm += Number(o.expected < organicFact.expected)
        if (probe) {
          t.probes++
          const regular = e!.payPlan?.mix
          const expected =
            regular?.reduce((v, a) => v + a.share * m.facts[a.id].expected, 0) ??
            m.facts[diag?.best ?? e!.scores.find((s) => s.draw > 0)?.id ?? 'no_action'].expected
          t.probeCost += Math.max(0, expected - o.expected)
        }
        if (diag) {
          t.drift += Number(diag.drift.length > 0)
          t.restored += Number(diag.recovered.length > 0)
          t.explanations++
          t.delayed += Number(diag.longTerm)
          t.transfer += Number(diag.transferred)
        }
      }
    }
    for (const [m, id] of feedback) observe(m, id)
    for (const k of ai) models[k].past.push(cohorts[k])
    for (const k of methods) total[k].passed += Number(total[k].dailyPay[d] >= daily * floor)
    pace()
  }
  const n = days * daily
  const result = mapMethods((k) => {
    const t = total[k],
      scale = 10000 / n / 100
    const trend = t.dailyNet.map((v) => v / daily / 100)
    const recovery = (from: number, to: number, sms: boolean) => {
      for (let i = from; i + 1 < to; i++)
        if (t.sms.slice(i, i + 2).every((v) => (sms ? v >= 0.8 * daily : v <= 0.2 * daily)))
          return i - from
      return null
    }
    return {
      net: t.net * scale,
      increment: (t.net - organic) * scale,
      ltv: (t.net + t.later) * scale,
      increment90: (t.net + t.later - organic - organicLater) * scale,
      pay: t.paid / n,
      dayPass: t.passed / days,
      runPass: Number(t.paid / n >= floor),
      first7: mean(trend.slice(0, 7)) * 10000,
      last7: mean(trend.slice(-7)) * 10000,
      dailyCV: Math.sqrt(mean(trend.map((v) => (v - mean(trend)) ** 2))) / mean(trend),
      recovery:
        scene === 'drop' || scene === 'restore'
          ? recovery(drop, scene === 'restore' ? restore : days, false)
          : null,
      resume: scene === 'restore' ? recovery(restore, days, true) : null,
      exposedBefore: t.sms.slice(0, drop).reduce((a, b) => a + b, 0) / (daily * drop),
      duringOutage: mean(t.sms.slice(drop, scene === 'restore' ? restore : days)) / daily,
      harmful: t.harm / n,
      noAction: t.none / n,
      probeRate: t.probes / n,
      probeLoss: t.probeCost / Math.max(1, t.net),
      drift: t.drift / n,
      restored: t.restored / n,
      explanations: t.explanations / n,
      delayed: t.delayed / n,
      transfer: t.transfer / n,
    }
  })
  assert.equal(result.v250.explanations, 1)
  if (scene === 'sparse') assert.equal(result.v250.delayed, 0)
  return { seed, result }
}

type Record250 = ReturnType<typeof trial>
function summarize(trials: Record250[]) {
  const metrics = Object.keys(trials[0].result.v250) as (keyof Record250['result']['v250'])[]
  return {
    means: mapMethods((k) =>
      Object.fromEntries(
        metrics.flatMap((metric) => {
          const series = trials.map((t) => t.result[k][metric]).filter((v): v is number => v !== null)
          return [
            [metric, series.length ? mean(series) : null],
            ...(['recovery', 'resume'].includes(metric) ? [[metric + 'N', series.length]] : []),
          ]
        }),
      ),
    ),
    comparisons: Object.fromEntries(
      (['segment', 'v210'] as const).map((k) => [
        k,
        Object.fromEntries(
          (['increment', 'dayPass', 'ltv', 'dailyCV'] as const).map((m) => [
            m,
            pairedDifferences(
              trials.map((t) => t.result.v250[m] - t.result[k][m]),
              0.95,
              scenes.length * 2 * 4,
            ),
          ]),
        ),
      ]),
    ),
    trials,
  }
}
const fingerprint = createHash('sha256')
for (const path of [
  'scripts/compare-v250.ts',
  'scripts/value-trial.ts',
  'scripts/pay-replay.ts',
  'lib/domain.ts',
  'lib/engine.ts',
  'lib/value-policy.ts',
  'lib/uplift.ts',
  'lib/individual-uplift.ts',
  'lib/profit.ts',
  'lib/pay-guard.ts',
  'lib/pay-correction.ts',
  'lib/segment-gate.ts',
  'lib/evaluation-stats.ts',
  'lib/drift.ts',
])
  fingerprint.update(readFileSync(path))
const hash = fingerprint.digest('hex')
mkdirSync('.tmp', { recursive: true })
const path = '.tmp/v250-' + hash + (pilot ? '-pilot' : '') + '.json'
const records: Partial<Record<Scene, Record250[]>> = existsSync(path)
  ? JSON.parse(readFileSync(path, 'utf8'))
  : {}
for (const [index, name] of scenes.entries()) {
  const data = (records[name] ??= [])
  for (let r = data.length; r < runs; r++) {
    data.push(trial(name, (pilot ? 2509000 : 2505000) + 100 * index + 5 * r))
    writeFileSync(path + '.tmp', JSON.stringify(records))
    renameSync(path + '.tmp', path)
    const time = pace()
    console.log(
      name,
      r + 1,
      Math.round(time.elapsedMs / 1000) + 's',
      time.cpuCores.toFixed(3) + ' cores',
    )
  }
}
const results = Object.fromEntries(scenes.map((name) => [name, summarize(records[name]!)]))
const output = pilot ? '.tmp/v250-pilot.json' : 'docs/learning-v250.json'
writeFileSync(
  output,
  JSON.stringify(
    {
      hash,
      runs,
      warm,
      regularDaily,
      recoveryDaily,
      days,
      drop,
      restore,
      floor,
      budget,
      usage: pace(),
      results,
    },
    null,
    2,
  ) + '\n',
)
pace()
