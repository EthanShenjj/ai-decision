import assert from 'node:assert/strict'
import test from 'node:test'
import { example, schema, type ExperimentArm, type Policy } from '../lib/domain'
import { choose } from '../lib/engine'
import { experimentArm, routeExperiment, suppressRevoked } from '../lib/experiment'
import { journeyPolicy } from '../lib/paths'
import { finish, prepare } from '../lib/service'
import { setup } from './payment-fixture'

const guard = { minSamples: 2, explorePercent: 10 }
const experiment = { ai: 45, manual: 45, holdout: 10, priority: ['email'], coldStart: guard }
const policy = { ...journeyPolicy('contextual'), experiment }
const cold = { id: 'M000', params: {} }
const mature = { ...cold, id: 'M001', coldStart: { samples: 2, converted: 1 } }
function playerIn(arm: ExperimentArm, binding = 'run', prefix = 'p') {
  for (let n = 0; n < 1000; n++) {
    const player = prefix + n
    if (experimentArm(experiment, binding, player) === arm) return player
  }
  throw Error('Missing arm')
}

test('cold-start settings are opt-in, bounded and separate from revenue optimization', () => {
  assert.deepEqual(schema.parse(policy).experiment, experiment)
  const valid = (coldStart: unknown) =>
    schema.safeParse({ ...policy, experiment: { ...experiment, coldStart } }).success
  for (const minSamples of [0, -1, 1.5, 100001]) assert.ok(!valid({ ...guard, minSamples }))
  for (const explorePercent of [-1, 2.5, 51]) assert.ok(!valid({ ...guard, explorePercent }))
  assert.ok(valid({ ...guard, explorePercent: 0 }))
  assert.ok(!valid({ ...guard, enabled: true }))
  assert.ok(!schema.safeParse({ ...policy, revenue: { capCents: 100 } }).success)
  const unguarded = { ...policy, experiment: { ...experiment, coldStart: undefined } }
  const row = example(policy)
  assert.deepEqual(routeExperiment('run', playerIn('ai'), unguarded, row, cold, 34), {
    ...choose(unguarded, row, cold, 34),
    arm: 'ai',
  })
})

test('stable exploration is independent of model seed and leaves both outer controls alone', () => {
  const row = example(policy)
  let assigned = 0
  const alternatives = new Map<string, number>()
  for (let n = 0; n < 10000; n++) {
    const player = 'P' + n
    const decision = routeExperiment('run', player, policy, row, cold, n)
    assert.equal(decision.arm, experimentArm(experiment, 'run', player))
    if (decision.arm !== 'ai') {
      assert.equal(decision.coldStart, undefined)
      assert.equal(decision.action, decision.arm === 'manual' ? 'email' : 'no_action')
      continue
    }
    assigned++
    const again = routeExperiment('run', player, policy, row, cold, n + 10000)
    assert.equal(again.action, decision.action)
    assert.equal(again.coldStart?.mode, decision.coldStart?.mode)
    assert.equal(decision.coldStart?.reason, 'samples')
    assert.equal(decision.coldStart?.baseline, 'email')
    if (decision.action === 'email') assert.equal(decision.coldStart?.mode, 'baseline')
    else {
      assert.equal(decision.coldStart?.mode, 'explore')
      alternatives.set(decision.action, (alternatives.get(decision.action) ?? 0) + 1)
    }
  }
  const explored = [...alternatives.values()].reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(explored / assigned - 0.1) < 0.02)
  for (const id of ['no_action', 'in_app', 'webhook'])
    assert.ok(Math.abs((alternatives.get(id) ?? 0) / explored - 1 / 3) < 0.09)
})

test('baseline and exploration cannot override consent, frequency, or exhausted budgets', () => {
  const p: Policy = {
    ...policy,
    experiment: { ...experiment, priority: ['email', 'webhook', 'in_app'] },
    rules: {
      audience: [],
      frequency: { hours: 24, max: 1 },
      budgets: [{ action: 'email', dailyCents: 1, unitCents: 1 }],
    },
  }
  const row = { ...example(p), webhook_allowed: false }
  const spent = { email: 1 }
  const selected = new Set()
  for (let i = 0; i < 200; i++) {
    const player = playerIn('ai', 'run', 'user_' + i + '_')
    const d = routeExperiment('run', player, p, row, cold, i, { spent, contacts: 0 })
    assert.equal(d.coldStart?.baseline, 'in_app')
    selected.add(d.action)
    if (d.action === 'in_app') {
      const revoked = suppressRevoked(p, d, { ...row, in_app_allowed: false })
      assert.equal(revoked.action, 'no_action')
      assert.equal(revoked.arm, 'ai')
      assert.deepEqual(revoked.coldStart, d.coldStart)
    }
  }
  assert.deepEqual(selected, new Set(['in_app', 'no_action']))
  const restricted = {
    ...policy,
    experiment: { ...experiment, coldStart: { ...guard, explorePercent: 0 } },
  }
  const noBaseline = routeExperiment(
    'run',
    playerIn('ai'),
    restricted,
    { ...row, email_allowed: false },
    cold,
    42,
  )
  assert.equal(noBaseline.arm, 'ai')
  assert.equal(noBaseline.action, 'no_action')
  assert.equal(noBaseline.coldStart?.baseline, 'no_action')
  const blocked = routeExperiment('run', playerIn('ai'), p, row, cold, 42, { contacts: 1, spent })
  assert.ok(blocked.blocked)
  assert.equal(blocked.arm, undefined)
  assert.equal(blocked.coldStart, undefined)
  assert.equal(blocked.action, 'no_action')
})

