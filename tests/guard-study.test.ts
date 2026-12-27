import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  guardDesign,
  guardLabels,
  guardPairs,
  guardScenarios,
  memoryDesign,
  type GuardStudy,
} from '../lib/coffee-learning'
import { guardReport, guardRows } from '../lib/guard-report'
import { pairedDifferences } from '../lib/evaluation-stats'
import { csv } from '../app/ui'

const read = (suffix: string) => readFileSync('docs/coffeebar-guard' + suffix, 'utf8')
const study: GuardStudy = JSON.parse(read('.json'))
const r = guardReport(study, guardLabels)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b)

test('fresh 12-month draws, frozen protected snapshot, separate policies, and matched version controls', () => {
  assert.deepEqual(study.config, guardDesign)
  assert.equal(guardScenarios.length, 9)
  assert.equal(guardPairs.length, 4)
  const earlier = new Set<number>()
  for (let i = 1; i <= 12; i++)
    for (let j = 0; j <= 12; j++) earlier.add(memoryDesign.seed + 10007 * i + 100 * j)
  for (const id of guardScenarios) {
    assert.equal(new Set(study.runs[id].map((p) => p.seed)).size, 12)
    for (const path of study.runs[id]) {
      for (let j = 0; j <= 12; j++) assert.ok(!earlier.has(path.seed + j * 100))
      assert.equal(path.months.length, 24)
      assert.equal(path.months[0].policyChanges, 0)
      assert.equal(path.months[0].ai, path.months[0].fixedAI)
      for (const [t, m] of path.months.entries()) {
        if (t) assert.equal(m.trained, path.months[t - 1].trained + path.months[t - 1].feedback)
        assert.equal(m.anchorN, t % 6 ? path.months[t - 1].anchorN : m.trained)
        for (const [segment, g] of Object.entries(m.groups)) {
          const a = g.guard!,
            monitor = g.monitor!
          if (t === 0) {
            assert.equal((monitor.actions && Object.keys(monitor.actions).length) || 0, 0)
            assert.equal(a.switched.decay + a.switched.stop, 0)
          }
          // Since the latest update can only use previously settled decisions, every
          // n must equal the last 3 or 6 batches of this segment's realized arm.
          for (const [action, state] of Object.entries(monitor.actions ?? {})) {
            const count = (k: number) =>
              sum(
                path.months
                  .slice(Math.max(0, t - k), t)
                  .map((p) => p.groups[segment].guard!.assigned[action] ?? 0),
              )
            assert.equal(state.n, count(3) >= 100 ? count(3) : count(6))
            if (state.status !== 'watch') assert.ok(state.n >= 100)
          }
          assert.equal(sum(Object.values(a.assigned)), g.eligible)
          assert.ok(a.targeted <= g.contests!)
          assert.ok(a.targetMass <= g.contests! * 0.1 + 1e-6)
          if (monitor.status === 'fallback') assert.equal(a.targetMass, 0)
        }
      }
    }
  }
  for (const id of guardPairs)
    for (const [i, p] of study.prior[id].entries()) {
      const now = study.runs[id][i]
      assert.equal(now.seed, p.seed)
      for (const [j, m] of p.months.entries()) {
        for (const k of ['stage', 'fixedStage', 'feedback'] as const)
          assert.equal(m[k], now.months[j][k])
        for (const g of Object.values(m.groups)) assert.equal(g.monitor?.actions, undefined)
      }
    }
  assert.ok(
    study.runs.base.some((p, i) => p.months[0].fixedAI !== study.prior.base[i].months[0].fixedAI),
  )
})

