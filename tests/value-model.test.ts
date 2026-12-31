import assert from 'node:assert/strict'
import { test } from 'node:test'
import { learningCoffeebarExperiment } from '../lib/coffeebar-v310'
import { fitValueModel, scoreValue, type ValueSample } from '../lib/value-model'

const candidates = ['normal', 'member', 'cart', 'no_action']
const key = JSON.stringify(candidates)
const setup = () => {
  const p = learningCoffeebarExperiment()
  p.experiment!.economics = { sendCostCents: 5, aiCostCents: 3 }
  return p
}

// Deterministic complete probe blocks with the same proportions per action.
// All pay without logging in; eligibility and unknown columns are irrelevant.
function batch(batch: number, n = 80, probeRate = 0.3): ValueSample[] {
  return candidates.flatMap((action) =>
    Array.from({ length: n }, (_, i) => {
      const loyal = i % 2 === 0
      const favorite = loyal ? 'member' : 'cart'
      const grossCents = action === favorite ? 400 : action === 'normal' ? 100 : 80
      return {
        batch,
        action,
        candidates,
        converted: false,
        probeRate,
        baseline: 'normal',
        features: { member_progress: loyal ? 75 : 25, member_allowed: true },
        grossCents,
        netCents: grossCents - Number(action !== 'no_action') * 5,
      }
    }),
  )
}
const all = () => [...batch(1), ...batch(2), ...batch(3, 80, 0.15)]

test('V3.6 net model ranks personalized signed outcomes independently of logins and charges AI exactly once', () => {
  const p = setup()
  const layer = fitValueModel(p, all()).strata[key]
  assert(layer.ready && layer.passed)
  assert.equal(layer.converted, 0)
  assert.equal(layer.payers, 960)
  const a = scoreValue(
    p,
    layer,
    { member_progress: 75, member_allowed: false, unknown: 'holdout' },
    'normal',
  )
  const b = scoreValue(p, layer, { member_progress: 25 }, 'normal')
  assert.equal(a.recommended, 'member')
  assert.equal(b.recommended, 'cart')
  const chosen = a.scores.find((s) => s.action === 'member')!
  assert.equal(a.vsManual, chosen.value - 95 - 3)
  assert.equal(a.vsHoldout, chosen.lift - 3)
  assert(Math.abs(layer.validation.vsManual! - 297) < 1e-6)
  assert(Math.abs(layer.validation.vsHoldout! - 312) < 1e-6)
  p.experiment!.economics!.aiCostCents = 400
  const expensive = fitValueModel(p, all()).strata[key]
  assert(expensive.ready && !expensive.passed)
  assert(expensive.validation.vsManual! < 0)
  assert.equal(scoreValue(p, expensive, { member_progress: 75 }, 'normal').recommended, 'member')
})

test('V3.6 calibration and evaluation are later whole batches and a reversal vetoes promotion without refitting', () => {
  const p = setup()
  const two = [...batch(2), ...batch(1)]
  const first = fitValueModel(p, two).strata[key]
  assert(first.ready && !first.passed)
  assert.equal(first.validation.n, 0)
  const reversed = batch(3).map((r) => ({ ...r, netCents: r.action === 'normal' ? 900 : -20 }))
  const revised = fitValueModel(p, [...reversed, ...two]).strata[key]
  assert.deepEqual(revised.heads, first.heads)
  assert.equal(revised.training.through, 1)
  assert.equal(revised.calibrationBatch, 2)
  assert.equal(revised.validationBatch, 3)
  assert(revised.ready && !revised.passed)
  assert(revised.validation.vsManual! < 0)
  const drifted = fitValueModel(p, [...batch(1), ...reversed, ...batch(4)]).strata[key]
  assert(!drifted.ready && !drifted.passed)
  assert(drifted.reasons.some((x) => x.includes('偏差')))
  assert.equal(drifted.validation.vsManual, null)
})

test('V3.6 historical exploration rates affect support and estimated values even with equal row counts', () => {
  const p = setup()
  const rows = [...batch(1, 80, 0.3), ...batch(2, 80, 0.1), ...batch(3), ...batch(4)]
  for (const r of rows) {
    if (r.action === 'normal') r.netCents = r.batch === 1 ? 50 : r.batch === 2 ? 150 : 125
  }
  const layer = fitValueModel(p, rows).strata[key]
  assert(layer.passed)
  assert(Math.abs(layer.training.ess - 512) < 1e-6)
  const scores = scoreValue(p, layer, { member_progress: 75 }, 'normal').scores
  assert(Math.abs(scores.find((a) => a.action === 'normal')!.value - 125) < 1e-6)
  assert(layer.weights.max === 40)
  const distorted = all()
  distorted[0].probeRate = 0.0001
  const thin = fitValueModel(p, distorted).strata[key]
  assert(thin.training.ess < 2 && !thin.ready)
  assert(thin.reasons.some((x) => x.includes('有效样本量')))
})

