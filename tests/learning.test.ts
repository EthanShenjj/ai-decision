import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { day, example, hour, schema, template, type Policy, type Binding } from '../lib/domain'
import { choose, fitModel, train, transform } from '../lib/engine'
import { ingest, settle } from '../lib/feedback'
import { flowPolicy } from '../lib/flow-0683'
import { matureCutoff, previewLearning, refreshLearning, timeWeight } from '../lib/learning'
import loginPolicy from '../examples/coffeebar-0682.json'
import { audiencePolicy, journeyPolicy } from '../lib/paths'
import { computeBatch, finish, prepare, publish, save, webhook } from '../lib/service'
import { syncBatch } from '../lib/audiences'
import { Store } from '../lib/store'
import { initialize } from '../lib/workspace'

const start = Date.UTC(2026, 0, 1)
const iso = (t: number) => new Date(t).toISOString()
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', start)
  const launch = (p: Policy, change?: unknown) => {
    const draft = save(s, p, s.get('draft', p.id)?.revision ?? 0)
    return publish(s, p.id, draft.revision, example(p), change)
  }
  const observe = (b: Binding, id: string, hits: string[] = []) => {
    const p = b.config,
      at = s.all('decision', b.id)[0].at,
      end = at + p.hours * hour
    s.put('clock', 'time', Math.max(end, s.now()))
    const receipt = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      batch_id: id,
      event_name: p.event,
      coverage_start: iso(at),
      coverage_end: iso(end),
      is_complete: true,
      events: hits.map((player) => ({
        event_id: 'event_' + player,
        event_name: p.event,
        player_key: player,
        occurred_at: iso(at + hour),
      })),
    })
    assert.deepEqual(receipt.errors, [])
    return settle(s, undefined, b.id)
  }
  return { s, launch, observe }
}
test('TA sync counts all compatible rounds once and propagates a corrected label to newer models', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = audiencePolicy('thompson')
  async function batch(run: string, n: number, k: number) {
    const b = launch({ ...p, run })
    const before = s.model(b.id).n
    const rows = Array.from({ length: n }, (_, i) => ({
      player_key: run + 'p' + i,
      email_allowed: true,
      webhook_allowed: false,
    }))
    const batch = await computeBatch(s, b, rows, run, false)
    await syncBatch(s, b.id, batch.id)
    assert.equal(
      observe(
        b,
        run,
        rows.slice(0, k).map((r) => r.player_key),
      ),
      n,
    )
    return { b, before }
  }
  const { b: first } = await batch('R01', 100, 20)
  const { b: second, before } = await batch('R02', 10, 1)
  assert.equal(before, 100)
  const model = s.model(second.id)
  assert.equal(model.n, 110)
  assert.equal(model.inherited, 100)
  assert.deepEqual(model.params.email, { s: 21, f: 89, w: [], sd: [] })
  assert.equal(s.model(first.id).n, 100)
  const third = launch({ ...p, run: 'R03' })
  const original = s.all('decision', second.id)
  assert.equal(s.model(third.id).n, 110)
  assert.equal(observe(first, 'late', ['R01p99']), 0)
  assert.equal(s.model(third.id).n, 109)
  const changed = s.get('decision', 'R01p99', first.id)!
  assert.ok(changed.conflict)
  assert.equal(settle(s, changed.id, first.id), 1)
  for (const b of [second, third]) {
    assert.equal(s.model(b.id).n, 110)
    assert.equal(s.model(b.id).params.email.s, 22)
  }
  const snapshots = s.all('model')
  assert.equal(settle(s), 0)
  assert.deepEqual(s.all('model'), snapshots)
  assert.deepEqual(s.all('decision', second.id), original)
})

test('Hermes retries preserve the original decision and late feedback seeds an empty new run', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = journeyPolicy('contextual')
  const a = launch(p)
  const req = [{ params: { run_id: p.run }, custom_params: example(p) }]
  const result = await webhook(s, a.id, req)
  assert.deepEqual(result, { return_code: 0, return_message: '', data: { fail_list: [] } })
  const d = s.all('decision', a.id)[0]
  assert.equal(d.route, p.run + '|' + d.eval.action)
  const b = launch({ ...p, run: 'R02', population: p.id + '_R02' })
  assert.equal(s.model(b.id).n, 0)
  assert.equal(observe(a, 'first', ['P007']), 1)
  assert.equal(s.model(b.id).n, 1)
  const items = [{ ...req[0], params: { run_id: 'R02' } }, req[0]]
  const response = await webhook(s, b.id, items)
  assert.deepEqual(response.data.fail_list, [{ index: 2, message: 'RUN_MISMATCH' }])
  const second = s.all('decision', b.id)[0]
  assert.equal(second.eval.model, s.model(b.id).id)
  assert.equal(second.route, 'R02|' + second.eval.action)
  await webhook(s, b.id, [items[0]])
  assert.deepEqual(s.all('decision', b.id), [second])
  assert.equal(observe(b, 'second'), 1)
  assert.equal(s.model(b.id).n, 2)
  assert.equal(s.model(a.id).n, 1)
})

