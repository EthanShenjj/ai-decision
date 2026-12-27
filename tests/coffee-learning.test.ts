import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { design, labels, months, scenarios, type Study } from '../lib/coffee-learning'
import { learningRows, summarize } from '../lib/learning-report'
import { pairedDifferences } from '../lib/evaluation-stats'
import { individualPolicy } from '../lib/coffeebar-simulation'
import { schema } from '../lib/domain'
import { csv } from '../app/ui'

const audit = (suffix: string) => readFileSync('docs/coffeebar-learning' + suffix, 'utf8')
const study: Study = JSON.parse(audit('.json'))
const report = summarize(study, labels)

test('recovery requires the automatic segment policy and is opt-in', () => {
  const enabled = individualPolicy(1000, true)
  assert.equal(enabled.revenue?.uplift?.recover, undefined)
  const set = (autoSegment: boolean) =>
    schema.safeParse({
      ...enabled,
      revenue: {
        ...enabled.revenue,
        uplift: { ...enabled.revenue!.uplift, recover: true, autoSegment },
      },
    })
  assert.equal(set(true).success, true)
  assert.equal(set(false).success, false)
})

test('feedback from a completed period enters the following fit and the simulation is deterministic', () => {
  const small = { ...design, warm: 1300, periods: 2, batch: 160 }
  const path = () => [...months('mixed', 15249, small)]
  const [a, b] = path()
  assert.deepEqual(path(), [a, b])
  assert.equal(a.ai, a.fixedAI)
  assert.equal(a.stage, a.fixedStage)
  assert.ok(a.feedback > 0 && a.feedback <= small.batch)
  assert.equal(b.trained, a.trained + a.feedback)
})

test('only settled, eligible assignments accumulate and frozen controls match at entry', () => {
  assert.deepEqual(study.config, design)
  for (const id of scenarios) {
    const paths = study.runs[id]
    assert.equal(paths.length, design.paths)
    for (const [i, p] of paths.entries()) {
      assert.equal(p.seed, design.seed + 10007 * (i + 1))
      assert.equal(p.months.length, design.periods)
      const first = p.months[0]
      assert.equal(first.ai, first.fixedAI)
      assert.equal(first.stage, first.fixedStage)
      assert.equal(first.policyChanges + first.stageChanges, 0)
      assert.ok(first.trained > 0 && first.trained < design.warm)
      let trained = first.trained
      for (const row of p.months) {
        assert.equal(row.trained, trained)
        const groups = Object.values(row.groups)
        assert.equal(groups.length, 5)
        assert.equal(
          groups.reduce((n, v) => n + v.eligible, 0),
          row.feedback,
        )
        assert.ok(
          row.feedback <= design.batch && row.feedbackWeight > 0 && row.feedbackWeight <= row.feedback,
        )
        assert.ok(row.explored <= row.feedback)
        assert.ok(groups.every((g) => !g.before || g.on))
        if (groups.every((g) => g.on === g.before)) assert.equal(row.ai, row.oldGate)
        trained += row.feedback
      }
    }
  }
  for (const [i, p] of study.runs.fade.entries()) {
    assert.deepEqual(p.months.slice(0, 4), study.runs.mixed[i].months.slice(0, 4))
    assert.notDeepEqual(p.months.slice(4), study.runs.mixed[i].months.slice(4))
  }
})

test('both windows compare 12 independent paths, correct for 14 tests and preserve misses and false starts', () => {
  assert.equal(report.comparisons, 14)
  for (const s of report.cases) {
    const paths = study.runs[s.id]
    for (const [start, result] of [
      [0, s.full],
      [4, s.end],
    ] as const) {
      const paired = paths.map(
        (p) => p.months.slice(start).reduce((n, r) => n + r.ai - r.stage, 0) * (start ? 1 : 0.5),
      )
      const test = pairedDifferences(paired, 0.95, 14)
      assert.equal(result.low, test?.low ?? null)
      assert.equal(result.high, test?.high ?? null)
      assert.equal(result.wins + result.ties + result.losses, 12)
      assert.equal(result.wins, paired.filter((d) => d > 0).length)
      assert.equal(result.stable, !!test && test.low > 0 && result.wins > 6)
    }
    assert.equal(s.stable, s.full.stable && s.end.stable)
    for (const [i, month] of s.byMonth.entries()) {
      const diff = paths.reduce((n, p) => n + p.months[i].ai - p.months[i].oldGate, 0)
      assert.ok(Math.abs(month.reviewGain - diff / 3) < 1e-6)
    }
    const d = s.opportunity
    const g = paths.flatMap((p) => p.months.flatMap((m) => Object.values(m.groups)))
    assert.equal(d.count, 480)
    assert.equal(d.positive, g.filter((v) => v.benefit > 1e-6).length)
    assert.equal(d.review.missed, g.filter((v) => v.benefit > 1e-6 && !v.on).length)
    assert.equal(d.review.wrong, g.filter((v) => v.benefit <= 1e-6 && v.on).length)
    assert.equal(d.review.active, d.positive - d.review.missed + d.review.wrong)
    assert.ok(d.review.missed <= d.original.missed)
  }
  assert.ok(report.cases.some((s) => s.opportunity.review.missed < s.opportunity.original.missed))
})

test('summary, CSV and raw archive agree, incomplete paths and duplicate seeds are rejected', () => {
  assert.deepEqual(JSON.parse(audit('-summary.json')), report)
  assert.equal(audit('.csv'), '\uFEFF' + csv(learningRows(report)) + '\n')
  assert.equal(audit('-months.csv').trim().split('\n').length, 673)
  const mixed = study.runs.mixed.slice(1)
  const withPaths = (p: typeof mixed) =>
    summarize({ ...study, runs: { ...study.runs, mixed: p } }, labels)
  assert.throws(() => withPaths(mixed))
  assert.throws(() => withPaths([...mixed, mixed[0]]))
})
