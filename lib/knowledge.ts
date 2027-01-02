import { explorationReward, fitBandit, fitJoint } from './contextual-sampling'
import { day, type Binding, type Policy } from './domain'
import { digest, type Store } from './store'
import { assignmentIssues, modelContract } from './confirmation'
import { estimate } from './value-fit'
import type { ValueSample } from './value-model'
import { matureSamples } from './value-learning'
import { readFinance } from './experiment-finance'
import { reconciliationReport } from './hermes-reconciliation'
import { allocationCheck } from './experiment'
import { armNames } from './confirmation-plan'

export type Evidence = {
  binding: string
  version: string
  ledger: number
  end: number
  layers: number
  signature: string
  campaign?: string
  rank?: number
  kind?: 'verified' | 'limited'
  forecast?: { users: number; ratePercent: number }
}
type Distribution = {
  mean: number
  ess: number
  se: number
  center?: number
  profile?: Record<string, number>
}
type Aggregate = Record<string, Record<string, Distribution>>
export type Knowledge = Evidence & { stats: Aggregate }
export type Posterior = Record<
  string,
  Record<string, { mean: number; local: number; prior: number; priorMean?: number; rejected: boolean }>
>

function aggregate(rows: ValueSample[], p: Policy) {
  const groups = new Map<string, ValueSample[]>()
  for (const r of rows) {
    const k = JSON.stringify(r.candidates)
    const list = groups.get(k) ?? []
    list.push(r)
    groups.set(k, list)
  }
  const result: Aggregate = {}
  for (const [key, group] of groups) {
    const profile: Record<string, number> = {}
    if (p.experiment?.optimization?.intelligence?.program?.adaptive) {
      for (const f of p.features.filter((f) => f.type === 'number' && !f.eligibilityOnly && f.max > 0)) {
        const values = group
          .map((r) => r.features[f.name])
          .filter((x): x is number => typeof x === 'number')
        if (values.length >= 10)
          profile[f.name] = values.reduce((n, v) => n + v / f.max, 0) / values.length
      }
    }
    result[key] = Object.fromEntries(
      group[0].candidates.map((id) => {
        const obs = group
          .filter((r) => r.action === id)
          .map((r) => ({
            weight: 1 / (r.inclusion ?? r.probeRate / r.candidates.length),
            y: explorationReward(p, r),
          }))
        const { mean, se, ess } = estimate(obs, (r) => r.y)
        const segment = p.experiment!.optimization?.intelligence?.program?.segment
        const xs = segment
          ? group.flatMap((r) =>
              typeof r.features[segment] === 'number' ? [r.features[segment] as number] : [],
            )
          : []
        return [
          id,
          {
            mean,
            se,
            ess,
            ...(Object.keys(profile).length > 0 && { profile }),
            ...(xs.length >= 10 && { center: xs.reduce((a, b) => a + b, 0) / xs.length }),
          },
        ]
      }),
    )
  }
  return result
}

