import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareMeans,
  pairedDifferences,
  planSamples,
  standardDeviation,
  type Stats,
} from '../lib/evaluation-stats'

function stats(...values: number[]): Stats {
  return {
    n: values.length,
    sum: values.reduce((s, x) => s + x, 0),
    sumSquares: values.reduce((s, x) => s + x * x, 0),
  }
}
function close(value: number, expected: number, tolerance = 1e-9) {
  assert.ok(Math.abs(value - expected) < tolerance, `expected ${expected}, got ${value}`)
}

const a = stats(1040, 1089, 971, 846, 883, 1107, 725, 1177)
const b = stats(930, 800, 850, 755, 720, 1230, 871, 696, 810, 480, 730)

test('paired inference keeps tied rounds and uses one difference per independent run', () => {
  // With two rounds, the Student t law is Cauchy. Mean and standard error are both 1.
  const r = pairedDifferences([0, 2], 0.95, 1)!
  close(r.delta, 1)
  close(r.p, 0.5)
  close(r.low, 1 - Math.tan(0.475 * Math.PI))
  close(r.high, 1 + Math.tan(0.475 * Math.PI))
  assert.equal(r.significant, false)
  const balanced = pairedDifferences([-20, 0, 20], 0.99, 5)!
  assert.equal(balanced.p, 1)
  assert.equal(balanced.adjustedP, 1)
  close(balanced.low, -balanced.high)
})

test('paired Bonferroni intervals and p-values use n minus one degrees of freedom', () => {
  // For df 2 the two-sided p-value is 1 - |t| / sqrt(2 + t²).
  const d = [300, 400, 500]
  const single = pairedDifferences(d, 0.95, 1)!
  const multiple = pairedDifferences(d, 0.95, 3)!
  close(single.p, 1 - Math.sqrt(48 / 50), 1e-12)
  assert.equal(single.significant, true)
  close(multiple.delta, 400)
  close(multiple.p, single.p)
  close(multiple.adjustedP, 3 * single.p)
  const q = 0.05 / 3
  const margin = 100 * Math.sqrt((2 * (1 - q) ** 2) / (3 * q * (2 - q)))
  close(multiple.low, 400 - margin)
  close(multiple.high, 400 + margin)
  assert.equal(multiple.significant, false)
  const reverse = pairedDifferences(
    d.map((v) => -v),
    0.95,
    3,
  )!
  close(reverse.delta, -multiple.delta)
  close(reverse.low, -multiple.high)
  close(reverse.p, multiple.p)
})

test('paired inference rejects incomplete, constant and non-finite differences', () => {
  for (const deltas of [[], [1], [0, 0], [0.1, 0.1, 0.1], [1, 2, NaN], [1, Infinity], [1e300, -1e300]])
    assert.equal(pairedDifferences(deltas, 0.95, 1), null)
  const large = pairedDifferences([1e12, 1e12 + 2], 0.95, 1)!
  assert.equal(large.delta, 1e12 + 1)
  assert.ok(large.low < large.delta && large.high > large.delta)
  assert.ok(large.p >= 0 && large.p < 1e-10)
})

test('Welch retains fractional degrees of freedom and reports a minus b in cents', () => {
  // Independent reference: Simpson integration of the t density at df 16.600232438891336.
  const r = compareMeans(a, b, 0.95, 1)!
  close(r.delta, 173.2045454545455)
  close(r.low, 10.041183430181)
  close(r.high, 336.36790747891)
  close(r.p, 0.038798824016723, 1e-12)
  assert.equal(r.significant, true)
  assert.equal(r.adjustedP, r.p)
  const reverse = compareMeans(b, a, 0.95, 1)!
  close(reverse.delta, -r.delta)
  close(reverse.low, -r.high)
  close(reverse.high, -r.low)
  close(reverse.p, r.p)
  assert.equal(reverse.significant, true)
})

