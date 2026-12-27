import { test } from 'node:test'
import assert from 'node:assert/strict'
import archive from '../docs/coffeebar-evaluation.json'
import { type EvaluationRun, emptyArm, recordOutcome } from '../lib/evaluation'
import { analyze, evaluationRows, samplePlan } from '../lib/evaluation-report'

const run = archive as EvaluationRun
test('fixed-horizon verdicts use mutually exclusive assignments, not the paired simulation', () => {
  const report = analyze(run, 0, 1, 0.95)
  assert.equal(report.total, 400000)
  assert.equal(report.pairs, 10)
  assert.equal(report.a.n, 80000)
  assert.equal(report.main.verdict, '差异不显著')
  assert.equal(report.main.test!.adjustedP, 1)
  assert.ok(report.main.test!.low < 0 && report.main.test!.high > 0)
  assert.ok(Math.abs(report.main.delta - 4.0622125) < 1e-8)
  assert.equal(report.vs.find((v) => v.b.id === 'rules')?.verdict, '显著更高')
  assert.equal(report.vs.find((v) => v.b.id === 'none')?.verdict, '显著更高')
  assert.equal(analyze(run, 4, 2, 0.95).main.verdict, '差异不显著')
  const reverse = analyze(run, 1, 0, 0.95)
  assert.equal(reverse.main.delta, -report.main.delta)
  assert.equal(reverse.main.test!.adjustedP, report.main.test!.adjustedP)
  assert.equal(reverse.vs.length, 4)
  assert.throws(() => analyze(run, 0, 0, 0.95), RangeError)
  assert.ok(evaluationRows(run, report).some((row) => row[0] === '高频熟客'))
})

test('a real trial has no simulated data, spurious significance or ratio over nonpositive earnings', () => {
  const a = emptyArm('A', '原策略')
  const b = emptyArm('B', '参照策略')
  for (let i = 0; i < 4; i++) {
    recordOutcome(a, 100 * i, 20)
    recordOutcome(b, 0, 20)
  }
  const data: EvaluationRun = { kind: 'import', arms: [a, b], seed: 42, name: '实验' }
  const report = analyze(data, 0, 1, 0.95)
  assert.equal(report.pairs, 1)
  assert.equal(report.main.relative, null)
  assert.equal(report.main.test, null)
  assert.equal(report.main.verdict, '无法检验')
  assert.doesNotMatch(JSON.stringify(evaluationRows(data, report)), /模拟|Regret|NaN|Infinity/)
})

test('sample size varies with MDE, baseline noise and the planned comparison family', () => {
  const sd = analyze(run, 0, 1, 0.95).sd!
  assert.deepEqual(samplePlan(sd, 20, 0.95, 0.8, 5), { perArm: 152999, total: 764995 })
  assert.equal(samplePlan(sd, 20, 0.95, 0.8, 2)?.perArm, 90205)
  assert.equal(samplePlan(sd, 5, 0.95, 0.8, 5)?.perArm, 2447982)
  for (const value of [0, -1, NaN, Infinity, 1e-40])
    assert.equal(samplePlan(sd, value, 0.95, 0.8, 5), null)
  assert.equal(samplePlan(0, 1, 0.95, 0.8, 5), null)
})
