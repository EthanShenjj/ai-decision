import { emptyUsage, ruleExclusions, rulesActive, type Usage } from './constraints'
import {
  check,
  inputFeatures,
  type Policy,
  type Row,
  type Evaluation,
  type Model,
  type Params,
  type Algorithm,
} from './domain'

export function random(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
function normal(r: Rng) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())
}
// Marsaglia–Tsang for shape >= 1 (our Beta prior is uniform).
function gamma(shape: number, r: Rng) {
  const d = shape - 1 / 3,
    c = 1 / Math.sqrt(9 * d)
  while (true) {
    const x = normal(r),
      v = (1 + c * x) ** 3
    if (v > 0 && Math.log(r()) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v
  }
}
function sigmoid(a: number) {
  return 1 / (1 + Math.exp(-a))
}
export function eligible(condition: string, row: Row) {
  return !condition || [true, 'true', 1, '1'].includes(row[condition] as string)
}
export function transform(p: Policy, row: Row) {
  const x = [1],
    features: Row = {}
  for (const f of inputFeatures(p)) {
    const v = row[f.name],
      missing = v == null || v === ''
    check(!missing || !f.required, 'FEATURE_MISSING', f.name)
    if (f.type === 'number') {
      const n = missing ? 0 : Number(v)
      check(
        (missing || typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) &&
          Number.isFinite(n) &&
          n >= 0 &&
          n <= f.max,
        'NUMBER_RANGE',
        f.name,
      )
      if (!missing && f.name === 'inactive_days' && p.rules?.audience.some((c) => c.field === f.name))
        check(Number.isInteger(n), 'NUMBER_RANGE', f.name)
      if (!f.eligibilityOnly) x.push(n / f.max)
      features[f.name] = missing ? null : n
    } else if (f.type === 'enum') {
      check(
        missing || (typeof v === 'string' && (f.eligibilityOnly || f.values.includes(v))),
        'ENUM_INVALID',
        f.name,
      )
      if (!f.eligibilityOnly) x.push(...f.values.map((s) => Number(!missing && s === String(v))))
      features[f.name] = missing ? null : v
    } else {
      check(
        missing || [true, false, 'true', 'false', '1', '0', 1, 0].includes(v as string),
        'BOOLEAN_INVALID',
        f.name,
      )
      const b = eligible(f.name, row)
      if (!f.eligibilityOnly) x.push(+b)
      features[f.name] = missing ? null : b
    }
    if (!f.required && !f.eligibilityOnly) x.push(+missing)
  }
  return { x: p.algorithm === 'thompson' ? [] : x, features }
}
export function candidates(p: Policy, row: Row, usage: Usage = emptyUsage()) {
  const { x, features } = transform(p, row)
  const excluded = ruleExclusions(p, features, usage)
  const actions = p.actions.filter((a) => {
    if (excluded[a.id]) return false
    if (eligible(a.condition, features)) return true
    excluded[a.id] = a.condition + (features[a.condition] === null ? ' 缺失' : ' 未授权')
    return false
  })
  if (p.audienceSync && actions.length > 1)
    return { x, features, excluded, actions: actions.filter((a) => a.id !== 'no_action') }
  check(actions.length, 'NO_ELIGIBLE_ACTION')
  return { x, features, excluded, actions }
}
export function choose(
  p: Policy,
  row: Row,
  model: Pick<Model, 'id' | 'params'>,
  seed: number,
  usage: Usage = emptyUsage(),
): Evaluation {
  check(p.algorithm !== 'llm', 'LLM_REQUIRED')
  const { x, features, excluded, actions } = candidates(p, row, usage),
    r = random(seed)
  const scores = actions
    .map(({ id }) => {
      const m = model.params[id]
      let mean: number | null = null,
        draw: number
      if (p.algorithm === 'thompson') {
        const a = 1 + (m?.s ?? 0),
          b = 1 + (m?.f ?? 0),
          u = gamma(a, r)
        mean = a / (a + b)
        draw = u / (u + gamma(b, r))
      } else if (p.algorithm === 'contextual') {
        check(!m || m.w.length === x.length, 'MODEL_INCOMPATIBLE')
        mean = sigmoid(x.reduce((v, n, i) => v + n * (m?.w[i] ?? 0), 0))
        draw = sigmoid(x.reduce((v, n, i) => v + n * ((m?.w[i] ?? 0) + normal(r) * (m?.sd[i] ?? 1)), 0))
      } else draw = r()
      check(Number.isFinite(draw), 'INVALID_SCORE')
      return { id, mean, draw }
    })
    .sort((a, b) => b.draw - a.draw)
  check(scores.length, 'NO_ELIGIBLE_ACTION')
  const tied = scores.filter((s) => s.draw === scores[0].draw)
  return {
    ...(rulesActive(p.rules) ? { usage, blocked: actions.every((a) => a.id === 'no_action') } : {}),
    action: tied[Math.floor(r() * tied.length)].id,
    scores,
    excluded,
    x,
    features,
    model: model.id,
    seed,
  }
}
export type Sample = { action: string; x: number[]; value: number }
// Coordinate Newton updates for the MAP, with a unit Gaussian prior.
export function train(algo: Algorithm, samples: Sample[]) {
  const params: Record<string, Params> = {}
  if (algo === 'random' || algo === 'llm') return params
  for (const id of new Set(samples.map((s) => s.action))) {
    const rows = samples.filter((s) => s.action === id),
      s = rows.reduce((a, b) => a + b.value, 0)
    const w: number[] = [],
      sd: number[] = []
    params[id] = { s, f: rows.length - s, w, sd }
    if (algo !== 'contextual') continue
    const z = rows.map(() => 0)
    for (let pass = 0; pass < 60; pass++) {
      let max = 0
      for (let j = 0; j < rows[0].x.length; j++) {
        let g = -(w[j] ?? 0),
          h = 1
        for (let i = 0; i < rows.length; i++) {
          const p = sigmoid(z[i]),
            x = rows[i].x[j]
          g += x * (rows[i].value - p)
          h += x * x * p * (1 - p)
        }
        const delta = Math.max(-1, Math.min(1, g / h))
        w[j] = (w[j] ?? 0) + delta
        sd[j] = 1 / Math.sqrt(h)
        check(Number.isFinite(w[j]), 'TRAINING_INVALID')
        max = Math.max(max, Math.abs(delta))
        for (let i = 0; i < rows.length; i++) z[i] += rows[i].x[j] * delta
      }
      if (max < 1e-6) break
    }
  }
  return params
}
