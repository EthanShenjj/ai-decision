import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Continual } from '../app/evaluation-continual'
import { csv } from '../app/ui'
import { design, labels, scenarios, type Study } from '../lib/coffee-learning'
import { continualReport, continualRows } from '../lib/continual-report'
import { pairedDifferences } from '../lib/evaluation-stats'

const read = (suffix: string) => readFileSync('docs/coffeebar-continual' + suffix, 'utf8')
const study: Study = JSON.parse(read('.json'))
const report = continualReport(study, labels)

test('fresh seeds, identical randomization through the shock, and only prior settled feedback enters fits', () => {
  assert.deepEqual(study.config, { ...design, seed: 317000000 })
  for (const id of scenarios) {
    const trials = study.runs[id]
    assert.equal(trials.length, 12)
    for (const [i, p] of trials.entries()) {
      assert.equal(p.seed, 317000000 + 10007 * (i + 1))
      if (id === 'fade') {
        assert.deepEqual(p.months.slice(0, 4), study.runs.mixed[i].months.slice(0, 4))
        assert.notDeepEqual(p.months.slice(4), study.runs.mixed[i].months.slice(4))
      }
      const start = p.months[0]
      assert.equal(start.ai, start.fixedAI)
      assert.equal(start.stage, start.fixedStage)
      assert.equal(start.policyChanges, 0)
      let trained = start.trained
      assert.ok(trained > 0 && trained < 40000)
      for (const [j, m] of p.months.entries()) {
        assert.equal(m.trained, trained)
        trained += m.feedback
        assert.ok(m.feedback > 0 && m.feedback <= 5000)
        assert.ok(m.explored <= m.feedback)
        const groups = Object.values(m.groups)
        assert.equal(groups.length, 5)
        assert.equal(
          groups.reduce((v, g) => v + g.eligible, 0),
          m.feedback,
        )
        assert.ok(groups.reduce((v, g) => v + g.probes!, 0) <= m.explored)
        for (const g of groups) {
          assert.ok(g.probes! <= g.auditN! && g.auditN! <= g.eligible)
          const monitor = g.monitor!
          assert.ok(monitor.weight > 0 && monitor.weight <= 1)
          assert.ok(monitor.exploration >= 0 && monitor.exploration <= 0.1)
          if (!j) assert.equal(monitor.n + monitor.responseN, 0)
          if (monitor.status === 'fallback') assert.ok(!g.on)
          else assert.equal(g.fallbackChanges, 0)
          if (monitor.status === 'restored') assert.ok(g.on && monitor.trigger === 'positive')
        }
      }
    }
  }
})

test('each contrast is paired by trajectory and both windows must pass independently', () => {
  assert.equal(report.comparisons, 14)
  for (const c of report.cases) {
    assert.equal(c.all.total, 480)
    assert.equal(c.late.total, 240)
    assert.equal(c.stable, c.full.stable && c.end.stable)
    for (const [from, key, r] of [
      [0, 'stage', c.full],
      [4, 'stage', c.end],
      [0, 'fixedAI', c.learning],
      [4, 'fixedAI', c.learningEnd],
      [0, 'shadow', c.shadow],
      [4, 'shadow', c.shadowEnd],
    ] as const) {
      const deltas = study.runs[c.id].map(
        (t) => t.months.slice(from).reduce((v, m) => v + m.ai - m[key]!, 0) / (from ? 1 : 2),
      )
      const ci = pairedDifferences(deltas, 0.95, 14)
      assert.equal(r.wins, deltas.filter((v) => v > 0).length)
      assert.equal(r.wins + r.ties + r.losses, 12)
      assert.equal(r.low, ci?.low ?? null)
      assert.equal(r.high, ci?.high ?? null)
      assert.equal(r.stable, !!(r.wins >= 7 && ci && ci.low > 0))
    }
    assert.equal(
      c.all.probes,
      c.breakdown.reduce((v, g) => v + g.probes, 0),
    )
    assert.equal(
      c.all.paused,
      c.trend.reduce((v, m) => v + m.paused, 0),
    )
    assert.ok(Math.abs(c.all.shadowGain - c.shadow.mean) < 1e-6)
  }
})

test('report, monthly settlement and per-group monitoring downloads reflect the same live study', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), report)
  assert.equal(read('.csv'), '\uFEFF' + csv(continualRows(report)) + '\n')
  assert.equal(read('-months.csv').trim().split('\n').length, 673)
  assert.equal(read('-groups.csv').trim().split('\n').length, 3361)
  const html = renderToStaticMarkup(createElement(Continual, { report }))
  assert.doesNotMatch(html, /undefined|NaN|Infinity/)
  assert.ok(read('.html').includes(html))
})
