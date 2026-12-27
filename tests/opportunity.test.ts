import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Evaluation, Score } from '../lib/domain'
import { coverage, gateEvidence } from '../lib/segment-gate'

const assignment: NonNullable<Evaluation['uplift']> = {
  candidates: ['email', 'no_action'],
  action: 'email',
  probability: 0.5,
  exploring: true,
}

test('legacy assignments retain full coverage, uniform exploration saturates at a 5% floor', () => {
  assert.equal(coverage(assignment), 1)
  assert.equal(coverage({ ...assignment, actualExploreRate: 0.05, probability: 0.025 }), 0.5)
  assert.equal(coverage({ ...assignment, actualExploreRate: 0.1, probability: 0.05 }), 1)
  assert.equal(coverage({ ...assignment, actualExploreRate: 1 }), 1)
})

test('all actions share the same coverage, even when no contact is the rarest draw', () => {
  const context = {
    candidates: ['email', 'webhook', 'no_action'],
    actualExploreRate: 0.2,
    explorationShares: { email: 0.8, webhook: 0.15, no_action: 0.05 },
  }
  for (const [action, probability, exploring] of [
    ['email', 0.96, false],
    ['email', 0.96, true],
    ['webhook', 0.03, true],
    ['no_action', 0.01, true],
  ] as const) {
    const weight = coverage({ ...context, action, probability, exploring })
    assert.ok(Math.abs(weight - 0.2) < 1e-12)
  }
})

test('invalid exploration distributions and probabilities below the floor cannot enter training', () => {
  for (const actualExploreRate of [0, -0.1, 1.01, NaN])
    assert.throws(() => coverage({ ...assignment, actualExploreRate }), /TRAINING_INVALID/)
  const context = { ...assignment, actualExploreRate: 0.2 }
  const invalidShares: Record<string, number>[] = [
    { email: 0.5 },
    { email: 1, no_action: 0 },
    { email: 0.5, no_action: 0.4 },
    { email: NaN, no_action: 0.5 },
  ]
  for (const explorationShares of invalidShares)
    assert.throws(() => coverage({ ...context, explorationShares }), /TRAINING_INVALID/)
  assert.throws(() => coverage({ ...context, probability: 0.099 }), /TRAINING_INVALID/)
})

const base: Score = { id: 'no_action', netCents: 1000, mean: 0.1, draw: 0 }
type Fold = {
  z?: number
  gain?: number
  feature?: string
  action?: string
  treated?: number
  target?: number
}

// Each block represents 100 observations. Both predictions are 1000 cents,
// so the held-out net difference comes solely from the randomized outcomes.
function block(
  evidence: ReturnType<typeof gateEvidence>,
  fold: boolean,
  { z = 2.4, gain = 2, feature = 'clicks', action = 'email', treated = 50, target = 1 }: Fold,
) {
  const term = { feature, slope: 2 * z, variance: 4, center: 5, scale: 2, low: 0, high: 10 }
  const models = { [action]: { individual: [term] } }
  const other = { ...base, id: action }
  const p = treated / 100
  evidence.observe(fold, 100 - treated, base.id, 1 - p, 1000, base, other, models, target)
  for (const noise of [-100, 100])
    evidence.observe(fold, treated / 2, action, p, 1000 + gain + noise, base, other, models, target)
}

function review(left: Fold = {}, right: Fold = {}) {
  const evidence = gateEvidence()
  block(evidence, false, left)
  block(evidence, true, right)
  return evidence.decide(100, true)
}

test('review can recover a noisy gain only with sufficient joint and per-fold slope evidence', () => {
  for (const z of [2.33, -2.33]) {
    const result = review({ z }, { z })
    assert.equal(result.enabled, true)
    assert.equal(result.gainCents, 2)
    assert.ok(result.lowerCents != null && result.lowerCents < 0)
    assert.deepEqual(result.recovered, { action: 'email', feature: 'clicks' })
    assert.equal(result.replicated, undefined)
  }
  // 2.32 * sqrt(2) < 3.29 < 2.33 * sqrt(2). A strong fold cannot
  // compensate for the other fold landing on the strict 1.645 boundary.
  assert.equal(review({ z: 2.32 }, { z: 2.32 }).enabled, false)
  assert.equal(review({ z: 4 }, { z: 1.645 }).enabled, false)
  assert.equal(review({ z: 1.646 }, { z: 4 }).enabled, true)
})

test('positive payoff alone cannot override a mismatched switch, feature or direction in review', () => {
  for (const mismatch of [{ action: 'webhook' }, { feature: 'views' }, { z: -2.4 }]) {
    const result = review({ gain: 60 }, { gain: 60, ...mismatch })
    assert.ok(result.lowerCents != null && result.lowerCents > 0)
    assert.equal(result.enabled, false)
    assert.equal(result.reason, 'no_gain')
    assert.equal(result.recovered, undefined)
  }
})

test('matched slopes cannot rescue nonpositive net gains, clear fold harm or inadequate overlap', () => {
  for (const [a, b] of [
    [0, 0],
    [-5, -5],
    [92, -88],
  ]) {
    const result = review({ gain: a }, { gain: b })
    assert.equal(result.gainCents, (a + b) / 2)
    assert.equal(result.enabled, false)
    assert.equal(result.recovered, undefined)
  }
  assert.equal(review({ treated: 10 }, { treated: 10 }).enabled, true)
  for (const treated of [8, 92]) {
    const result = review({ treated }, { treated })
    assert.equal(result.reason, 'insufficient')
    assert.equal(result.lowerCents, null)
    assert.equal(result.enabled, false)
  }
})

test('coverage weights both sides of a switch and limits per-fold effective support', () => {
  const evidence = gateEvidence()
  const target = coverage({ ...assignment, actualExploreRate: 0.025, probability: 0.0125 })
  for (const fold of [false, true]) {
    block(evidence, fold, { gain: 30 })
    block(evidence, fold, { gain: -10, target })
  }
  // Per fold: 200 raw observations, weighted mass 125, effective n = 147.06.
  const result = evidence.decide(147, true)
  assert.equal(result.n, 400)
  assert.equal(result.changed, 400)
  assert.equal(result.gainCents, 22)
  assert.equal(result.enabled, true)
  assert.equal(evidence.decide(148, true).reason, 'insufficient')
})
