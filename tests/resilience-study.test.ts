import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  months,
  guardDesign,
  resilienceDesign,
  resilienceLabels,
  resiliencePairs,
  resilienceScenarios,
  type Branch,
  type ResilienceStudy,
  type ResilienceScenario,
} from '../lib/coffee-learning'
import { pairedDifferences } from '../lib/evaluation-stats'
import { resilienceReport, resilienceRows } from '../lib/resilience-report'
import { csv } from '../app/ui'
import { locked } from '../lib/resilience'

const read = (suffix: string) => readFileSync('docs/coffeebar-resilience' + suffix, 'utf8')
const study: ResilienceStudy = JSON.parse(read('.json'))
const r = resilienceReport(study, resilienceLabels, resiliencePairs)
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b)
const sum = (xs: number[]) => xs.reduce((n, x) => n + x, 0)

test('branching saves CPU without changing any pre-draw state, feedback or assignment', () => {
  const config = { ...resilienceDesign, batch: 80, warm: 850 }
  for (const [source, follow] of [
    ['mixed', 'fade'],
    ['fade', 'return'],
    ['shock', 'rebound'],
  ] as const) {
    let from!: Branch
    const run = (id: ResilienceScenario, branch?: Parameters<typeof months>[7]) => [
      ...months(id, 108856, config, true, true, 'resilience', undefined, branch),
    ]
    const initial = run(source, { save: (st) => (from = st) })
    const actual = initial.slice(0, from.next).concat(run(follow, { from }))
    assert.deepEqual(actual, run(follow))
    assert.throws(() => run(source, { from }), /INVALID_SCHEDULE/)
  }
})

test('new study uses distinct seed streams, freezes the correct initial policy and replays the actual prior guard', () => {
  assert.deepEqual(study.config, resilienceDesign)
  assert.ok(resilienceDesign.seed > guardDesign.seed + 10007 * guardDesign.paths + 1204)
  assert.equal(resilienceScenarios.length, 10)
  assert.equal(resiliencePairs.length, 7)
  for (const side of [study.prior, study.runs]) {
    for (const [i, p] of side.rebound.entries()) {
      assert.deepEqual(p.months.slice(0, 16), side.shock[i].months.slice(0, 16))
      assert.deepEqual(side.fade[i].months.slice(0, 16), side.return[i].months.slice(0, 16))
      assert.deepEqual(side.mixed[i].months.slice(0, 8), side.fade[i].months.slice(0, 8))
      for (const [segment, g] of Object.entries(p.months[16].groups)) {
        assert.deepEqual(g.monitor, side.shock[i].months[16].groups[segment].monitor)
        assert.deepEqual(g.guard!.assigned, side.shock[i].months[16].groups[segment].guard!.assigned)
      }
    }
  }
  for (const id of resiliencePairs) {
    const previous = study.prior[id]
    assert.ok(
      previous.some((p) =>
        p.months.some((m) =>
          Object.values(m.groups).some(
            (g) => g.monitor?.actions && Object.keys(g.monitor.actions).length,
          ),
        ),
      ),
    )
    for (const [i, p] of previous.entries()) {
      assert.equal(p.seed, study.runs[id][i].seed)
      for (const [t, m] of p.months.entries()) {
        const now = study.runs[id][i].months[t]
        for (const k of ['feedback', 'fixedStage', 'stage'] as const) assert.equal(m[k], now[k])
        for (const g of Object.values(m.groups)) assert.equal(g.guard?.checks, undefined)
      }
    }
  }
})

test('all recovered arms have new settled probes, no regular traffic escapes a lock and propensity budgets reconcile', () => {
  for (const id of resilienceScenarios) {
    const paths = study.runs[id]
    assert.equal(new Set(paths.map((p) => p.seed)).size, 12)
    for (const p of paths) {
      assert.equal(p.months[0].fixedAI, p.months[0].ai)
      for (const [t, m] of p.months.entries()) {
        assert.equal(m.trained, t ? p.months[t - 1].trained + p.months[t - 1].feedback : m.anchorN)
        let probes = 0
        for (const [key, g] of Object.entries(m.groups)) {
          const a = g.guard!,
            h = g.monitor!,
            v = h.memory!
          assert.ok(a.targeted <= g.contests!)
          assert.ok(a.reviewMass! + a.targetMass <= 0.1 * g.eligible + 1e-7)
          assert.equal(a.reviewed, sum(Object.values(a.checks!).map((x) => x.reviewed)))
          probes += a.reviewed! + a.targeted
          if (v.lowerCents != null) {
            assert.ok(v.compared >= 100)
            assert.ok(v.currentESS! >= 6 - 1e-8 && v.historyESS! >= 6 - 1e-8)
          }
          if (!t) assert.deepEqual(h.actions ?? {}, {})
          for (const [arm, x] of Object.entries(h.actions ?? {})) {
            if (locked(x)) assert.equal(a.checks?.[arm]?.regular ?? 0, 0)
            const prev = p.months[t - 1]?.groups[key].monitor?.actions?.[arm]
            if (x.phase !== prev?.phase && ['trial', 'ramp', 'released'].includes(x.phase ?? '')) {
              assert.equal(
                prev?.phase,
                x.phase === 'trial' ? 'held' : x.phase === 'ramp' ? 'trial' : 'ramp',
              )
              assert.ok(x.reviewN! >= 14)
              const delivered = sum(
                p.months
                  .slice(Math.max(0, t - 2), t)
                  .map((batch) => batch.groups[key].guard!.checks?.[arm]?.reviewed ?? 0),
              )
              assert.ok(x.reviewN! <= delivered)
            }
          }
          if (t)
            for (const [arm, prev] of Object.entries(
              p.months[t - 1].groups[key].monitor?.actions ?? {},
            )) {
              if (locked(prev))
                assert.ok(locked(h.actions?.[arm]) || h.actions?.[arm].phase === 'released')
            }
        }
        assert.ok(probes <= m.explored)
      }
    }
  }
})

