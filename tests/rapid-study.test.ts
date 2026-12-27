import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  fastDesign,
  fastLabels,
  fastScenarios,
  type FastStudy,
  type Study,
} from '../lib/coffee-learning'
import { pairedDifferences } from '../lib/evaluation-stats'
import { rapidReport, rapidRows } from '../lib/rapid-report'

const read = (suffix: string) => readFileSync('docs/coffeebar-rapid' + suffix, 'utf8')
const study: FastStudy = JSON.parse(read('.json'))
const prior: Study = JSON.parse(readFileSync('docs/coffeebar-continual.json', 'utf8'))
const report = rapidReport(study, prior, fastLabels)

test('the shock and its control share complete history before the return, with no model reset', () => {
  assert.deepEqual(study.config, fastDesign)
  for (const [i, path] of study.runs.return.entries()) {
    assert.deepEqual(path.months.slice(0, 16), study.runs.fade[i].months.slice(0, 16))
    assert.deepEqual(path.months.slice(0, 8), study.runs.mixed[i].months.slice(0, 8))
    assert.equal(path.months[16].trained, study.runs.fade[i].months[16].trained)
    for (const [key, g] of Object.entries(path.months[16].groups)) {
      assert.deepEqual(g.monitor, study.runs.fade[i].months[16].groups[key].monitor)
    }
  }
  for (const id of fastScenarios)
    for (const { months } of study.runs[id]) {
      assert.equal(months[0].ai, months[0].fixedAI)
      for (const [t, m] of months.entries()) {
        assert.equal(m.anchorN, t % 6 ? months[t - 1].anchorN : m.trained)
        assert.equal(Object.keys(m.groups).length, 5)
        assert.ok(m.feedback > 0 && m.feedback <= fastDesign.batch)
        if (t) assert.equal(m.trained, months[t - 1].trained + months[t - 1].feedback)
      }
    }
})

test('each confidence interval uses 12 paired path deltas including ties, with two windows and both controls', () => {
  assert.equal(report.comparisons, 32)
  assert.equal(report.pairedTests, 14)
  for (const c of report.cases) {
    for (const [key, ref] of [
      ['stage', c.stage],
      ['fixedAI', c.frozen],
    ] as const) {
      for (const [n, window] of [
        [24, ref.full],
        [8, ref.last],
      ] as const) {
        const totals = study.runs[c.id].map(
          (p) => (p.months.slice(-n).reduce((sum, m) => sum + m.ai - m[key], 0) * 20000) / (2500 * n),
        )
        const ci = pairedDifferences(totals, 0.95, 32)
        assert.equal(window.low, ci?.low ?? null)
        assert.equal(window.high, ci?.high ?? null)
        assert.equal(window.wins, totals.filter((d) => d > 0).length)
        assert.equal(window.wins + window.losses + window.ties, 12)
        assert.equal(window.stable, window.wins >= 7 && ci !== null && ci.low > 0)
      }
      assert.equal(ref.stable, ref.full.stable && ref.last.stable)
    }
    assert.equal(c.both, c.stage.stable && c.frozen.stable)
  }
})

test('recovery keeps missed cases and checks the same segment in the permanent loss control', () => {
  const e = report.events
  assert.equal(e.cases.length, 60)
  assert.ok(e.eligible > 0)
  for (const [i, p] of study.runs.return.entries()) {
    for (const [segment, g] of Object.entries(p.months[16].groups)) {
      const hit = e.cases.find((c) => c.seed === p.seed && c.segment === segment)!
      assert.equal(hit.broad, g.monitor!.status === 'fallback')
      assert.equal(hit.eligible, hit.broad && hit.stopped !== null)
      for (const [key, path] of [
        ['back', p],
        ['flat', study.runs.fade[i]],
      ] as const) {
        const t = path.months.findIndex(
          (m, j) =>
            j > 16 &&
            m.groups[segment].on &&
            m.groups[segment].auditN! > 0 &&
            m.groups[segment].monitor?.status === 'restored',
        )
        assert.equal(hit[key].days, hit.eligible && t > 0 ? (t - 16) * 15 : null)
        if (hit[key].held) assert.ok(t > 16 && t < 23 && path.months[t + 1].groups[segment].on)
        if (hit[key].profitable) assert.ok(hit[key].held)
      }
    }
  }
  assert.equal(e.timed.at(-1)!.restored, e.restored)
  assert.equal(e.timed.at(-1)!.falseReturn, e.falseReturn)
})

test('offline tables and the evaluation center share the same 96 trajectories', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), JSON.parse(JSON.stringify(report)))
  assert.equal(rapidRows(report).length, 47)
  for (const [suffix, size] of [
    ['', 47],
    ['-periods', 2305],
    ['-recovery', 61],
  ] as const)
    assert.equal(
      read(suffix + '.csv')
        .trim()
        .split(/\r?\n/).length,
      size,
    )
  const html = read('.html')
  for (const id of fastScenarios) assert.ok(html.includes('id="case-' + id + '"'))
  assert.doesNotMatch(html, /NaN|Infinity|undefined/)
})
