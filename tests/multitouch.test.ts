import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { example, hour, reward, schema, status, type Binding, type Policy } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { importExecutions } from '../lib/execution'
import { ingest, settle } from '../lib/feedback'
import { compatible, trainable } from '../lib/history'
import { matchesTask } from '../lib/warm-start'
import { summarizeTouches, touchReader } from '../lib/multitouch'
import { journeyPolicy } from '../lib/paths'
import { bindBatch, finish, precompute, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { localPlan } from '../lib/agent/local'
import { metrics } from '../lib/metrics'
import { state } from '../lib/workspace'

const start = Date.UTC(2026, 6, 1)
const iso = (h: number) => new Date(start + h * hour).toISOString()
function policy(run = 'R01', algorithm: 'thompson' | 'contextual' = 'thompson'): Policy {
  const p = journeyPolicy(algorithm)
  return {
    ...p,
    run,
    hours: 6,
    multiTouch: { lookbackHours: 48 },
    actions: p.actions.map((a) => (a.id === 'no_action' ? a : { ...a, attributionFrom: 'delivered' })),
  }
}
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  const time = (h: number) => s.put('clock', 'time', start + h * hour)
  time(0)
  const launch = (p: Policy) =>
    publish(s, p.id, save(s, p, s.get('draft', p.id)?.revision ?? 0).revision, example(p))
  function decide(b: Binding, player: string, id = 'email') {
    const p = b.config,
      row = { ...example(p), player_key: player, touch: { count: 999 } }
    const model = s.model(b.id),
      touch = touchReader(s, p, s.now())(player)
    let seed = 0
    while (seed < 2000 && choose(p, row, model, seed, undefined, touch).action !== id) seed++
    assert.ok(seed < 2000)
    const job = prepare(s, b.id, { params: { run_id: p.run }, custom_params: row }, 1, 'req', false, {
      simulationSeed: seed,
    })
    finish(s, job, 'accepted')
    assert.equal(job.item.error, undefined)
    return job.d!
  }
  const read = (b: Binding, player: string) => s.get('decision', player, b.id)!
  function send(b: Binding, player: string, h: number, delivery = 'delivered') {
    return s.tx(() =>
      importExecutions(s, b, [
        { player_key: player, receipt_id: player + delivery, delivery, occurred_at: iso(h) },
      ]),
    )
  }
  function feedback(b: Binding, h: number, events: [string, number, string?][]) {
    const p = b.config
    const receipt = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      batch_id: 'batch' + h,
      event_name: p.event,
      coverage_start: iso(0),
      coverage_end: iso(h),
      is_complete: true,
      events: events.map(([player_key, at, decision_id], i) => ({
        event_name: p.event,
        event_id: 'e' + h + '_' + i,
        player_key,
        occurred_at: iso(at),
        decision_id,
      })),
    })
    assert.deepEqual(receipt.errors, [])
    return settle(s)
  }
  return { s, time, launch, decide, read, send, feedback }
}

test('actual touches cross canvases, preserve Hermes idempotency, and freeze what was knowable', (t) => {
  const { s, time, launch, decide, send, read, feedback } = setup(t)
  const p = policy()
  p.actions[1].channel = 'mail'
  const a = launch(p)
  for (const player of ['active', 'failed', 'late', 'absent']) decide(a, player)
  decide(a, 'skip', 'no_action')
  time(1)
  send(a, 'active', 0, 'sent')
  send(a, 'active', 1)
  const replay = send(a, 'active', 1)
  assert.ok('duplicate' in replay && replay.duplicate === 1)
  send(a, 'failed', 1, 'failed')
  time(8)
  feedback(a, 8, [['active', 3]])
  const b = launch({ ...policy('R02'), id: 'other', property: 'other', population: 'different' })
  const d = decide(b, 'active', 'in_app')
  assert.equal(d.route, 'R02|in_app')
  assert.deepEqual(d.eval.touch, {
    count: 1,
    recent24: 1,
    asOf: s.now(),
    last: 'mail',
    channels: { mail: { count: 1, lastAt: start + hour, responses: 1 } },
  })
  for (const player of ['failed', 'late', 'absent', 'skip', 'other'])
    assert.equal(decide(b, player).eval.touch?.count, 0)
  time(9)
  send(a, 'late', 1)
  send(b, 'active', 8)
  assert.equal(decide(b, 'late').eval.touch?.count, 0)
  assert.equal(decide(b, 'active').id, d.id)
  assert.deepEqual(read(b, 'active').eval.touch, d.eval.touch)
  const readTouch = (patch: Partial<Policy> = {}) =>
    touchReader(s, { ...p, ...patch }, s.now())('active')!
  assert.equal(readTouch().count, 2)
  assert.equal(readTouch().last, 'in_app')
  assert.equal(readTouch({ identityType: 'distinct_id' }).count, 0)
  assert.equal(readTouch({ source: 'isolated' }).count, 0)
  assert.equal(readTouch({ identity: 'isolated' }).count, 0)
  assert.equal(readTouch({ multiTouch: { lookbackHours: 1 } }).count, 1)
  assert.equal(touchReader(s, p, start + 8 * hour)('late')?.count, 0)
  time(58)
  assert.equal(readTouch().count, 0)
})