test('V3.6 chronological cutoffs never move training or calibration batches back into evaluation', () => {
  const p = setup()
  const rows: ValueSample[] = []
  let training = 0,
    validation = 0
  for (let i = 1; i <= 12; i++) {
    rows.push(...batch(i, 55))
    const layer = fitValueModel(p, rows).strata[key]
    assert(layer.training.through >= training)
    assert((layer.validationBatch ?? 0) >= validation)
    training = layer.training.through
    validation = layer.validationBatch ?? 0
    if (i >= 3)
      assert(training < layer.calibrationBatch! && layer.calibrationBatch! < validation && layer.passed)
  }
})

test('V3.6 unsupported eligibility strata never borrow another layer and incomplete monetary labels block fitting', () => {
  const p = setup()
  const one = batch(1)
    .filter((r) => ['normal', 'no_action'].includes(r.action))
    .map((r) => ({ ...r, candidates: ['normal', 'no_action'] }))
  const model = fitValueModel(p, [...one, ...all()])
  assert(model.strata[key].passed)
  const layer = model.strata[JSON.stringify(['normal', 'no_action'])]
  assert(!layer.ready && !layer.passed)
  assert.throws(() => scoreValue(p, layer, {}, 'normal'), /VALUE_UNSUPPORTED/)
  const rows = all()
  rows[2].netCents = null
  const invalid = fitValueModel(p, rows).strata[key]
  assert(!invalid.ready && invalid.reasons.some((x) => x.includes('账单')))
  const pending = fitValueModel(learningCoffeebarExperiment(), all()).strata[key]
  assert(!pending.ready && pending.reasons.some((x) => x.includes('单价')))
  assert(
    !fitValueModel(
      p,
      all().map((r) => ({ ...r, probeRate: 0 })),
    ).strata[key].ready,
  )
})

test('V3.6 sparse payment or whale dominance cannot certify a high net prediction', () => {
  const p = setup()
  const sparse = all().map((r, i) => ({
    ...r,
    grossCents: i % 100 ? 0 : 20,
    netCents: i % 100 ? -5 : 15,
  }))
  const few = fitValueModel(p, sparse).strata[key]
  assert(!few.ready && few.reasons.some((x) => x.includes('支付人数')))
  const rows = all()
  rows[rows.length - 1].netCents = 1_000_000
  const whale = fitValueModel(p, rows).strata[key]
  assert(whale.ready && !whale.passed)
  assert(whale.reasons.some((x) => x.includes('占比过高')))
})

test('V3.6 preserves the option to abstain when all contact options lose money', () => {
  const p = setup()
  const rows = all().map((r) => ({ ...r, netCents: r.action === 'no_action' ? 0 : -100 }))
  const layer = fitValueModel(p, rows).strata[key]
  const score = scoreValue(p, layer, { member_progress: 25 }, 'normal')
  assert.equal(score.recommended, 'no_action')
  assert.equal(score.vsManual, 97)
  assert.equal(score.vsHoldout, -3)
  assert(!layer.passed)
})

test('V3.6 conversion learning uses the same chronological support gates without depending on financial labels', () => {
  const p = learningCoffeebarExperiment()
  p.experiment!.adaptiveLearning!.objective = 'conversion'
  const rows = all().map((r) => ({
    ...r,
    grossCents: undefined,
    netCents: null,
    converted: r.grossCents === 400,
  }))
  const layer = fitValueModel(p, rows).strata[key]
  assert(layer.ready && layer.passed)
  const decision = scoreValue(p, layer, { member_progress: 75 }, 'normal')
  assert.equal(decision.recommended, 'member')
  assert(decision.scores.every((s) => s.value >= 0 && s.value <= 1))
  assert(Math.abs(layer.validation.vsManual! - 1) < 1e-6)
  const sparse = fitValueModel(
    p,
    rows.map((r) => ({ ...r, converted: false })),
  ).strata[key]
  assert(!sparse.ready && sparse.reasons.some((x) => x.includes('有效转化')))
})