test('32 primary, 8 stress and 14 version contrasts pair whole paths and count ties', () => {
  assert.deepEqual([r.primary, r.stressTests, r.pairedTests], [32, 8, 14])
  for (const s of r.cases) {
    const prior = r.prior.find((p) => p.id === s.id)
    const paths = study.runs[s.id]
    for (const [window, size] of [
      ['full', 24],
      ['last', 8],
    ] as const) {
      for (const key of ['stage', 'fixedAI', 'previous'] as const) {
        if (key === 'previous' && !prior) continue
        const metric = (key === 'stage' ? s.stage : key === 'fixedAI' ? s.frozen : prior!)[window]
        const diff = paths.map(
          (p, i) =>
            (sum(
              p.months
                .map(
                  (m, t) =>
                    m.ai - (key === 'previous' ? study.prior[prior!.id][i].months[t].ai : m[key]),
                )
                .slice(-size),
            ) *
              20000) /
            (2500 * size),
        )
        const comparisons = key === 'previous' ? 14 : ['shock', 'rebound'].includes(s.id) ? 8 : 32
        const ci = pairedDifferences(diff, 0.95, comparisons)
        assert.equal(metric.low, ci?.low ?? null)
        assert.equal(metric.high, ci?.high ?? null)
        assert.equal(metric.wins, diff.filter((x) => x > 0).length)
        assert.equal(metric.ties, diff.filter((x) => x === 0).length)
        assert.equal(metric.stable, !!ci && ci.low > 0 && metric.wins >= 7)
        close(metric.mean, sum(diff) / 12)
      }
    }
    assert.equal(
      s.both,
      s.stage.full.stable && s.stage.last.stable && s.frozen.full.stable && s.frozen.last.stable,
    )
    assert.ok(
      s.diagnostics.won <= s.diagnostics.assessed && s.diagnostics.assessed <= s.diagnostics.compared,
    )
    if (prior) close(sum(prior.contributions.map((g) => g.net)), prior.full.mean)
  }
})

test('stage releases and sustained traffic use separate denominators and record missing recoveries', () => {
  for (const arm of r.actions) {
    assert.equal(arm.records.length, 12)
    for (const [i, p] of arm.records.entries()) {
      const series = study.runs.rebound[i].months.map((m) => m.groups[arm.segment])
      assert.equal(p.eligible, locked(series[16].monitor!.actions?.[arm.id]))
      const n = series.map((g) => g.guard!.assigned[arm.id] ?? 0)
      const min = Math.max(1, sum(n.slice(0, 8)) / 16)
      const t = n.findIndex((x, j) => j >= 16 && j < 23 && x >= min && n[j + 1] >= min)
      assert.equal(p.held, t < 0 ? null : (t - 16) * 15)
      assert.equal(p.back, sum(n.slice(16)))
    }
    assert.equal(arm.backN, sum(arm.periods.map((m) => m.back.assigned)))
    assert.equal(arm.flatN, sum(arm.periods.map((m) => m.flat.assigned)))
  }
})

test('all resilience report files reconcile with the raw ledger', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), JSON.parse(JSON.stringify(r)))
  assert.equal(read('.csv').trim(), csv(resilienceRows(r)))
  for (const [suffix, n] of [
    ['', 55],
    ['-periods', 4897],
    ['-groups', 24481],
    ['-recovery', 37],
    ['-diagnostics', 18],
  ] as const)
    assert.equal(
      read(suffix + '.csv')
        .trim()
        .split('\n').length,
      n,
    )
  const html = read('.html')
  assert.doesNotMatch(html, /NaN|Infinity|undefined/)
  for (const id of resilienceScenarios) assert.ok(html.includes('id="case-' + id + '"'))
})