test('Bonferroni widens the interval and adjusts p without changing the estimate', () => {
  const r = compareMeans(a, b, 0.95, 3)!
  close(r.delta, 173.2045454545455)
  close(r.low, -32.278378778704)
  close(r.high, 378.687469687795)
  close(r.p, 0.038798824016723, 1e-12)
  close(r.adjustedP, 3 * r.p)
  assert.equal(r.significant, false)
  const equal = compareMeans(a, a, 0.95, 3)!
  assert.equal(equal.p, 1)
  assert.equal(equal.adjustedP, 1)
  assert.equal(equal.significant, false)
})

test('two observations per arm use the exact heavy tails and large groups approach normal', () => {
  const small = compareMeans(stats(-1, 0), stats(0, 1), 0.95, 1)!
  // df 2 gives p = 1 - |t| / sqrt(2 + t²).
  close(small.p, 1 - Math.SQRT1_2, 1e-12)
  close(small.low, -4.042434922296655)
  assert.equal(small.significant, false)
  const n = 1_000_000_000
  const large = { n, sum: 0, sumSquares: (n - 1) * 10000 }
  const margin = compareMeans(large, large, 0.95, 1)!.high
  close(margin / Math.sqrt(20000 / n), 1.95996398454, 1e-8)
  const far = compareMeans(large, { ...large, sum: n, sumSquares: large.sumSquares + n }, 0.95, 1)!
  assert.equal(far.significant, true)
  assert.ok(far.p >= 0 && far.p < 1e-20)
})

test('missing, impossible and constant outcomes never claim a significant difference', () => {
  assert.equal(standardDeviation(stats(-100, 0, 100)), 100)
  assert.equal(standardDeviation(stats(0, 0, 0)), 0)
  for (const bad of [
    stats(),
    stats(1),
    { ...a, n: 2.5 },
    { ...a, sumSquares: -1 },
    { ...a, sumSquares: Infinity },
    { ...a, sum: NaN },
    { ...a, sumSquares: 0 },
  ]) {
    assert.equal(standardDeviation(bad), null)
    assert.equal(compareMeans(bad, b, 0.95, 1), null)
  }
  assert.equal(compareMeans(a, stats(0, 0, 0), 0.95, 1), null)
  assert.equal(compareMeans(stats(-100, -100), stats(100, 100), 0.95, 1), null)
})

test('sample planning rounds up per group and uses family confidence and one-sided power', () => {
  // z(.975)=1.95996398, z(.8)=0.84162123, z(1-.05/6)=2.39397980
  assert.equal(planSamples(1000, 50, 0.95, 0.8, 1), 6280)
  assert.equal(planSamples(1000, 50, 0.95, 0.8, 3), 8376)
  assert.equal(planSamples(100, 5, 0.95, 0.8, 3), 8376)
  assert.equal(planSamples(1, 10000, 0.95, 0.5, 1), 2)
  assert.ok(planSamples(1000, 50, 0.95, 0.9, 3) > 8376)
})

test('invalid configurations and unrepresentable sample sizes fail explicitly', () => {
  for (const [confidence, comparisons] of [
    [0, 1],
    [1, 1],
    [NaN, 1],
    [0.95, 0],
    [0.95, 1.5],
  ]) {
    assert.throws(() => planSamples(100, 1, confidence, 0.8, comparisons), RangeError)
    assert.throws(() => compareMeans(a, b, confidence, comparisons), RangeError)
    assert.throws(() => pairedDifferences([1, 2], confidence, comparisons), RangeError)
  }
  for (const invalid of [0, -1, Infinity, NaN]) {
    assert.throws(() => planSamples(invalid, 1, 0.95, 0.8, 1), RangeError)
    assert.throws(() => planSamples(100, invalid, 0.95, 0.8, 1), RangeError)
  }
  for (const power of [0.49, 1, NaN])
    assert.throws(() => planSamples(100, 1, 0.95, power, 1), RangeError)
  assert.throws(() => planSamples(1e12, 1, 0.95, 0.8, 1), RangeError)
})
