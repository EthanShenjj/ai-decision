import { check, type Binding, type Model, type Decision } from './domain'
import { digest, type Store } from './store'
import { estimate } from './value-fit'
import { scoreValue, type ValueSample } from './value-model'
import { knowledgeValid } from './knowledge'
import { experimentPopulationPrefix, isCoffeebarExperiment } from './coffeebar-v310'

const stream = 'parallel-versions:'
const status = 'parallel-learning'
export type Drift = { feature: string; shift: number }
export function drift(samples: ValueSample[]) {
  const batches = [...new Set(samples.map((r) => r.batch))].sort((a, b) => a - b)
  if (batches.length < 2) return []
  const latest = batches.at(-1)!
  const result: Drift[] = []
  const names = new Set(samples.flatMap((r) => Object.keys(r.features)))
  for (const name of [...names, '#conversion', '#netCents']) {
    const points = samples.flatMap((r) => {
      const v =
        name === '#conversion' ? r.converted : name === '#netCents' ? r.netCents : r.features[name]
      return typeof v === 'boolean' || typeof v === 'number'
        ? [
            {
              y: Number(v),
              weight: 1 / (r.inclusion ?? r.probeRate / r.candidates.length),
              current: r.batch === latest,
            },
          ]
        : []
    })
    const a = estimate(
        points.filter((v) => !v.current),
        (x) => x.y,
      ),
      c = estimate(
        points.filter((v) => v.current),
        (x) => x.y,
      )
    const delta = c.mean - a.mean
    if (Math.min(a.ess, c.ess) >= 30 && Math.abs(delta) > Math.max(1e-6, 3.29 * Math.hypot(a.se, c.se)))
      result.push({ feature: name, shift: delta })
  }
  return result
}
type ShadowState = {
  version?: string
  model?: string
  pending: number
  blocked: boolean
  reasons: string[]
  drift: Drift[]
  samples: number
  qualified: boolean
  trained?: number
}
export function shadowState(s: Store, id: string): ShadowState | undefined {
  const value = s.get('meta', id, status)
  if (value) return JSON.parse(value)
}
export function shadowModel(s: Store, id: string) {
  const ref = shadowState(s, id)
  const raw = ref?.version && s.get('meta', ref.version, stream + id)
  if (!raw) return
  const m: Model = JSON.parse(raw)
  if (digest(m) === ref!.version) return m
}
export function storeShadow(
  s: Store,
  b: Binding,
  model: Model | undefined,
  state: Pick<ShadowState, 'blocked' | 'pending' | 'reasons'>,
  rows: ValueSample[],
) {
  const version = model && digest(model)
  if (model && version && !s.get('meta', version, stream + b.id)) {
    s.put('meta', version, JSON.stringify(model), stream + b.id)
    s.log('V3.8 · 旁路训练 ' + model.id + '，冻结版本保持不变', b.id)
  }
  const changes = drift(rows)
  const entry: ShadowState = {
    ...state,
    drift: changes,
    samples: rows.length,
    trained: model?.at,
    model: model?.id,
    version,
    qualified:
      !state.blocked &&
      !state.pending &&
      !changes.length &&
      Object.values(model?.valueModel?.strata ?? {}).some((l) => l.ready && l.passed),
  }
  s.put('meta', b.id, JSON.stringify(entry), status)
}
// Historical source versions must remain independently valid. A candidate can never be its own control.
export function candidateModel(s: Store, id: string) {
  const d = s.get('binding', id)
  if (!d || !knowledgeValid(s, d) || s.get('meta', id, 'risk-stop')) return
  if (d.config.experiment?.confirmation?.mode === 'pilot') return s.model(id)
  if (
    !d.config.experiment?.optimization?.autonomy ||
    d.paused ||
    d.end > s.now() ||
    !shadowState(s, id)?.qualified
  )
    return
  return shadowModel(s, id)
}
export function scoreParallel(s: Store, b: Binding, d: Decision) {
  if (d.eval.arm !== 'ai' || !d.eval.assignment || b.config.experiment?.confirmation?.mode === 'pilot')
    return
  const state = shadowState(s, b.id)
  if (!state?.version || state.blocked) return
  const layer = shadowModel(s, b.id)?.valueModel?.strata[d.eval.assignment.stratum]
  if (!layer?.ready || !d.eval.adaptiveLearning?.candidate) return
  const score = scoreValue(b.config, layer, d.eval.features, d.eval.assignment.baseline)
  s.put(
    'meta',
    d.id,
    JSON.stringify({
      version: state.version,
      at: d.at,
      action: score.recommended,
      changed: score.recommended !== d.eval.adaptiveLearning.candidate.recommended,
    }),
    'parallel-scores:' + b.id,
  )
}
export function parallelReport(s: Store, b: Binding) {
  const state = shadowState(s, b.id)
  if (!state) return
  const all = s.all('meta', 'parallel-scores:' + b.id).map((x) => JSON.parse(x))
  const scores = all.filter((r) => r.version === state.version)
  const eligible = state.qualified && !b.paused && !s.get('meta', b.id, 'risk-stop')
  const nextRun = 'NEXT_' + digest([b.id, state.version]).slice(0, 16)
  const next = eligible
    ? {
        run: nextRun,
        candidateBinding: b.id,
        version: state.version,
        available: b.end <= s.now(),
        mode: b.config.experiment!.confirmation!.mode,
      }
    : undefined
  return {
    ...state,
    next,
    totalScored: all.length,
    scored: scores.length,
    changed: scores.filter((r) => r.changed).length,
    versions: s.all('meta', stream + b.id).length,
  }
}
export function nextPolicy(s: Store, b: Binding, version: string) {
  check(!b.config.experiment?.optimization?.intelligence?.program, 'V400_CANDIDATE_REQUIRED')
  const next = parallelReport(s, b)?.next
  check(next?.available && next.version === version && candidateModel(s, b.id), 'SHADOW_NOT_READY')
  const p = structuredClone(b.config)
  p.run = next.run
  p.population = (isCoffeebarExperiment(b.config) ? experimentPopulationPrefix : 'parallel_') + p.run
  p.experiment!.confirmation!.candidateBinding = b.id
  p.experiment!.confirmation!.candidateDigest = version
  p.experiment!.optimization!.autonomy!.riskAccepted = false
  const intelligence = p.experiment!.optimization!.intelligence
  if (intelligence) intelligence.seedAccepted = false
  return p
}
