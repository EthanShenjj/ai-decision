import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monitorWindow, type Sample } from '../lib/continual'
import { day } from '../lib/domain'
import { archiveForFit, compareVersions, evaluateArchive, type Archive } from '../lib/strategy-memory'
import type { UpliftModel } from '../lib/uplift'

function row(action: string, net: number, count: number, t = 100): Sample {
  return {
    at: t * day,
    count,
    net,
    log: {
      action,
      candidates: ['a', 'b', 'no_action'],
      exploring: action !== 'b',
      tracking: { state: 'active' },
      probability: action === 'a' ? 0.2 : action === 'b' ? 0.7 : 0.1,
      contest: {
        version: 'Q2',
        saved: 'Q1',
        current: 'a',
        history: 'b',
        currentP: 0.2,
        historyP: 0.7,
        currentNet: 100,
        historyNet: 100,
      },
    },
  }
}
function trial(t: number, win: boolean, multiplier = 1) {
  return [
    row('a', win ? 300 : 100, 20 * multiplier, t),
    row('b', win ? 100 : 300, 70 * multiplier, t),
    row('no_action', 0, 10 * multiplier, t),
  ]
}
const compare = (rows: Sample[]) => compareVersions(rows, 'Q2', 'Q1', 120 * day, 100, true, true)
const archive: Archive = { version: 'Q2', since: 0, usingSaved: true, saved: { id: 'Q1', arms: {} } }
const arms = {
  no_action: { gate: { enabled: true, gainCents: 2 }, archive },
  a: { individual: [{}] },
} as unknown as UpliftModel[string]
function select(rows: Sample[], active = archive) {
  return evaluateArchive(arms, active, monitorWindow(rows, 0.1, 100), rows, 100, 0.1, true, true)
}
function rotate(rows: Sample[]) {
  return archiveForFit(arms, 'Q3', rows, 120 * day, 100, true, true)
}

test('normalize each arm separately and veto conflicting raw evidence', () => {
  const rows = [row('a', 300, 15), row('b', 200, 70), row('no_action', 99999, 15)]
  const estimate = compare(rows)
  assert.ok('rawMeanCents' in estimate)
  assert.equal(estimate.rawMeanCents, 50)
  assert.equal(estimate.meanCents, 100)
  assert.ok(estimate.lowerCents! > 0)
  assert.deepEqual(compare([...rows.slice(0, 2), row('no_action', -99999, 15)]), estimate)
  const conflict = [row('a', 300, 9), row('b', 200, 70), row('no_action', 0, 21)]
  assert.equal(compare(conflict).lowerCents, 0)
  assert.equal(rotate(conflict).saved?.id, 'Q1')
})

test('require effective overlap and a supported gain, even with many assignments', () => {
  const sparse = [row('a', 5000, 5), row('b', 100, 400)]
  assert.equal(compare(sparse).lowerCents, null)
  assert.equal(compare(trial(80, true).slice(0, 2)).lowerCents, null)
  const noisy = [row('a', 1000, 1), row('a', 100, 19), row('b', 100, 70), row('no_action', 0, 10)]
  assert.ok(compare(noisy).meanCents! > 0)
  assert.equal(select(noisy).usingSaved, true)
  assert.throws(() => compare([{ ...sparse[0], count: 0 }]), /TRAINING_INVALID/)
})

test('a supported recent reversal blocks a formerly winning model', () => {
  const rows = [...trial(15, true, 10), ...trial(100, false)]
  const estimate = compare(rows)
  assert.ok('recentReversal' in estimate && estimate.recentReversal)
  assert.ok(estimate.meanCents! > 0)
  assert.equal(estimate.lowerCents, 0)
  assert.equal(select(rows).usingSaved, true)
  assert.equal(rotate(rows).saved?.id, 'Q1')
})

test('a past win needs recent factual feedback on each arm before it can replace history', () => {
  const old = trial(15, true)
  const future = trial(121, true)
  const oneArm = [row('a', 300, 2), row('no_action', 0, 10)]
  assert.equal(rotate([...old, ...oneArm, ...future]).saved?.id, 'Q1')
  assert.equal(rotate([...old, ...oneArm, row('b', 100, 2)]).saved?.id, 'Q2')
})

test('promote a verified winner only once and never transfer evidence across pairs', () => {
  const win = trial(100, true)
  const chosen = select(win)
  assert.equal(chosen.usingSaved, false)
  assert.equal(select([], chosen).usingSaved, true)
  assert.equal(select(trial(100, false), chosen).usingSaved, true)
  const next = rotate(win)
  assert.equal(next.saved?.id, 'Q2')
  assert.equal(next.saved?.arms.no_action.archive, undefined)
  assert.equal(select(win, next).usingSaved, true)
  assert.equal(archive.saved?.id, 'Q1')
  assert.equal(rotate(trial(-60, true)).saved?.id, 'Q1')
  const pause = row('no_action', 0, 1, 101)
  pause.log.tracking = { state: 'fallback' }
  assert.equal(rotate([...win, pause]).saved?.id, 'Q1')
  assert.equal(rotate([...win, pause, ...trial(102, true)]).saved?.id, 'Q2')
})