test('missing features retain protection, including 1772 empty login histories but not valid zeros', () => {
  const p: Policy = {
    ...policy,
    source: 'coffeebar_1772',
    features: [
      ...policy.features.filter((f) => f.eligibilityOnly),
      ...['active_days_30d', 'login_count_30d', 'days_since_login', 'order_count'].map((name) => ({
        name,
        type: 'number' as const,
        required: false,
        max: 100,
        values: [],
      })),
    ],
  }
  const row = { email_allowed: true, in_app_allowed: true }
  const reason = (extra: object, conf = p) =>
    routeExperiment('run', playerIn('ai'), conf, { ...row, ...extra }, mature, 42).coldStart?.reason
  assert.equal(reason({}), 'missing')
  const empty = { active_days_30d: 0, login_count_30d: 0 }
  assert.equal(reason(empty), 'missing')
  assert.equal(reason({ ...empty, order_count: 0 }), 'ready')
  assert.equal(reason({ login_count_30d: 2, active_days_30d: 1, days_since_login: 0 }), 'ready')
  assert.equal(reason(empty, { ...p, source: 'another_project' }), 'ready')
  assert.equal(reason({}, { ...p, algorithm: 'thompson' }), 'ready')
})

test('only mature current-binding AI samples with positive feedback release the guard', (t) => {
  const { s, launch, time, feedback } = setup(t)
  const p = { ...policy, experiment: { ...experiment, coldStart: { ...guard, explorePercent: 0 } } }
  const b = launch(p)
  const row = example(p)
  function decide(arm: ExperimentArm, key: string) {
    const player = playerIn(arm, b.id, key)
    const job = prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: { ...row, player_key: player },
      },
      1,
      key,
    )
    assert.equal(job.item.error, undefined)
    finish(s, job, 'accepted')
    assert.equal(job.d?.eval.arm, arm)
    return player
  }
  const event = (player_key: string) => ({
    player_key,
    event_name: p.event,
    event_id: 'event_' + player_key,
    occurred_at: new Date(s.now() + 1000).toISOString(),
  })
  const first = decide('ai', 'one')
  const controls = [event(decide('manual', 'manual')), event(decide('holdout', 'organic'))]
  const current = () => routeExperiment(b.id, playerIn('ai', b.id), p, row, s.model(b.id), 42)
  assert.equal(current().coldStart?.samples, 0)
  time(24)
  feedback(b, 'batch1', controls)
  assert.deepEqual(s.model(b.id).coldStart, { samples: 1, converted: 0 })
  assert.equal(current().coldStart?.reason, 'samples')
  decide('ai', 'two')
  time(48)
  feedback(b, 'batch2', [])
  assert.equal(current().coldStart?.reason, 'no_conversion')
  const hit = event(decide('ai', 'three'))
  time(72)
  feedback(b, 'batch3', [hit])
  const released = current()
  assert.equal(released.coldStart?.mode, 'released')
  assert.equal(released.coldStart?.samples, 3)
  assert.equal(released.coldStart?.converted, 1)
  assert.equal(released.action, choose(p, row, s.model(b.id), 42).action)
  assert.equal(released.coldStart?.proposed, released.action)
  // A retry keeps the original guard decision even after newer samples release it.
  assert.equal(decide('ai', 'one'), first)
  assert.equal(s.get('decision', first, b.id)?.eval.coldStart?.mode, 'baseline')
  const next = launch({ ...p, run: 'R02' })
  const inherited = s.model(next.id)
  assert.equal(inherited.inherited, 3)
  const fresh = routeExperiment(next.id, playerIn('ai', next.id), next.config, row, inherited, 42)
  assert.equal(fresh.coldStart?.samples, 0)
  assert.equal(fresh.coldStart?.mode, 'baseline')
})