test('a change of learning task breaks the lineage, even when the original config returns', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = journeyPolicy('contextual')
  let i = 0
  for (const patch of [
    { point: 'other' },
    { population: 'other' },
    { event: 'other' },
    { hours: 48 },
    { source: 'other' },
    { identityType: 'distinct_id' as const },
    { algorithm: 'thompson' as const },
    { actions: p.actions.map((a) => ({ ...a, name: a.name + '2' })) },
    { features: [...p.features].reverse() },
    { rules: { audience: [], frequency: { hours: 24, max: 2 }, budgets: [] } },
  ]) {
    const run = 'Run' + i++
    const a = launch({ ...p, run })
    assert.equal(s.model(a.id).n, 0)
    await webhook(s, a.id, [
      { params: { run_id: run }, custom_params: { ...example(p), player_key: run } },
    ])
    assert.equal(observe(a, run), 1)
    assert.equal(s.model(a.id).n, 1)
    const b = launch({ ...p, ...patch, run: 'Break' + i })
    assert.equal(s.model(b.id).n, 0)
  }
})

test('forced skips including legacy rows are excluded, voluntary no_action learns and can be withdrawn', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = { ...template, algorithm: 'thompson' as const }
  const b = launch(p)
  const row = example(p)
  const seed = Array.from({ length: 100 }, (_, i) => i).find(
    (i) => choose(p, row, s.model(b.id), i).action === 'no_action',
  )!
  assert.notEqual(seed, undefined)
  for (const key of ['forced', 'legacy', 'voluntary']) {
    const input = {
      params: { run_id: p.run },
      custom_params: { ...row, player_key: key, push_allowed: key === 'voluntary', sms_allowed: false },
    }
    const job = prepare(s, b.id, input, 1, key, false, { simulationSeed: seed })
    finish(s, job, 'accepted')
    const d = s.get('decision', key, b.id)!
    assert.equal(d.eval.action, 'no_action')
    assert.equal(d.eval.blocked, key !== 'voluntary')
    if (key === 'legacy') {
      delete d.eval.blocked
      s.put('decision', key, d, b.id)
    }
  }
  assert.equal(observe(b, 'complete', ['legacy', 'forced']), 3)
  assert.deepEqual(s.model(b.id).params.no_action, { s: 0, f: 1, w: [], sd: [] })
  for (const key of ['legacy', 'forced'])
    assert.match(s.get('decision', key, b.id)!.rewards[0].model, /未训练/)
  const voluntary = s.get('decision', 'voluntary', b.id)!
  s.put('decision', voluntary.player, { ...voluntary, delivery: 'failed' }, b.id)
  refreshLearning(s, b)
  assert.deepEqual(s.model(b.id).params, {})
  assert.equal(s.model(b.id).n, 0)
  assert.equal(s.all('decision', b.id).length, 3)
})

test('fit and reuse frozen scaling without changing validation bounds, raw values or missing flags', () => {
  const p = flowPolicy('Scale')
  const records = Array.from({ length: 200 }, (_, i) => ({
    action: 'email',
    fold: i % 2 === 0,
    value: Number(i > 100),
    features: {
      ...example(p),
      member_progress: i % 100,
      logins_30d: 0,
      order_count: i,
      total_paid_cents: i ** 3,
    },
  }))
  const model = { ...fitModel(p, records), id: 'M1' }
  assert.equal(model.encoding.scales.total_paid_cents.log, true)
  assert.equal(model.encoding.scales.order_count.log, false)
  assert.equal(model.encoding.scales.logins_30d, undefined)
  assert.equal(model.encoding.scales.member_progress, undefined)
  const row = records[199].features
  const legacy = transform(p, row)
  const actual = choose(p, row, JSON.parse(JSON.stringify(model)), 42)
  assert.equal(actual.x[1], 0.5)
  assert.equal(actual.x[5], 0.5)
  assert.equal(actual.x[3], 0.99)
  assert.deepEqual(actual.features, legacy.features)
  assert.deepEqual(choose(p, row, { id: 'legacy', params: {} }, 42).x, legacy.x)
  assert.equal(legacy.x[5], row.total_paid_cents / 100000000)
  const missing = transform(p, { ...row, total_paid_cents: null }, model.encoding)
  assert.deepEqual(missing.x.slice(5, 7), [0, 1])
  assert.equal(transform(p, { ...row, total_paid_cents: 0 }, model.encoding).x[5], -0.5)
  assert.throws(() => choose(p, { ...row, total_paid_cents: 100000001 }, model, 42), /NUMBER_RANGE/)
  assert.deepEqual(fitModel(p, records.slice(0, 4)).encoding.scales, {})
  assert.deepEqual(
    fitModel(
      p,
      records.map((r) => ({ ...r, fold: true })),
    ).encoding.scales,
    {},
  )
  // Opposite relationships in the held-out half must not enable the new transform.
  assert.deepEqual(
    fitModel(
      p,
      records.map((r) => ({ ...r, value: r.fold ? 1 - r.value : r.value })),
    ).encoding.scales,
    {},
  )
})

