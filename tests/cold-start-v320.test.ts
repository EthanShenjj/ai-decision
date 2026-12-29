import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adaptiveCoffeebarExperiment,
  coffeebarExperiment,
  isCoffeebarExperiment,
} from '../lib/coffeebar-v310'
import { pairedReplay1772 } from '../lib/coffeebar-replay'
import { followupAt, read1772Followup } from '../lib/ta-feature-cohort'
import { schema, type Row, type ExperimentArm } from '../lib/domain'
import { experimentArm, routeExperiment } from '../lib/experiment'
import { transform } from '../lib/engine'

const p = adaptiveCoffeebarExperiment()
const empty = { menu_allowed: true, member_allowed: true, cart_allowed: true }
const profile = { ...empty, order_count: 0, member_progress: 12, total_paid_cents: 0 }
const full = { ...profile, login_count_30d: 5, active_days_30d: 3, days_since_login: 0 }
const fresh = { id: 'M0', params: {} }
function find(arm: ExperimentArm) {
  for (let i = 0; i < 500; i++) if (experimentArm(p.experiment!, 'B', 'u' + i) === arm) return 'u' + i
  throw Error('arm missing')
}
const ai = find('ai')
function ready(sd = 0.05) {
  const param = (intercept: number, hits: number) => {
    const x = transform(p, full).x
    return { w: x.map((_, i) => (i === 0 ? intercept : 0)), sd: x.map(() => sd), s: hits, f: 100 - hits }
  }
  return {
    id: 'M1',
    params: { normal: param(-2, 10), member: param(1, 60) },
    coldStart: {
      samples: 200,
      converted: 70,
      byAction: { normal: { samples: 100, converted: 10 }, member: { samples: 100, converted: 60 } },
    },
  }
}
const evaluate = (row: Row, model: Parameters<typeof routeExperiment>[4] = fresh) =>
  routeExperiment('B', ai, p, row, model, 42).coldStart!

test('V3.2 is explicit, preserves the 1772 contract and leaves V3.1 in fixed mode', () => {
  assert.ok(isCoffeebarExperiment(p))
  assert.equal(p.run, 'CB0682_V32_R01')
  const previous = coffeebarExperiment()
  assert.notEqual(previous.population, p.population)
  assert.deepEqual(previous.experiment!.coldStart, { minSamples: 200, explorePercent: 10 })
  const fixed = routeExperiment('B', ai, previous, full, ready(), 42)
  assert.equal(fixed.coldStart?.mode, 'released')
  assert.equal(fixed.coldStart?.adaptive, undefined)
  for (const adaptive of [0, 'true', null]) {
    assert.ok(
      !schema.safeParse({
        ...p,
        experiment: { ...p.experiment, coldStart: { ...p.experiment!.coldStart, adaptive } },
      }).success,
    )
  }
})

test('coverage ignores permissions, handles 1772 zeroes, and scales the conditional exploration cap', () => {
  for (const [row, expected] of [
    [empty, 0],
    [{ ...empty, login_count_30d: 0, active_days_30d: 0 }, 0],
    [{ ...empty, order_count: 0 }, 5],
    [profile, 15],
    [full, 30],
  ] as const) {
    const a = evaluate(row).adaptive!
    assert.equal(a.explorePercent, expected)
    assert.equal(a.coverage, expected / 30)
    assert.equal(a.releasePercent, 0)
  }
  const model = ready()
  assert.equal(evaluate(empty, model).reason, 'missing')
  for (let i = 0; i < 100; i++)
    assert.equal(
      routeExperiment('B', 'u' + i, p, empty, model, i).action,
      experimentArm(p.experiment!, 'B', 'u' + i) === 'holdout' ? 'no_action' : 'normal',
    )
  const zero = {
    ...p,
    experiment: { ...p.experiment!, coldStart: { ...p.experiment!.coldStart!, explorePercent: 0 } },
  }
  assert.equal(routeExperiment('B', ai, zero, full, fresh, 2).coldStart?.adaptive?.explorePercent, 0)
})

test('lack of local evidence, tiny samples, uncertain estimates and rare hits constrain takeover', () => {
  const original = ready()
  const check = (m: ReturnType<typeof ready>) => evaluate(full, m).adaptive!.confidence
  assert.ok(check(original) > 0.95)
  assert.ok(check(ready(2)) < check(original))
  const few = ready()
  few.coldStart.samples = 199
  assert.equal(check(few), 0)
  const noHit = ready()
  noHit.coldStart.converted = 0
  noHit.coldStart.samples = 800
  assert.equal(check(noHit), 0)
  assert.equal(evaluate(full, noHit).adaptive?.explorePercent, 7.5)
  const rare = ready()
  rare.coldStart.converted = 1
  assert.ok(check(rare) > 0 && check(rare) <= 0.05)
  const sparse = ready()
  sparse.coldStart.byAction.member.samples = 1
  assert.ok(check(sparse) <= 0.05)
  sparse.coldStart.byAction.member.converted = 0
  assert.equal(check(sparse), 0)
  const tied = ready()
  tied.params.member = tied.params.normal
  assert.equal(check(tied), 0)
  assert.equal(
    evaluate(full, { ...original, coldStart: { samples: 200, converted: 70 } }).adaptive!.confidence,
    0,
  )
})

