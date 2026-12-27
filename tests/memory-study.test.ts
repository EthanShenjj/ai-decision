import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  fastDesign,
  fastLabels,
  fastScenarios,
  memoryDesign,
  type MemoryStudy,
} from '../lib/coffee-learning'
import { memoryReport, memoryRows } from '../lib/memory-report'
import { pairedDifferences } from '../lib/evaluation-stats'
import { csv } from '../app/ui'

const read = (suffix: string) => readFileSync('docs/coffeebar-memory' + suffix, 'utf8')
const study: MemoryStudy = JSON.parse(read('.json'))
const r = memoryReport(study, fastLabels)
const n = study.config.paths
const total = (a: number[]) => a.reduce((x, y) => x + y, 0)

test('new draws, fresh state per path, matched frozen controls, no lookahead or reset during return', () => {
  assert.deepEqual(study.config, memoryDesign)
  const oldSeeds = new Set<number>()
  for (let i = 0; i < fastDesign.paths; i++)
    for (let m = 0; m <= 12; m++) oldSeeds.add(fastDesign.seed + 10007 * (i + 1) + m * 100)
  assert.equal(n, 12)
  for (const id of fastScenarios)
    for (const p of study.runs[id]) {
      for (let m = 0; m <= 12; m++) assert.ok(!oldSeeds.has(p.seed + 100 * m))
      assert.equal(p.months[0].policyChanges, 0)
      for (const [t, row] of p.months.entries()) {
        if (t) assert.equal(row.trained, p.months[t - 1].trained + p.months[t - 1].feedback)
        for (const [name, g] of Object.entries(row.groups)) {
          const a = g.monitor!.memory!
          if (t < 6) assert.equal(a.saved, undefined)
          const previous = p.months[t - 1]?.groups[name]
          const expected =
            t % 6 === 0 || previous.monitor!.status === 'fallback'
              ? 0
              : previous.monitor!.memory!.compared + previous.contests!
          assert.equal(a.compared, expected)
          if (a.lowerCents !== null) assert.ok(a.compared >= 100)
          if (a.saved && a.selected === 'current') assert.ok(a.lowerCents! > 0)
          if (a.review !== 'none') {
            assert.equal(g.contests, 0)
            assert.equal(g.on, false)
            assert.ok(Math.abs(g.monitor!.exploration - (a.review === 'verify' ? 0.065 : 0.025)) < 1e-10)
          }
        }
      }
    }
  for (const [i, p] of study.runs.return.entries()) {
    assert.deepEqual(p.months.slice(0, 8), study.runs.mixed[i].months.slice(0, 8))
    assert.deepEqual(p.months.slice(0, 16), study.runs.fade[i].months.slice(0, 16))
    for (const [name, g] of Object.entries(p.months[16].groups)) {
      assert.deepEqual(g.monitor, study.runs.fade[i].months[16].groups[name].monitor)
    }
    for (const id of ['fade', 'return'] as const)
      for (const [t, m] of study.runs[id][i].months.entries())
        for (const key of ['stage', 'fixedAI', 'feedback', 'fixedStage'] as const)
          assert.equal(m[key], study.prior[id][i].months[t][key])
  }
})

test('all 32 main windows use independent paired paths including ties, separate from 5 secondary comparisons', () => {
  assert.equal(r.comparisons, 32)
  assert.equal(r.prior.length, 5)
  for (const v of r.cases) {
    for (const [key, result] of [
      ['stage', v.stage],
      ['fixedAI', v.frozen],
    ] as const) {
      for (const [size, res] of [
        [24, result.full],
        [8, result.last],
      ] as const) {
        const differences = study.runs[v.id].map(
          (p) => (total(p.months.slice(-size).map((m) => m.ai - m[key])) * 20000) / (2500 * size),
        )
        const ci = pairedDifferences(differences, 0.95, 32)
        assert.equal(res.wins, differences.filter((x) => x > 0).length)
        assert.equal(res.ties, differences.filter((x) => x === 0).length)
        assert.equal(res.wins + res.losses + res.ties, n)
        assert.equal(res.low, ci?.low ?? null)
        assert.equal(res.high, ci?.high ?? null)
        assert.equal(res.stable, !!ci && ci.low > 0 && res.wins > 6)
      }
      assert.equal(result.stable, result.full.stable && result.last.stable)
    }
    assert.equal(v.both, v.stage.stable && v.frozen.stable)
  }
  for (const { id, start, end, effect } of r.prior) {
    const d = study.runs[id].map(
      (p, i) =>
        (total(p.months.map((m, t) => m.ai - study.prior[id][i].months[t].ai).slice(start, end)) *
          20000) /
        ((end - start) * 2500),
    )
    const expected = pairedDifferences(d, 0.95, 5)
    assert.equal(effect.low, expected?.low ?? null)
    assert.equal(effect.mean, total(d) / 12)
  }
})