// Two-level empirical Bayes. V4 can fall back to a compatible overlapping set.
// Borrowed pseudo-counts only steer randomized exploration. Never append them to training or RCT rows.
export function posterior(p: Policy, history: Knowledge[], samples: ValueSample[], start: number) {
  const config = p.experiment!.optimization!.autonomy!
  const objective = p.experiment!.adaptiveLearning!.objective
  const local = aggregate(samples, p)
  const program = p.experiment!.optimization!.intelligence?.program
  const feature = p.features.find((f) => f.name === program?.segment)
  const full = JSON.stringify(p.actions.map((a) => a.id))
  if (program && history.length && !local[full]) local[full] = {}
  const out: Posterior = {}
  for (const key of new Set([...Object.keys(local), ...history.flatMap((d) => Object.keys(d.stats))])) {
    const ids: string[] = JSON.parse(key)
    out[key] = Object.fromEntries(
      ids.map((id) => {
        const raw = local[key]?.[id] ?? { ess: 0, mean: 0, se: 0 }
        const sources = history.flatMap((d) => {
          // Prefer the identical eligibility set. Never borrow an unobserved action.
          const match = d.stats[key]
            ? key
            : !program
              ? undefined
              : Object.keys(d.stats)
                  .filter(
                    (k) =>
                      d.stats[k][id] &&
                      d.stats[k].no_action &&
                      ids.filter((a) => d.stats[k][a]).length >= 2,
                  )
                  .sort((a, b) => d.stats[b][id].ess - d.stats[a][id].ess)[0]
          if (!match) return []
          const cell = d.stats[match][id]
          const center = local[key]?.[id]?.center
          const here = local[key]?.[id]?.profile
          const diffs = Object.entries(cell.profile ?? {}).flatMap(([name, x]) =>
            here?.[name] != null ? [Math.abs(x - here[name])] : [],
          )
          const similarity = diffs.length
            ? Math.exp(-4 * Math.max(...diffs))
            : feature && center != null && cell.center != null
              ? Math.exp((-4 * Math.abs(center - cell.center)) / feature.max)
              : 1
          return [
            {
              ...cell,
              weight:
                similarity *
                (match === key ? 1 : 0.25) *
                (d.kind === 'limited' ? 0.25 : 1) *
                (d.campaign && d.campaign !== p.id ? 0.5 : 1) *
                Math.min(config.priorWeight, cell.ess) *
                2 ** (-(start - d.end) / (60 * day)),
            },
          ]
        })
        const prior = estimate(sources, (x) => x.mean)
        const uncertainty = Math.sqrt(
          sources.reduce((sum, x) => sum + (x.se ** 2 + (x.mean - prior.mean) ** 2) * x.weight, 0) /
            (prior.total || 1),
        )
        const rejected =
          prior.total > 0 &&
          raw.ess >= 10 &&
          Math.abs(raw.mean - prior.mean) >
            Math.max(objective === 'conversion' ? 0.02 : 1, 3.29 * Math.hypot(uncertainty, raw.se))
        const strength = rejected ? 0 : Math.min(config.priorWeight, prior.total)
        // Beta-binomial with a weak Jeffreys prior for rates, normal mean shrinkage for signed net value.
        const beta = Number(objective === 'conversion')
        const mean =
          (raw.ess * raw.mean + strength * prior.mean + beta / 2) / (raw.ess + strength + beta || 1)
        return [
          id,
          {
            mean,
            local: raw.ess,
            prior: strength,
            rejected,
            ...(p.experiment!.optimization?.intelligence && { priorMean: strength ? prior.mean : 0 }),
          },
        ]
      }),
    )
  }
  return out
}
const scope = 'causal-knowledge'
export function knowledge(s: Store, b: Binding): Knowledge[] {
  return JSON.parse(s.get('meta', b.id, scope) ?? '[]')
}
// The aggregate catalog is partitioned by environment (Store) and source.
// Family membership explicitly permits another campaign, never another identity,
// feature definition, treatment, observation horizon or accounting convention.
export function compatibleKnowledge(d: Policy, p: Policy) {
  const target = p.experiment?.optimization?.intelligence
  const source = d.experiment?.optimization?.intelligence
  if (!target) return d.property === p.property && modelContract(d) === modelContract(p)
  const same = d.id === p.id && d.property === p.property
  if (!same && (!target.family || source?.family !== target.family)) return false
  if (source && source.family !== target.family) return false
  if ((source?.loginCents ?? 0) !== target.loginCents || (source?.payerCents ?? 0) !== target.payerCents)
    return false
  const bank = (cfg: typeof source) =>
    cfg?.program?.bank.map(({ channel, content, incentive, action }) => [
      action,
      channel,
      content,
      incentive,
    ])
  if (digest(bank(source) ?? null) !== digest(bank(target) ?? null)) return false
  if (target.program && source?.program?.segment !== target.program.segment) return false
  const normalize = (q: Policy) => {
    const copy = structuredClone(q)
    copy.id = p.id
    if (copy.experiment?.optimization) delete copy.experiment.optimization.intelligence
    return modelContract(copy)
  }
  return normalize(p) === normalize(d)
}
const catalog = (p: Policy) => 'experiment-catalog:' + digest([p.source, p.identityType])
export function knowledgeCatalog(s: Store, b: Binding) {
  return s
    .all('meta', catalog(b.config))
    .map((raw) => JSON.parse(raw) as Knowledge)
    .flatMap(({ stats, ...ref }) => {
      const donor = s.get('binding', ref.binding)
      if (!donor || !compatibleKnowledge(donor.config, b.config)) return []
      const active = !!b.knowledge?.some((v) => v.binding === ref.binding && v.version === ref.version)
      const valid =
        !donor.paused &&
        donor.end === ref.end &&
        ref.end > s.now() - 180 * day &&
        ref.signature === digest(stats) &&
        digest(s.model(donor.id)) === ref.version &&
        (s.get('clock', 'version', 'experiment-finance:' + donor.id) ?? 0) === ref.ledger &&
        !s.get('meta', donor.id, 'risk-stop') &&
        knowledgeValid(s, donor)
      return [{ ...ref, active, valid }]
    })
}
export function knowledgeValid(s: Store, b: Binding, visited = new Set<string>()): boolean {
  if (!b.knowledge?.length) return true
  if (visited.has(b.id)) return true
  visited.add(b.id)
  const inputs = knowledge(s, b)
  return (
    inputs.length === b.knowledge.length &&
    inputs.every(({ stats, ...ref }, i) => {
      const d = s.get('binding', ref.binding)
      return (
        d &&
        !d.paused &&
        d.end === ref.end &&
        d.end <= b.start &&
        digest(ref) === digest(b.knowledge![i]) &&
        digest(stats) === ref.signature &&
        digest(s.model(d.id)) === ref.version &&
        (s.get('clock', 'version', 'experiment-finance:' + d.id) ?? 0) === ref.ledger &&
        !s.get('meta', d.id, 'risk-stop') &&
        compatibleKnowledge(d.config, b.config) &&
        (!b.config.experiment?.optimization?.intelligence || knowledgeValid(s, d, visited))
      )
    })
  )
}
export function initializeKnowledge(s: Store, b: Binding) {
  const p = b.config,
    e = p.experiment
  if (!e?.optimization?.autonomy?.transfer || e.confirmation?.mode !== 'pilot') return
  const donors = s
    .all('binding')
    .filter(
      (d) =>
        !d.demoExperiment &&
        !d.paused &&
        d.end <= b.start &&
        d.end > b.start - 180 * day &&
        d.config.experiment?.confirmation?.mode === 'pilot' &&
        compatibleKnowledge(d.config, p),
    )
    .sort((a, c) => c.end - a.end || c.version - a.version)
  const smart = e.optimization.intelligence
  const chosen: Knowledge[] = []
  for (const d of donors) {
    const model = s.model(d.id)
    if (!model.valueModel || !knowledgeValid(s, d) || s.get('meta', d.id, 'risk-stop')) continue
    const rows = s.all('decision', d.id).filter((x) => x.eval.arm)
    const split = allocationCheck(
      d.config.experiment!,
      armNames.map((arm) => ({ arm, assigned: rows.filter((x) => x.eval.arm === arm).length })),
    )
    if (
      split.allocationP == null ||
      split.allocationWarning ||
      !reconciliationReport(s, d, rows).passed ||
      assignmentIssues(s, d, rows).length
    )
      continue
    const ledger = readFinance(s, d, rows)
    if (e.adaptiveLearning!.objective === 'incremental_net_value' && ledger.status !== 'ready') continue
    const data = matureSamples(s, d, rows)
    if (
      data.blocked ||
      data.pending ||
      !data.samples.length ||
      digest(data.manifest) !== digest(model.manifest)
    )
      continue
    const stats = aggregate(data.samples, p)
    let limited = false
    for (const key of Object.keys(stats)) {
      const layer = model.valueModel.strata[key]
      if (layer?.passed) continue
      // Small, fully reconciled rounds can inform exploration only. Never
      // recycle failed calibration, failed validation, or concentrated amounts.
      if (
        smart &&
        layer &&
        !layer.ready &&
        layer.calibrationBatch == null &&
        Object.values(stats[key]).every((v) => v.ess >= 5) &&
        !layer.reasons.some((v) => v.includes('金额占比') || v.includes('无效'))
      )
        limited = true
      else delete stats[key]
    }
    const layers = Object.keys(stats).length
    if (!layers) continue
    const support = Object.values(stats).reduce(
      (sum, g) => sum + Math.min(...Object.values(g).map((x) => x.ess)),
      0,
    )
    const count =
      e.adaptiveLearning!.objective === 'conversion'
        ? data.samples.filter((r) => r.converted).length
        : data.samples.filter((r) => (r.grossCents ?? 0) > 0).length
    const rank =
      (p.id === d.config.id ? 1 : 0.5) *
      (limited ? 0.25 : 1) *
      Math.log1p(support) *
      2 ** (-(b.start - d.end) / (60 * day))
    const entry: Knowledge = {
      ...(smart && {
        campaign: d.config.id,
        kind: limited ? ('limited' as const) : ('verified' as const),
        rank,
        forecast: { users: rows.length, ratePercent: (100 * count) / data.samples.length },
      }),
      binding: d.id,
      version: digest(model),
      end: d.end,
      ledger: ledger.version,
      layers,
      stats,
      signature: digest(stats),
    }
    if (smart) s.put('meta', d.id, JSON.stringify(entry), catalog(p))
    chosen.push(entry)
    if (!smart && chosen.length === 3) break
  }
  if (!chosen.length) return
  if (smart) {
    chosen.sort((a, c) => c.rank! - a.rank! || c.end - a.end)
    chosen.splice(8)
    const o = e.optimization
    if (o.users == null && o.ratePercent == null) {
      const d = chosen[0]
      const hours = s.get('binding', d.binding)!.config.validHours
      o.users = Math.max(
        1,
        Math.min(
          1e9,
          Math.floor(
            p.validHours *
              (e.confirmation!.dailyUsers ? e.confirmation!.dailyUsers / 24 : d.forecast!.users / hours),
          ),
        ),
      )
      o.ratePercent = d.forecast!.ratePercent
      b.forecastSource = d.binding
    }
  }
  const pool = posterior(p, chosen, [], b.start)
  b.knowledge = chosen.map(({ stats, ...ref }) => ref)
  s.put('meta', b.id, JSON.stringify(chosen), scope)
  s.put(
    'model',
    'M001',
    {
      id: 'M001',
      params: {},
      n: 0,
      manifest: [],
      at: s.now(),
      valueModel: {
        objective: e.adaptiveLearning!.objective,
        strata: {},
        pool,
        ...(smart?.program
          ? {
              joint: Object.fromEntries(
                Object.entries(pool).map(([key, g]) => [key, fitJoint(p, JSON.parse(key), [], g)]),
              ),
            }
          : smart && {
              bandits: Object.fromEntries(
                Object.entries(pool).map(([key, g]) => [key, fitBandit(p, JSON.parse(key), [], g)]),
              ),
            }),
      },
    },
    b.id,
  )
  s.log(
    (smart ? 'V3.9' : 'V3.8') + ' · 锁定 ' + chosen.length + ' 份同项目实验先验，本轮有效样本为 0',
    b.id,
  )
}