test('upgrade uses raw features once, keeps old vectors and uses the fitted scale in the next batch', async (t) => {
  const { s, launch, observe } = setup(t)
  // Simulate an initialized v1.0 database containing only the original snapshot.
  s.put('meta', 'init', '1')
  s.put('meta', 'audienceExamples', '1')
  const p = flowPolicy('R01')
  const b = launch(p)
  const ids: string[] = []
  for (let i = 0; i < 100; i++) {
    const player = 'z' + i
    ids.push(player)
    const row = { ...example(p), order_count: i + 1, total_paid_cents: 100 + i ** 2, member_progress: i }
    const ev = choose(p, row, { id: 'M000', params: {} }, i)
    const end = start + p.hours * hour
    s.put(
      'decision',
      player,
      {
        id: 'D' + player,
        player,
        binding: b.id,
        eval: ev,
        at: start,
        end,
        write: 'accepted',
        attempts: 1,
        route: p.run + '|' + ev.action,
        gaps: [[start, end]],
        rewards: [],
      },
      b.id,
    )
  }
  assert.equal(observe(b, 'history', ids.slice(0, 30)), 100)
  const original = s.model(b.id)
  const old = { ...original, params: {}, encoding: undefined }
  s.put('model', old.id, old, b.id)
  const records = s.all('decision', b.id)
  initialize(s)
  const upgraded = s.model(b.id)
  assert.notEqual(upgraded.id, old.id)
  assert.deepEqual(upgraded.params, original.params)
  assert.deepEqual(upgraded.encoding, original.encoding)
  assert.ok(upgraded.encoding?.scales.total_paid_cents)
  assert.equal(s.get('model', old.id, b.id)?.encoding, undefined)
  initialize(s)
  assert.equal(s.all('model', b.id).length, 2)
  assert.deepEqual(s.all('decision', b.id), records)
  const next = launch(flowPolicy('R02'))
  assert.equal(s.model(next.id).n, 100)
  const input = { ...example(p), player_key: 'next', total_paid_cents: 30000 }
  const batch = await computeBatch(s, next, [input], 'batch', false)
  const prediction = batch.rows[0].eval!
  assert.deepEqual(prediction.x, transform(p, input, upgraded.encoding).x)
  assert.notDeepEqual(prediction.x, transform(p, input).x)
  assert.equal(prediction.features.total_paid_cents, 30000)
})

const recent = { ...journeyPolicy('thompson'), hours: 72, learning: 'recent' as const }
const request = (p: Policy, player: string) => ({
  params: { run_id: p.run },
  custom_params: { ...example(p), player_key: player },
})
test('daily decay uses original decision time and mature UTC+8 days, even on late corrections', async (t) => {
  const { s, launch, observe } = setup(t)
  const at = start - 8 * hour
  s.put('clock', 'time', at)
  const b = launch(recent)
  const item = request(recent, 'member')
  const res = await webhook(s, b.id, [item])
  const original = s.all('decision', b.id)[0]
  assert.equal(matureCutoff(at + 72 * hour - 1, 72), at - day)
  assert.equal(timeWeight(at + hour, at), 1)
  s.put('clock', 'time', at + 72 * hour - 1)
  assert.equal(settle(s), 0)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(observe(b, 'mature'), 1)
  assert.deepEqual(s.model(b.id).decay, { cutoff: at, halfLifeDays: 28, weight: 1, inheritedWeight: 0 })
  s.put('clock', 'time', at + 31 * day)
  assert.equal(settle(s), 0)
  const aged = s.model(b.id)
  assert.equal(aged.n, 1)
  assert.equal(aged.params[original.eval.action].f, 0.5)
  assert.equal(aged.decay?.weight, 0.5)
  s.put('clock', 'time', s.now() + 23 * hour)
  settle(s)
  assert.deepEqual(s.model(b.id), aged)
  assert.deepEqual(await webhook(s, b.id, [item]), res)
  assert.deepEqual(s.all('decision', b.id)[0].eval, original.eval)
  assert.equal(observe(b, 'late', ['member']), 0)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(settle(s, original.id), 1)
  const corrected = s.model(b.id)
  assert.equal(corrected.params[original.eval.action].s, 0.5)
  assert.equal(corrected.params[original.eval.action].f, 0)
  assert.equal(corrected.n, 1)
  assert.deepEqual(s.get('model', aged.id, b.id), aged)
})