test('cross-channel and repeat overlaps credit only one owner, accept verified links, abstain on invalid links', (t) => {
  const { s, time, launch, decide, send, read, feedback } = setup(t)
  const a = launch(policy())
  const users = ['repeat', 'cross', 'linked', 'invalid', 'control', 'both']
  for (const name of users) {
    decide(a, name)
    send(a, name, 0)
  }
  time(2)
  const b = launch(policy('R02'))
  for (const name of users) {
    decide(b, name, name === 'repeat' ? 'email' : name === 'control' ? 'no_action' : 'in_app')
    if (name !== 'control') send(b, name, 2)
  }
  time(9)
  feedback(b, 9, [
    ['repeat', 3],
    ['cross', 3],
    ['linked', 3, read(a, 'linked').id],
    ['invalid', 3, read(a, 'linked').id],
    ['control', 3],
    ['both', 1],
    ['both', 3],
  ])
  for (const name of ['repeat', 'cross']) {
    assert.equal(reward(read(b, name)), 1)
    assert.equal(read(b, name).attribution?.method, 'last')
    assert.equal(status(read(a, name), s.now()), '辅助触达')
    assert.equal(read(a, name).attribution?.owner, read(b, name).id)
    assert.equal(reward(read(a, name)), undefined)
    assert.equal(trainable(read(a, name)), false)
  }
  assert.equal(read(a, 'linked').attribution?.method, 'direct')
  assert.equal(read(b, 'linked').attribution?.method, 'assisted')
  assert.equal(reward(read(a, 'control')), 1)
  assert.equal(reward(read(b, 'control')), undefined)
  for (const binding of [a, b]) {
    assert.equal(read(binding, 'invalid').ambiguous, true)
    assert.equal(reward(read(binding, 'both')), 1)
  }
  assert.notEqual(read(a, 'both').event, read(b, 'both').event)
  assert.equal(s.model(b.id).n, 6)
  assert.ok(Object.keys(s.model(b.id).touchStats!).length)
  assert.deepEqual(metrics(state(s, b.id)).touches, {
    history: 6,
    crossChannel: 0,
    direct: 0,
    unique: 0,
    last: 3,
    assisted: 2,
    unresolved: 1,
  })
  assert.equal(settle(s), 0)
})

test('late linked conversion suspends a stale negative until manual correction and never credits the newer path', (t) => {
  const { s, time, launch, decide, send, read, feedback } = setup(t)
  const a = launch(policy())
  decide(a, 'p')
  send(a, 'p', 0)
  time(2)
  const b = launch(policy('R02'))
  decide(b, 'p', 'in_app')
  send(b, 'p', 2)
  time(8)
  feedback(b, 8, [])
  assert.equal(s.model(b.id).n, 2)
  time(9)
  const id = read(a, 'p').id
  feedback(a, 9, [['p', 4, id]])
  assert.ok(read(a, 'p').conflict)
  assert.equal(reward(read(a, 'p')), undefined)
  assert.equal(reward(read(b, 'p')), undefined)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(settle(s, id), 1)
  assert.equal(s.model(b.id).n, 1)
  assert.equal(reward(read(a, 'p')), 1)
  assert.equal(reward(read(b, 'p')), undefined)
  assert.equal(read(a, 'p').rewards.length, 2)
})

test('no-history model draws match the legacy path for both algorithms', () => {
  for (const algorithm of ['contextual', 'thompson'] as const) {
    const p = policy('R01', algorithm),
      legacy = { ...p, multiTouch: undefined }
    const empty = summarizeTouches(start, 48, [])
    const row = example(p)
    const observations = p.actions.map((a, i) => ({
      action: a.id,
      value: i % 2,
      weight: 10,
      features: row,
      fold: false,
    }))
    const current = { id: 'm', ...fitModel(p, observations) }
    const old = { id: 'm', ...fitModel(legacy, observations) }
    assert.deepEqual(
      choose(p, row, current, 42, undefined, empty).scores,
      choose(legacy, row, old, 42).scores,
    )
  }
})

test('late execution moves credit off an already trained predecessor without rewriting the prediction', (t) => {
  const { s, time, launch, decide, send, read, feedback } = setup(t)
  const a = launch(policy())
  decide(a, 'p')
  send(a, 'p', 0)
  time(2)
  const b = launch(policy('R02'))
  const snapshot = decide(b, 'p', 'in_app').eval.touch
  time(10)
  feedback(b, 10, [['p', 3]])
  assert.equal(s.model(a.id).n, 1)
  assert.equal(reward(read(a, 'p')), 1)
  send(b, 'p', 2)
  assert.equal(s.model(a.id).n, 0)
  assert.equal(read(a, 'p').rewards.length, 1)
  assert.equal(reward(read(a, 'p')), undefined)
  assert.equal(reward(read(b, 'p')), 1)
  assert.equal(s.model(b.id).n, 1)
  assert.deepEqual(read(b, 'p').eval.touch, snapshot)
  assert.equal(settle(s), 0)
})