test('recovery includes non-responders, paired false returns, and only sustained reactivation with disagreements', () => {
  assert.equal(r.events.rows.length, 60)
  const matched = r.events.rows.filter((x) => x.current.eligible && x.previous.eligible)
  assert.equal(r.events.common, matched.length)
  for (const side of ['current', 'previous'] as const) {
    const stats = r.events[side]
    const arm = side === 'current' ? study.runs : study.prior
    for (const row of r.events.rows) {
      const x = row[side]
      const groups = (id: 'return' | 'fade') =>
        arm[id].find((p) => p.seed === x.seed)!.months.map((m) => m.groups[x.segment])
      const flat = groups('fade')
      assert.equal(
        x.eligible,
        flat[8].on && flat[8].auditN! > 0 && flat[16].monitor!.status === 'fallback',
      )
      for (const [id, value] of [
        ['return', x.back],
        ['fade', x.flat],
      ] as const) {
        const series = groups(id)
        const k = series.findIndex(
          (g, t) => t > 16 && g.on && g.auditN! > 0 && g.monitor?.status === 'restored',
        )
        assert.equal(value.days, x.eligible && k >= 0 ? (k - 16) * 15 : null)
        assert.equal(
          value.held,
          value.days !== null && k < 23 && series[k + 1].on && series[k + 1].auditN! > 0,
        )
      }
    }
    assert.equal(stats.restored, stats.timed.at(-1)!.restored)
    assert.equal(stats.falseReturn, stats.timed.at(-1)!.falseReturn)
    assert.equal(
      stats.meanWait,
      matched.length ? total(matched.map((x) => x[side].back.days ?? 105)) / matched.length : null,
    )
  }
})

test('pause reviews use their own eligible denominator and actual exploration cost is never deducted twice', () => {
  for (const c of r.cases) {
    const m = study.runs[c.id].flatMap((p) => p.months)
    const paused = m
      .flatMap((row) => Object.values(row.groups))
      .filter((g) => g.monitor?.status === 'fallback')
    const eligible = total(paused.map((g) => g.eligible))
    assert.equal(c.all.reviewEligible, eligible)
    assert.equal(c.all.reviewRate, eligible ? total(paused.map((g) => g.reviewDraws!)) / eligible : null)
    assert.ok(Math.abs(c.all.reviewCost - total(paused.map((g) => g.reviewCost!)) / 36) < 1e-6)
    assert.ok(Math.abs(c.stage.full.mean - total(m.map((row) => row.ai - row.stage)) / 36) < 1e-6)
    assert.equal(c.all.currentPeriods + c.all.historyPeriods, c.all.contestPeriods)
    assert.ok(c.all.currentPeriods <= c.all.supported)
  }
})

test('summary, four CSV exports and offline report reproduce the same archived paths', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), JSON.parse(JSON.stringify(r)))
  assert.equal(read('.csv').trim(), csv(memoryRows(r)))
  for (const [name, len] of [
    ['', 38],
    ['-periods', 2881],
    ['-groups', 14401],
    ['-recovery', 121],
  ] as const)
    assert.equal(
      read(name + '.csv')
        .trim()
        .split('\n').length,
      len,
    )
  const html = read('.html')
  for (const key of fastScenarios) assert.ok(html.includes('id="case-' + key + '"'))
  assert.doesNotMatch(html, /NaN|Infinity|undefined/)
})