test('reweighting compatible history supports reverting to cumulative without changing routes', async (t) => {
  const { s, launch, observe } = setup(t)
  s.put('clock', 'time', start - 8 * hour)
  const p = { ...recent, learning: undefined }
  const first = launch(p)
  await webhook(s, first.id, [request(p, 'old')])
  observe(first, 'A', ['old'])
  const snapshot = s.model(first.id)
  const raw = s.all('decision', first.id)
  s.put('clock', 'time', s.now() + 53 * day)
  const second = launch({ ...recent, run: 'R02' })
  assert.equal(second.learningEpoch, 1)
  await webhook(s, second.id, [request(second.config, 'new')])
  observe(second, 'B')
  const weighted = s.model(second.id)
  assert.equal(weighted.n, 2)
  assert.equal(weighted.inherited, 1)
  assert.equal(weighted.decay?.weight, 1.25)
  assert.equal(weighted.decay?.inheritedWeight, 0.25)
  assert.equal(weighted.params[raw[0].eval.action].s, 0.25)
  const next = launch({ ...p, run: 'R03', learning: 'cumulative' })
  const full = s.model(next.id)
  assert.equal(full.n, 2)
  assert.equal(full.params[raw[0].eval.action].s, 1)
  assert.equal(full.decay, undefined)
  assert.deepEqual(s.model(first.id), snapshot)
  assert.deepEqual(s.all('decision', first.id), raw)
})

test('reset once, isolate old pending outcomes and corrections until an explicit restore', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = { ...journeyPolicy('contextual'), learning: 'recent' as const }
  const a = launch(p)
  await webhook(s, a.id, [request(p, 'old')])
  const q = { ...p, run: 'R02' }
  const impact = previewLearning(s, q)
  assert.equal(impact.samples, 0)
  assert.equal(impact.observing, 1)
  const change = { action: 'reset', token: impact.token, reason: '新版权益' }
  await webhook(s, a.id, [request(p, 'also_old')])
  assert.throws(() => launch({ ...q, run: 'Other' }, change), /LEARNING_PREVIEW_STALE/)
  assert.equal(s.get('binding', a.id)?.end, a.end)
  const b = launch(q, change)
  assert.equal(b.learningEpoch, 2)
  assert.equal(b.learningChange?.reason, '新版权益')
  assert.equal(s.model(b.id).id, 'M000')
  assert.deepEqual(s.model(b.id).params, {})
  assert.ok(s.all('audit', b.id).some((a) => a.message.includes('新版权益')))
  await webhook(s, b.id, [request(q, 'new')])
  const current = s.all('decision', b.id)[0]
  assert.equal(current.eval.model, 'M000')
  assert.equal(observe(a, 'previous', ['old']), 2)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(observe(b, 'current', ['new']), 1)
  const c = launch({ ...q, run: 'R03', learning: 'cumulative' })
  assert.equal(c.learningEpoch, 2)
  assert.equal(c.learningChange, undefined)
  assert.equal(s.model(c.id).n, 1)
  const model = s.model(c.id)
  observe(a, 'revision', ['also_old'])
  settle(s, s.get('decision', 'also_old', a.id)!.id, a.id)
  assert.deepEqual(s.model(c.id), model)
  const r = { ...p, run: 'R04' }
  const restore = previewLearning(s, r)
  assert.deepEqual(restore.restore, { epoch: 1, samples: 2, observing: 0 })
  const d = launch(r, { action: 'restore', token: restore.token, reason: '恢复上一周期' })
  assert.equal(d.learningEpoch, 1)
  assert.equal(s.model(d.id).n, 3)
  assert.equal(s.model(b.id).n, 1)
  assert.equal(s.model(c.id).n, 1)
  assert.deepEqual(s.get('decision', 'new', b.id)?.eval, current.eval)
  assert.throws(() => previewLearning(s, { ...r, event: 'other' }), /NO_COMPATIBLE_HISTORY/)
})

