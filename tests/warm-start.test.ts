import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { day, hour, example, schema, type Binding, type Decision, type Policy } from '../lib/domain'
import { choose } from '../lib/engine'
import { ingest, settle } from '../lib/feedback'
import { previewLearning, refreshLearning } from '../lib/learning'
import { report } from '../lib/monitoring'
import { audiencePolicy, journeyPolicy, type LearningMode } from '../lib/paths'
import { syncBatch } from '../lib/audiences'
import { bindBatch, computeBatch, publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'
import { previewWarmStart, matchesTask } from '../lib/warm-start'
import login from '../examples/coffeebar-0682.json'

const start = Date.UTC(2026, 0, 1) - 8 * hour
const policy = (id: string, algorithm: LearningMode = 'thompson'): Policy => ({
  ...journeyPolicy(algorithm),
  id,
  name: id,
  source: 'same_store',
  point: 'return',
  hours: 72,
  property: id + '_route',
  population: id + '_R01',
  warmStart: {},
  learning: 'recent',
})
const target = policy('target')
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', start)
  function launch(p: Policy, change?: unknown) {
    const draft = save(s, p, s.get('draft', p.id)?.revision ?? 0)
    return publish(s, p.id, draft.revision, example(p), change)
  }
  function seed(b: Binding, n = 30, at = b.start) {
    const p = b.config,
      end = at + 72 * hour
    const rows: Decision[] = []
    for (const action of p.actions) {
      for (let i = 0; i < n; i++) {
        const segment = i % 2 ? 'B' : 'A',
          player = action.id + i
        const ev = choose(p, { ...example(p), segment }, { id: 'M000', params: {} }, i + 1)
        const winner = segment === 'B' && p.algorithm === 'contextual' ? 'in_app' : 'email'
        const d: Decision = {
          id: b.id + '_' + player,
          binding: b.id,
          player,
          at,
          end,
          eval: { ...ev, action: action.id },
          route: p.run + '|' + action.id,
          attempts: 1,
          write: 'accepted',
          accepted: at,
          gaps: [],
          rewards: [{ at: end, value: Number(action.id === winner), model: 'M001' }],
        }
        s.put('decision', player, d, b.id)
        rows.push(d)
      }
    }
    s.put('clock', 'time', end + day)
    refreshLearning(s, b)
    return rows
  }
  const donor = (id = 'history', algorithm: LearningMode = 'thompson') =>
    launch({ ...policy(id, algorithm), warmStart: undefined })
  return { s, launch, seed, donor }
}
const request = (b: Binding, player = 'user') => ({
  params: { run_id: b.config.run },
  custom_params: { ...example(b.config), player_key: player },
})

test('new canvas borrows bounded global evidence once, with no training counts, spend or monitoring contamination', async (t) => {
  const { s, launch, seed, donor } = setup(t)
  const old = donor()
  seed(old, 300)
  const p: Policy = {
    ...target,
    monitor: {
      pair: ['email', 'in_app'],
      candidates: target.actions.map((a) => a.id),
      dailyLimit: 1000,
      autoAdapt: true,
    },
  }
  const preview = previewWarmStart(s, p)
  assert.equal(preview.source?.policy, old.config.id)
  assert.equal(preview.source?.count, 1200)
  assert.ok(preview.weight! > 0 && preview.weight! <= 80)
  assert.equal(s.all('binding').length, 1)
  const b = launch(p),
    m = s.model(b.id)
  assert.equal(m.n, 0)
  assert.equal(m.warm?.stage, 'prior')
  assert.equal(m.warm?.weight, preview.weight)
  assert.equal(m.params.email.f, 0)
  assert.ok(m.params.email.s <= 20)
  assert.deepEqual(m.manifest, [])
  assert.equal(s.all('decision', b.id).length, 0)
  assert.equal(report(s, b.id)?.progress.arms[0].assigned, 0)
  refreshLearning(s, b)
  assert.equal(s.model(b.id).id, m.id)
  const item = request(b)
  item.custom_params = { ...item.custom_params, email_allowed: false } as typeof item.custom_params
  const expected = { return_code: 0, return_message: '', data: { fail_list: [] } }
  assert.deepEqual(await webhook(s, b.id, [item]), expected)
  const original = s.get('decision', 'user', b.id)!
  assert.notEqual(original.eval.action, 'email')
  assert.equal(original.eval.model, m.id)
  assert.equal(original.route, b.config.run + '|' + original.eval.action)
  // Future source rows are outside the frozen membership.
  const extra = { ...s.all('decision', old.id)[0], player: 'future', id: 'new', at: s.now() }
  s.put('decision', extra.player, extra, old.id)
  refreshLearning(s, old)
  assert.equal(s.model(b.id).id, m.id)
  const first = s.all('decision', old.id).find((d) => d.eval.action === 'email')!
  first.rewards.push({ at: s.now(), value: 0, model: 'M002' })
  s.put('decision', first.player, first, old.id)
  refreshLearning(s, old)
  assert.ok(s.model(b.id).params.email.f > 0)
  assert.deepEqual(await webhook(s, b.id, [item]), expected)
  assert.deepEqual(s.get('decision', 'user', b.id), original)
  assert.equal(s.model(b.id).n, 0)
})