test('return has no advance information and no model reset, stress starts with an unaltered policy', () => {
  for (const side of [study.runs, study.prior]) {
    for (const [i, path] of side.return.entries()) {
      const flat = side.fade[i].months
      assert.deepEqual(flat.slice(0, 16), path.months.slice(0, 16))
      for (const [name, g] of Object.entries(flat[16].groups))
        assert.deepEqual(g.monitor, path.months[16].groups[name].monitor)
    }
  }
  for (const [i, p] of study.runs.fade.entries())
    assert.deepEqual(p.months.slice(0, 8), study.runs.mixed[i].months.slice(0, 8))
  for (const arm of r.stress) {
    assert.equal(arm.cases.length, 12)
    assert.equal(arm.periods.length, 16)
    assert.equal(sum(arm.periods.map((p) => p.assigned)), arm.after + arm.last)
    assert.ok(arm.periods.every((p) => p.underMinimum + p.stopped <= study.config.paths))
    for (const [i, event] of arm.cases.entries()) {
      const actual = study.runs.shock[i].months
      const j = actual.findIndex(
        (m, t) =>
          t > 8 && (m.groups[arm.segment].monitor!.actions?.[arm.id]?.status ?? 'watch') !== 'watch',
      )
      assert.equal(event.first, j < 0 ? null : (j - 8) * 15)
      assert.equal(
        event.last,
        sum(actual.slice(-8).map((m) => m.groups[arm.segment].guard!.assigned[arm.id] ?? 0)),
      )
    }
  }
})

test('32 paired primary comparisons, 4 stress estimates and 8 old-version contrasts use separate families', () => {
  assert.equal(r.primary, 32)
  assert.equal(r.stressTests, 4)
  assert.equal(r.pairedTests, 8)
  for (const s of r.cases) {
    for (const [ref, key] of [
      [s.stage, 'stage'],
      [s.frozen, 'fixedAI'],
    ] as const) {
      for (const [w, v] of [
        [24, ref.full],
        [8, ref.last],
      ] as const) {
        const deltas = study.runs[s.id].map(
          (p) => (sum(p.months.slice(-w).map((m) => m.ai - m[key])) * 20000) / (w * 2500),
        )
        const ci = pairedDifferences(deltas, 0.95, s.id === 'shock' ? 4 : 32)
        assert.equal(v.low, ci?.low ?? null)
        assert.equal(v.high, ci?.high ?? null)
        assert.equal(v.wins, deltas.filter((x) => x > 0).length)
        assert.equal(v.wins + v.ties + v.losses, 12)
        assert.equal(v.stable, !!ci && ci.low > 0 && v.wins >= 7)
      }
      assert.equal(ref.stable, ref.full.stable && ref.last.stable)
    }
    assert.equal(s.both, s.stage.stable && s.frozen.stable)
    close(sum(s.groups.map((g) => g.stage)), s.stage.full.mean)
    close(sum(s.groups.map((g) => g.frozen)), s.frozen.full.mean)
    assert.equal(sum(s.groups.map((g) => g.switches)), s.all.switches)
    assert.equal(s.all.switches, s.all.margin + s.all.decay + s.all.stop)
    assert.ok(s.all.alerts <= s.all.observed)
    assert.ok(s.all.currentPeriods <= s.all.supported)
  }
  for (const p of r.prior) {
    const a = r.cases.find((s) => s.id === p.id)!.all
    close(sum(p.contributions.map((g) => g.net)), p.full.mean)
    close(sum(p.contributions.map((g) => g.gross - g.net)), a.spend - p.previous.spend)
    assert.equal(sum(p.contributions.map((g) => g.gift)), a.gift - p.previous.gift)
    for (const [w, v] of [
      [24, p.full],
      [8, p.last],
    ] as const) {
      const deltas = study.runs[p.id].map(
        (x, i) =>
          (sum(x.months.map((m, t) => m.ai - study.prior[p.id][i].months[t].ai).slice(-w)) * 20000) /
          (w * 2500),
      )
      const ci = pairedDifferences(deltas, 0.95, 8)
      assert.equal(v.low, ci?.low ?? null)
      close(v.mean, sum(deltas) / 12)
    }
  }
})

test('offline report, downloads and all group records reconcile to the raw ledger', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), JSON.parse(JSON.stringify(r)))
  assert.equal(read('.csv').trim(), csv(guardRows(r)))
  for (const [name, n] of [
    ['', 45],
    ['-periods', 3745],
    ['-groups', 18721],
    ['-changes', 21],
    ['-shock', 37],
    ['-shock-periods', 49],
  ] as const)
    assert.equal(
      read(name + '.csv')
        .trim()
        .split('\n').length,
      n,
    )
  const html = read('.html')
  for (const key of guardScenarios) assert.ok(html.includes('id="case-' + key + '"'))
  assert.doesNotMatch(html, /NaN|Infinity|undefined/)
})