test('simultaneous, opt-out and mixed identity windows never resolve by iteration order', (t) => {
  const { s, time, launch, decide, send, read, feedback } = setup(t)
  const a = launch(policy())
  for (const id of ['tie', 'legacy', 'identity', 'direct']) {
    decide(a, id)
    send(a, id, 0)
  }
  const b = launch(policy('R02'))
  for (const id of ['tie', 'direct']) {
    decide(b, id, 'in_app')
    send(b, id, 0)
  }
  time(1)
  const c = launch({ ...policy('R03'), multiTouch: undefined })
  decide(c, 'legacy')
  send(c, 'legacy', 1)
  const d = launch({ ...policy('R04'), identityType: 'distinct_id' })
  decide(d, 'identity')
  send(d, 'identity', 1)
  time(10)
  feedback(a, 10, [
    ['tie', 2],
    ['legacy', 2],
    ['identity', 2],
    ['direct', 2, read(b, 'direct').id],
  ])
  for (const id of ['tie', 'legacy', 'identity']) assert.ok(read(a, id).ambiguous)
  assert.equal(reward(read(b, 'direct')), 1)
  assert.equal(s.model(c.id).n, 0)
})

test('precompute snapshots survive execution receipts between calculation and activation', (t) => {
  const { s, launch, decide, send, time } = setup(t)
  const a = launch(policy())
  decide(a, 'p')
  time(2)
  const b = launch({ ...policy('R02'), mode: 'batch' })
  const batch = precompute(s, b, [{ ...example(b.config), player_key: 'p' }], 'file')
  assert.equal(batch.rows[0].eval?.touch?.count, 0)
  time(3)
  send(a, 'p', 1)
  bindBatch(s, b, batch.id, b.version)
  const d = decide(b, 'p')
  assert.equal(d.eval.touch?.asOf, start + 2 * hour)
  assert.equal(d.eval.touch?.count, 0)
  assert.equal(touchReader(s, b.config, s.now())('p')?.count, 1)
})

for (const algorithm of ['contextual', 'thompson'] as const)
  test(
    algorithm + ' learns opposite preferences from frozen channel histories and respects eligibility',
    () => {
      const p = policy('R01', algorithm)
      const row = example(p),
        samples: Observation[] = []
      const contexts = ['email', 'in_app'].map((channel) =>
        summarizeTouches(
          start,
          48,
          [1, 2].map((i) => ({ at: start - i * hour, channel, responded: false })),
        ),
      )
      for (const touch of contexts)
        for (const action of ['email', 'in_app'])
          for (const value of [0, 1]) {
            const positive = touch.last !== action
            samples.push({
              action,
              touch,
              features: row,
              fold: false,
              value,
              weight: positive === !!value ? 190 : 10,
            })
          }
      const model = { id: 'M001', ...fitModel(p, samples) }
      for (const t of contexts) {
        const e = choose(p, row, model, 42, undefined, t)
        const mean = (id: string) => e.scores.find((s) => s.id === id)!.mean!
        assert.ok(mean(t.last!) < 0.25)
        assert.ok(mean(t.last === 'email' ? 'in_app' : 'email') > 0.75)
        assert.ok(
          !choose(p, { ...row, email_allowed: false }, model, 42, undefined, t).scores.some(
            (s) => s.id === 'email',
          ),
        )
      }
    },
  )

test('strategy compatibility, receipt requirements and Agent lookback are independent of attribution hours', () => {
  const p = policy()
  assert.ok(!schema.safeParse({ ...journeyPolicy('thompson'), multiTouch: p.multiTouch }).success)
  assert.ok(!schema.safeParse({ ...p, multiTouch: { lookbackHours: 721 } }).success)
  assert.ok(!schema.safeParse({ ...p, algorithm: 'random' }).success)
  assert.ok(!compatible(p, { ...p, multiTouch: undefined }))
  assert.ok(!compatible(p, { ...p, multiTouch: { lookbackHours: 24 } }))
  assert.ok(!matchesTask({ ...p, id: 'other', multiTouch: undefined }, p))
  const q = structuredClone(p)
  q.actions[1].channel = 'mail'
  assert.ok(!compatible(p, q))
  const plan = localPlan('召回沉默玩家，邮件和Push，开启多触点，回看5天')
  assert.ok('plan' in plan)
  assert.deepEqual(plan.config.multiTouch, { lookbackHours: 120 })
  assert.equal(plan.config.hours, 72)
  assert.ok(plan.config.actions.every((a) => a.id === 'no_action' || a.attributionFrom === 'delivered'))
  const edit = localPlan('关闭多触点', plan.plan)
  assert.ok('plan' in edit && !edit.config.multiTouch)
  assert.ok(edit.config.actions.every((a) => a.id === 'no_action' || a.attributionFrom === 'delivered'))
  const revised = localPlan('回看 36 小时', plan.plan)
  assert.ok(
    'plan' in revised && revised.config.multiTouch?.lookbackHours === 36 && revised.config.hours === 72,
  )
})