test('old, insufficient, incomplete, forced or withdrawn feedback cannot seed a new task', (t) => {
  const { s, launch, seed, donor } = setup(t)
  const old = donor(),
    rows = seed(old, 20)
  const preview = () => previewWarmStart(s, target).source
  const d = rows[0]
  for (const patch of [
    { ambiguous: true },
    { conflict: true },
    { gaps: [[d.at, d.end]] },
    { delivery: 'failed' },
    { write: 'unknown' },
    { eval: { ...d.eval, blocked: true } },
    { eval: { ...d.eval, scores: d.eval.scores.slice(1) } },
    { rewards: [] },
    { end: s.now() + 1 },
    { rewards: [{ value: 1, at: s.now() + 1, model: 'later' }] },
  ]) {
    s.put('decision', d.player, { ...d, ...patch } as Decision, old.id)
    assert.equal(preview(), undefined)
  }
  s.put('decision', d.player, d, old.id)
  const b = launch(target)
  assert.equal(s.model(b.id).warm?.stage, 'prior')
  s.put('decision', d.player, { ...d, delivery: 'blocked' }, old.id)
  refreshLearning(s, old)
  assert.equal(s.model(b.id).warm?.stage, 'withdrawn')
  assert.deepEqual(s.model(b.id).params, {})
  s.put('decision', d.player, d, old.id)
  s.put('clock', 'time', start + 90 * day)
  assert.equal(previewWarmStart(s, policy('late')).source, undefined)
})

test('source compatibility, pinning, same audience rank and fallback are deterministic', (t) => {
  const { s, launch, seed, donor } = setup(t)
  const a = donor('choiceA')
  seed(a)
  const b = launch({ ...policy('choiceB'), warmStart: undefined, population: target.population })
  seed(b)
  const p = target
  assert.equal(previewWarmStart(s, p).source?.policy, 'choiceB')
  assert.equal(previewWarmStart(s, { ...p, warmStart: { from: 'choiceA' } }).source?.policy, 'choiceA')
  assert.equal(previewWarmStart(s, { ...p, warmStart: { from: 'absent' } }).source, undefined)
  const q = a.config
  for (const patch of [
    { source: 'foreign' },
    { point: 'other' },
    { identity: 'uid' },
    { identityType: 'distinct_id' },
    { hours: 24 },
    { event: 'purchase' },
    { mode: 'batch' },
    { audienceSync: true },
    { algorithm: 'random' },
    { rules: { frequency: { hours: 48, max: 1 }, audience: [], budgets: [] } },
    { actions: q.actions.map((x) => ({ ...x, name: 'different' })) },
  ]) {
    assert.equal(matchesTask(p, { ...q, ...patch } as Policy), false)
  }
  assert.equal(matchesTask(p, { ...q, actions: [...q.actions].reverse() }), true)
  assert.throws(() => schema.parse({ ...p, warmStart: { from: p.id } }))
  assert.throws(() => schema.parse({ ...p, algorithm: 'random' }))
  assert.throws(() => save(s, { ...login, warmStart: {} }, 0), /SHARED_LEARNING/)
  const mismatch = launch({ ...p, hours: 24 })
  assert.equal(s.model(mismatch.id).id, 'M000')
  assert.equal(launch({ ...policy('off'), warmStart: undefined }).warmStart, undefined)
})

test('personal history refits per-user preferences, global fallback supplies only intercepts', (t) => {
  const { s, donor, seed, launch } = setup(t)
  seed(donor('global'), 100)
  seed(donor('personal', 'contextual'), 180)
  const p = policy('personalTarget', 'contextual')
  const b = launch(p)
  assert.equal(b.warmStart?.kind, 'contextual')
  const m = s.model(b.id)
  const rank = (segment: string) => choose(p, { ...example(p), segment }, m, 9).scores
  for (const segment of ['A', 'B']) {
    const scores = rank(segment)
    assert.equal(
      scores.slice().sort((a, b) => b.mean! - a.mean!)[0].id,
      segment === 'A' ? 'email' : 'in_app',
    )
  }
  const q = policy('different', 'contextual')
  q.features = q.features.map((f) => (f.type === 'enum' ? { ...f, values: ['X', 'Y'] } : f))
  const fallback = launch(q)
  assert.equal(fallback.warmStart?.kind, 'global')
  const params = s.model(fallback.id).params
  assert.ok(params.email.w[0] > 0)
  assert.ok(params.email.w.slice(1).every((v) => v === 0))
  assert.ok(params.email.sd.slice(1).every((v) => v === 1))
})

