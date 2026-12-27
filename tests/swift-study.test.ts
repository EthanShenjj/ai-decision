import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  swiftDesign,
  resilienceDesign,
  resilienceLabels,
  resiliencePairs,
  resilienceScenarios,
  type ResilienceStudy,
} from '../lib/coffee-learning'
import { pairedDifferences } from '../lib/evaluation-stats'
import { swiftReport, swiftRows } from '../lib/swift-report'
import { coffeeVerification } from '../lib/coffee-verification'
import { locked } from '../lib/resilience'
import { csv } from '../app/ui'

const read = (suffix: string) => readFileSync('docs/coffeebar-swift' + suffix, 'utf8')
const study: ResilienceStudy = JSON.parse(read('.json'))
const r = swiftReport(study, resilienceLabels, resiliencePairs, coffeeVerification())
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b)

test('fresh seeds and identical members, outcomes and frozen AI across both versions', () => {
  assert.deepEqual(study.config, swiftDesign)
  assert.ok(swiftDesign.seed > resilienceDesign.seed + 10007 * resilienceDesign.paths + 1204)
  for (const side of [study.prior, study.runs]) {
    for (const [i, path] of side.rebound.entries()) {
      assert.deepEqual(path.months.slice(0, 16), side.shock[i].months.slice(0, 16))
      assert.deepEqual(side.fade[i].months.slice(0, 16), side.return[i].months.slice(0, 16))
      for (const [k, g] of Object.entries(path.months[16].groups)) {
        const low = side.shock[i].months[16].groups[k]
        assert.deepEqual(g.monitor, low.monitor)
        assert.deepEqual(g.guard!.assigned, low.guard!.assigned)
      }
    }
  }
  for (const key of resiliencePairs) {
    for (const [i, path] of study.prior[key].entries()) {
      for (const [t, m] of path.months.entries()) {
        const fresh = study.runs[key][i].months[t]
        assert.equal(m.fixedAI, fresh.fixedAI)
        assert.equal(m.stage, fresh.stage)
        assert.equal(m.feedback, fresh.feedback)
        for (const g of Object.values(m.groups)) {
          assert.ok(g.guard!.checks)
          assert.equal(g.monitor?.memory?.balancedMeanCents, undefined)
          for (const h of Object.values(g.monitor?.actions ?? {}))
            assert.equal(h.confirmation, undefined)
        }
      }
    }
  }
})

test('rapid releases use only explicit settled reviews and no pending warning bypasses the ceiling', () => {
  let quick = 0
  for (const id of resilienceScenarios) {
    for (const p of study.runs[id]) {
      for (const [t, m] of p.months.entries()) {
        for (const [key, g] of Object.entries(m.groups)) {
          const a = g.guard!,
            h = g.monitor!,
            v = h.memory!
          assert.ok(a.reviewMass! + a.targetMass <= 0.1 * g.eligible + 1e-7)
          assert.ok((a.maxPendingLoss ?? 0) <= 25 + 1e-7)
          assert.ok((a.pendingLoss ?? 0) <= (a.pendingSwitches ?? 0) * 25 + 1e-7)
          if (v.saved && v.selected === 'current') {
            assert.ok(v.lowerCents! > 0 && v.rawMeanCents! > 0 && v.balancedMeanCents! > 0)
            assert.equal(v.recentReversal, false)
            assert.ok(v.compared >= 100 && v.currentESS! >= 6 - 1e-8 && v.historyESS! >= 6 - 1e-8)
          }
          for (const [arm, x] of Object.entries(h.actions ?? {})) {
            if (locked(x)) {
              assert.equal(a.checks?.[arm]?.regular ?? 0, 0)
              assert.ok(x.confirmation === 'split' || x.confirmation === 'later')
            }
            if (x.confirmation === 'pending') {
              assert.equal(locked(x), false)
              assert.equal(x.lossLimitCents, 25)
            }
            if (x.fastRelease) {
              quick++
              const last = p.months[t - 1].groups[key]
              assert.ok(locked(last.monitor!.actions![arm]))
              assert.ok(x.reviewN! >= 10 && x.reviewN! <= last.guard!.checks![arm].reviewed)
              assert.ok(x.recoveryScore! >= 3)
              assert.equal(x.phase, 'released')
            }
          }
        }
      }
    }
  }
  assert.ok(quick > 0)
  assert.equal(
    quick,
    r.confirmation.reduce((n, s) => n + s.fast, 0),
  )
  assert.equal(r.timing.length, 36)
  assert.equal(r.speed.current.n, r.timing.filter((t) => t.current.eligible && t.old.eligible).length)
})

test('all 54 paired comparisons use whole paths and separate families of simultaneous intervals', () => {
  let windows = 0
  for (const s of r.cases) {
    const p = r.prior.find((x) => x.id === s.id)
    const correction = ['shock', 'rebound'].includes(s.id) ? 8 : 32
    for (const [window, start] of [
      ['full', 0],
      ['last', 16],
    ] as const) {
      for (const key of ['stage', 'fixedAI', 'previous'] as const) {
        if (key === 'previous' && !p) continue
        const expected = (key === 'stage' ? s.stage : key === 'fixedAI' ? s.frozen : p!)[window]
        const differences = study.runs[s.id].map(
          (path, i) =>
            (path.months.reduce(
              (total, m, t) =>
                total +
                (t < start
                  ? 0
                  : m.ai - (key === 'previous' ? study.prior[p!.id][i].months[t].ai : m[key])),
              0,
            ) *
              20000) /
            ((24 - start) * 2500),
        )
        const bounds = pairedDifferences(differences, 0.95, key === 'previous' ? 14 : correction)
        if (bounds) {
          close(expected.low!, bounds.low)
          close(expected.high!, bounds.high)
        } else {
          assert.ok(differences.every((d) => d === 0))
          assert.equal(expected.low, null)
          assert.equal(expected.high, null)
        }
        close(expected.mean, differences.reduce((a, b) => a + b) / 12)
        assert.equal(
          expected.stable,
          differences.filter((x) => x > 0).length >= 7 && (bounds?.low ?? 0) > 0,
        )
        windows++
      }
    }
    assert.equal(
      s.both,
      s.stage.full.stable && s.stage.last.stable && s.frozen.full.stable && s.frozen.last.stable,
    )
  }
  assert.equal(windows, 54)
})

test('independent verification exercise keeps equal net and a late reversal separate from the main trials', () => {
  const [win, tie, lose, reverse] = r.verification
  assert.ok(win.lateGap > 0 && lose.lateGap < 0 && reverse.lateGap < 0)
  close(tie.lateGap, 0)
  assert.ok(win.current > lose.current && reverse.reversed > 0)
  assert.equal(read('-verification.csv').trim().split('\n').length, 481)
})

test('offline report and CSV exports reconcile to the simulation records', () => {
  assert.deepEqual(JSON.parse(read('-summary.json')), JSON.parse(JSON.stringify(r)))
  assert.equal(read('.csv').trim(), csv(swiftRows(r)))
  for (const [suffix, n] of [
    ['', 55],
    ['-timing', 37],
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