test('adaptive routing is independent of draw order, honors gates and keeps both controls unchanged', () => {
  const model = ready(0.32)
  const seen = new Set<string>()
  for (let n = 0; n < 400; n++) {
    const player = 'u' + n
    const d = routeExperiment('B', player, p, full, model, n)
    const repeat = routeExperiment('B', player, p, full, model, 1000 + n)
    assert.equal(d.arm, experimentArm(p.experiment!, 'B', player))
    assert.equal(d.action, repeat.action)
    assert.deepEqual(d.coldStart?.adaptive, repeat.coldStart?.adaptive)
    if (d.arm !== 'ai') {
      assert.equal(d.action, d.arm === 'manual' ? 'normal' : 'no_action')
      assert.equal(d.coldStart, undefined)
    } else {
      seen.add(d.coldStart!.mode)
      if (d.coldStart?.mode === 'released') assert.equal(d.action, 'member')
    }
    const denied = routeExperiment('B', player, p, { ...full, member_allowed: false }, model, n)
    assert.notEqual(denied.action, 'member')
    if (denied.arm === 'ai') assert.equal(denied.coldStart!.adaptive!.releasePercent, 0)
  }
  assert.ok(seen.has('released') && seen.has('baseline'))
  const blocked = routeExperiment(
    'B',
    ai,
    p,
    { ...full, menu_allowed: false, member_allowed: false, cart_allowed: false },
    model,
    42,
  )
  assert.ok(blocked.blocked && !blocked.arm && !blocked.coldStart)
})

test('global Thompson routing uses posterior means without needing personal traits', () => {
  const d = routeExperiment('B', ai, { ...p, algorithm: 'thompson' }, empty, ready(), 42)
  assert.equal(d.coldStart?.adaptive?.coverage, 1)
  assert.equal(d.coldStart?.adaptive?.candidate, 'member')
  assert.ok(d.coldStart!.adaptive!.confidence > 0.9)
})

test('1772 follow-up query uses an exclusive cohort, checks completeness and never returns identifiers', async () => {
  const row = [5, 2, 8, 10, 10, followupAt]
  const result = (...rows: number[][]) => ({ has_more: false, returned_rows: rows.length, rows })
  const users = await read1772Followup(async (args) => {
    const sql = JSON.parse(args[args.indexOf('--definition') + 1]).sql as string
    assert.match(sql, /max\(ts\) >= TIMESTAMP '2026-12-18 00:00:00'/)
    assert.match(sql, /max\(ts\) < TIMESTAMP '2026-12-21 00:00:00'/)
    assert.match(sql, /ts < TIMESTAMP '2026-12-28 17:30:00'/)
    assert.doesNotMatch(sql.slice(sql.lastIndexOf('SELECT')), /uid|aid|account|hit/)
    return result(row)
  })
  assert.equal(users.length, 10)
  assert.deepEqual(users[0], { login_count_30d: 5, active_days_30d: 2, days_since_login: 8 })
  for (const bad of [
    result(),
    result([...row.slice(0, -1), followupAt - 1]),
    result([5, 2, 11, 10, 10, followupAt]),
    result([5, 2, 8, 8, 10, followupAt]),
    result([5, 2, 8, 5, 10, followupAt], [5, 2, 8, 5, 10, followupAt]),
    result([5, 2, 8, 10001, 10001, followupAt]),
    { ...result(row), has_more: true },
  ]) {
    await assert.rejects(
      read1772Followup(async () => bad),
      /TA_FOLLOWUP/,
    )
  }
})

test('after settlement, only first-batch AI outcomes train the model and second-batch previews remain unlabelled', () => {
  const rows = Array.from({ length: 620 }, (_, i) => ({ features: profile, hit: i % 13 === 0 }))
  const followup = Array.from({ length: 120 }, () => full)
  const result = pairedReplay1772(rows, true, followup)
  assert.equal(result.training, result.arms[0].assigned)
  assert.equal(result.ready, 620)
  assert.equal(result.hits, 48)
  assert.equal(result.coverage, 0.5)
  const next = result.followup!
  assert.equal(next.at, followupAt)
  assert.equal(next.ai + next.manual + next.holdout, 120)
  assert.equal(next.released + next.baseline + next.explore, next.ai)
  assert.equal(result.previous!.followup!.released, next.ai)
  assert.ok(next.released < next.ai)
  assert.ok(!('hits' in next))
})