test('settled local evidence tapers the prior, compatible rounds continue it, reset and restore do not import again', async (t) => {
  const { s, donor, seed, launch } = setup(t)
  seed(donor())
  const first = launch(target)
  const m = s.model(first.id)
  await webhook(s, first.id, [request(first)])
  const at = s.now()
  s.put('clock', 'time', at + 72 * hour)
  ingest(s, {
    source_id: target.source,
    population_id: target.population,
    event_name: target.event,
    batch_id: 'first',
    coverage_start: new Date(at).toISOString(),
    coverage_end: new Date(s.now()).toISOString(),
    is_complete: true,
    events: [],
  })
  settle(s, undefined, first.id)
  const blended = s.model(first.id)
  assert.equal(blended.n, 1)
  assert.equal(blended.warm?.stage, 'blend')
  assert.ok(blended.warm!.weight < m.warm!.weight)
  const second = launch({ ...target, run: 'R02' })
  assert.equal(second.warmStart?.root, first.id)
  assert.deepEqual(s.model(second.id).params, blended.params)
  const reset = { ...target, run: 'R03' }
  const next = launch(reset, {
    action: 'reset',
    reason: '新素材',
    token: previewLearning(s, reset).token,
  })
  assert.equal(next.warmStart, undefined)
  assert.equal(s.model(next.id).id, 'M000')
  const restore = { ...target, run: 'R04' }
  const back = launch(restore, {
    action: 'restore',
    reason: '回退',
    token: previewLearning(s, restore).token,
  })
  assert.equal(back.warmStart, undefined)
  assert.equal(s.model(back.id).n, 1)
})

test('no recursive transfer, graduation and time expiry restore the local-only posterior', (t) => {
  const { s, donor, seed, launch } = setup(t)
  seed(donor())
  const b = launch(target)
  assert.equal(
    previewWarmStart(s, { ...policy('other'), warmStart: { from: target.id } }).source,
    undefined,
  )
  seed(b, 100)
  assert.equal(s.model(b.id).warm?.weight, 0)
  assert.equal(s.model(b.id).warm?.stage, 'local')
  assert.equal(s.model(b.id).n, 400)
  assert.equal(s.model(b.id).params.email.f, 0)
  assert.ok(s.model(b.id).params.email.s <= 100)
  const empty = launch({ ...policy('idle'), learning: 'cumulative' })
  s.put('clock', 'time', s.now() + 31 * day)
  refreshLearning(s, empty)
  assert.equal(s.model(empty.id).warm?.stage, 'local')
  assert.deepEqual(s.model(empty.id).params, {})
})

test('batch binding keeps the original score after the source is withdrawn', async (t) => {
  const { s, launch, seed } = setup(t)
  const source = launch({ ...policy('batchSource'), mode: 'batch', warmStart: undefined })
  const rows = seed(source, 20)
  const b = launch({ ...target, mode: 'batch' })
  const batch = await computeBatch(s, b, [example(target)], 'same', false)
  assert.equal(batch.rows[0].eval?.model, 'M001')
  bindBatch(s, b, batch.id, b.version)
  const d = rows[0]
  s.put('decision', d.player, { ...d, delivery: 'failed' }, source.id)
  refreshLearning(s, source)
  assert.equal(s.model(b.id).warm?.stage, 'withdrawn')
  assert.deepEqual((await webhook(s, b.id, [request(b, 'P007')])).data.fail_list, [])
  assert.equal(s.get('decision', 'P007', b.id)?.eval.model, 'M001')
})

test('deduplicates users per path, respects donor reset and does not reselect after launch', (t) => {
  const { s, donor, seed, launch } = setup(t)
  const first = donor()
  seed(first, 25)
  const second = launch({ ...first.config, run: 'R02' })
  seed(second, 25)
  assert.equal(previewWarmStart(s, target).source?.count, 100)
  const active = launch(target)
  const reset = { ...first.config, run: 'R03' }
  launch(reset, { action: 'reset', token: previewLearning(s, reset).token, reason: '优惠已变更' })
  assert.equal(
    previewWarmStart(s, { ...policy('another'), warmStart: { from: first.config.id } }).source,
    undefined,
  )
  refreshLearning(s, active)
  assert.equal(s.model(active.id).warm?.count, 100)
})

test('TA only borrows the two competing routes and leaves synced assignments locked', async (t) => {
  const { s, seed, launch } = setup(t)
  const base = { ...audiencePolicy('thompson'), hours: 72 }
  const source = launch(base)
  seed(source, 30)
  const next = launch({
    ...base,
    id: 'newTA',
    population: 'newTA_R01',
    property: 'newTA_route',
    warmStart: {},
  })
  assert.equal(next.warmStart?.count, 60)
  assert.deepEqual(Object.keys(s.model(next.id).params).sort(), ['email', 'webhook'])
  const rows = [0, 1, 2].map((i) => ({
    ...example(base),
    player_key: 'user' + i,
    email_allowed: i === 0,
    webhook_allowed: i === 1,
  }))
  const job = await computeBatch(s, next, rows, 'everyone', false)
  assert.deepEqual(
    job.rows.map((r) => r.eval?.action),
    ['email', 'webhook', 'no_action'],
  )
  const sync = await syncBatch(s, next.id, job.id)
  assert.deepEqual(await syncBatch(s, next.id, job.id), sync)
  assert.equal(sync.skipped, 1)
})