test('fractional observations update logistic MAP and variance, retaining prior and scaling safeguards', () => {
  const row = { action: 'email', x: [1, 0.4], value: 1 }
  const full = train('contextual', [row]).email
  const split = train('contextual', [
    { ...row, weight: 0.25 },
    { ...row, weight: 0.75 },
  ]).email
  assert.equal(split.s, 1)
  full.w.forEach((w, j) => assert.ok(Math.abs(split.w[j] - w) < 1e-10))
  full.sd.forEach((sd, j) => assert.ok(Math.abs(split.sd[j] - sd) < 1e-10))
  const discounted = train('contextual', [{ ...row, weight: 0.25 }]).email
  assert.ok(discounted.w[0] < full.w[0])
  assert.ok(discounted.sd[0] > full.sd[0])
  assert.throws(() => train('thompson', [{ ...row, weight: -1 }]), /TRAINING_INVALID/)
  const p = flowPolicy('Weights')
  const rows = Array.from({ length: 200 }, (_, i) => ({
    action: 'email',
    features: { ...example(p), order_count: i },
    value: Number(i > 100),
    fold: i % 2 === 0,
  }))
  const reference = fitModel(p, rows)
  assert.ok(reference.encoding.scales.order_count)
  const old = rows
    .slice(0, 20)
    .map((r) => ({ ...r, weight: 0.0001, features: { ...r.features, order_count: 9900 } }))
  const scaled = fitModel(p, [...rows, ...old])
  assert.ok(scaled.encoding.scales.order_count.high <= 199)
  assert.deepEqual(
    fitModel(
      p,
      rows.map((r) => ({ ...r, weight: 0.1 })),
    ).encoding.scales,
    {},
  )
  assert.deepEqual(
    fitModel(
      p,
      rows.map((r) => ({ ...r, weight: r.fold ? 0.1 : 1 })),
    ).encoding.scales,
    {},
  )
})

test('shared 1772 and non-learning modes cannot silently enable recent history or reset', (t) => {
  const s = new Store('test', ':memory:')
  t.after(() => s.db.close())
  const p = schema.parse(loginPolicy)
  assert.throws(() => save(s, { ...p, learning: 'recent' }, 0), /SHARED_LEARNING/)
  assert.throws(() => previewLearning(s, p), /SHARED_LEARNING/)
  assert.throws(() => save(s, { ...recent, algorithm: 'random' }, 0))
  save(s, p, 0)
  assert.throws(() => publish(s, p.id, 1, example(p), { action: 'reset' }), /LEARNING_UNAVAILABLE/)
  assert.equal(s.all('binding').length, 0)
})

test('TA synchronization and bound predictions stay locked through decay, reset and late events', async (t) => {
  const { s, launch, observe } = setup(t)
  const p = { ...audiencePolicy('thompson'), learning: 'recent' as const, validHours: 2160 }
  const first = launch(p)
  const rows = [
    { player_key: 'email_only', email_allowed: true, webhook_allowed: false },
    { player_key: 'both', email_allowed: true, webhook_allowed: true },
    { player_key: 'blocked', email_allowed: false, webhook_allowed: false },
  ]
  const batch = await computeBatch(s, first, rows, 'base', false)
  const sync = await syncBatch(s, first.id, batch.id)
  assert.equal(sync.skipped, 1)
  observe(first, 'settle')
  const model = s.model(first.id)
  assert.equal(model.n, 2)
  const locked = rows.map((r) => s.prediction(first.id, batch.id, r.player_key))
  const original = s.all('decision', first.id).map((d) => d.eval)
  s.put('clock', 'time', s.now() + 28 * day)
  settle(s)
  const aged = s.model(first.id)
  assert.ok(aged.decay!.weight < model.decay!.weight)
  assert.deepEqual(s.get('binding', first.id)?.sync, sync)
  const q = { ...p, run: 'Next' }
  const preview = previewLearning(s, q)
  assert.equal(preview.samples, 2)
  const second = launch(q, { action: 'reset', reason: '换权益', token: preview.token })
  assert.equal(s.model(second.id).n, 0)
  observe(first, 'late', ['both'])
  settle(s, s.get('decision', 'both', first.id)!.id, first.id)
  assert.equal(s.model(second.id).n, 0)
  assert.deepEqual(
    rows.map((r) => s.prediction(first.id, batch.id, r.player_key)),
    locked,
  )
  assert.deepEqual(
    s.all('decision', first.id).map((d) => d.eval),
    original,
  )
  assert.deepEqual(s.get('binding', first.id)?.sync, sync)
})
