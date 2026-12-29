import test from 'node:test'
import assert from 'node:assert/strict'
import { example, schema, v299Defaults, type Binding, type ExperimentArm } from '../lib/domain'
import { experimentArm } from '../lib/experiment'
import { demoExperiment } from '../lib/experiment-demo'
import { buildExperimentReport } from '../lib/experiment-report'
import { bindBatch, finish, precompute, prepare, webhook } from '../lib/service'
import { audiencePolicy } from '../lib/paths'
import { Store } from '../lib/store'
import { payment, policy, setup } from './payment-fixture'

const experiment = { ai: 40, manual: 40, holdout: 20, priority: ['email', 'webhook'] }
const config = { ...policy('contextual'), experiment }
const member = (b: Binding, arm: ExperimentArm, prefix = 'user') => {
  for (let i = 0; i < 1000; i++) {
    const player = prefix + i
    if (experimentArm(b.config.experiment!, b.id, player) === arm) return player
  }
  throw Error('No sample in ' + arm)
}
const input = (b: Binding, player: string, extra = {}) => ({
  params: { run_id: b.config.run },
  custom_params: { ...example(b.config), player_key: player, ...extra },
})

test('validate shares and manual action list and reject incompatible routing contracts', () => {
  assert.deepEqual(schema.parse(config).experiment, experiment)
  for (const patch of [
    { ai: 0, manual: 80 },
    { ai: 40.5, manual: 39.5 },
    { holdout: 19 },
    { priority: [] },
    { priority: ['email', 'email'] },
    { priority: ['unknown'] },
    { priority: ['no_action'] },
    { seed: 'caller-controlled' },
  ])
    assert.equal(schema.safeParse({ ...config, experiment: { ...experiment, ...patch } }).success, false)
  assert.equal(schema.safeParse({ ...audiencePolicy('thompson'), experiment }).success, false)
  assert.equal(schema.safeParse({ ...config, revenue: undefined, algorithm: 'random' }).success, false)
})

test('assignment is order independent, stable per binding and follows configured traffic', () => {
  const cfg = { ...experiment, ai: 20, manual: 15, holdout: 65 }
  const ids = Array.from({ length: 10000 }, (_, i) => 'p' + i)
  const arms = ids.map((id) => experimentArm(cfg, 'one', id))
  assert.deepEqual(
    arms,
    ids
      .slice()
      .reverse()
      .map((id) => experimentArm(cfg, 'one', id))
      .reverse(),
  )
  assert.notDeepEqual(
    arms,
    ids.map((id) => experimentArm(cfg, 'two', id)),
  )
  for (const arm of ['ai', 'manual', 'holdout'] as const)
    assert.ok(Math.abs(arms.filter((a) => a === arm).length / 100 - cfg[arm]) < 2)
})

test('first webhook enrolls once, caller cannot set arm, controls do not train and no contact uses no budget', async (t) => {
  const { s, launch, read, feedback, time } = setup(t)
  const b = launch({
    ...config,
    rules: {
      audience: [],
      frequency: null,
      budgets: [{ action: 'email', dailyCents: 5, unitCents: 5 }],
    },
  })
  const ai = member(b, 'ai')
  const first = member(b, 'manual'),
    fallback = member(b, 'manual', 'second'),
    skip = member(b, 'manual', 'third')
  const holdout = member(b, 'holdout')
  const rows = [
    input(b, holdout, { arm: 'ai' }),
    input(b, first),
    input(b, fallback),
    input(b, skip, { webhook_allowed: false }),
    input(b, ai),
    input(b, 'ineligible', { email_allowed: false, webhook_allowed: false, in_app_allowed: false }),
  ]
  await webhook(s, b.id, rows, true)
  assert.equal(buildExperimentReport(s, b).assigned, 0)
  assert.equal(s.all('request_item', b.id).length, 0)
  assert.deepEqual((await webhook(s, b.id, rows)).data.fail_list, [])
  assert.equal(read(b, first).eval.action, 'email')
  assert.equal(read(b, fallback).eval.action, 'webhook')
  assert.equal(read(b, skip).eval.action, 'no_action')
  assert.equal(read(b, skip).eval.arm, 'manual')
  assert.equal(read(b, ai).eval.arm, 'ai')
  assert.ok(read(b, ai).eval.scores.length)
  assert.equal(read(b, holdout).route, 'R01|no_action')
  assert.equal(read(b, holdout).eval.arm, 'holdout')
  assert.equal(read(b, 'ineligible').eval.arm, undefined)
  assert.equal(
    s.db.prepare('SELECT COUNT(*) AS n FROM contact_usage WHERE player IN (?,?)').get(holdout, skip)?.n,
    0,
  )
  const original = s.all('decision', b.id)
  await webhook(s, b.id, rows.reverse())
  assert.deepEqual(s.all('decision', b.id), original)
  time(6)
  feedback(b, 'first', [payment(holdout, 'natural', 1200)])
  const report = buildExperimentReport(s, b)
  assert.equal(report.assigned, 5)
  assert.equal(report.ready, 5)
  assert.equal(report.arms[2].perUserCents, 1200)
  assert.equal(report.arms[1].costCents, 5)
  assert.equal(s.model(b.id).n, 1)
})

test('bound batch is not a denominator; revoked consent suppresses sending without dropping ITT', async (t) => {
  const { s, launch, read } = setup(t)
  const b = launch({ ...config, mode: 'batch' })
  const list = (['manual', 'holdout', 'ai'] as const).map((arm) => input(b, member(b, arm)))
  const rows = list.map((r) => r.custom_params)
  const batch = precompute(s, b, rows, 'first')
  const preview = precompute(s, b, rows.slice().reverse(), 'preview', true)
  assert.deepEqual(
    preview.rows.map((r) => r.eval?.arm),
    ['ai', 'holdout', 'manual'],
  )
  bindBatch(s, b, batch.id, 1)
  assert.equal(buildExperimentReport(s, b).assigned, 0)
  const manual = rows[0].player_key
  const response = await webhook(s, b.id, [input(b, manual, { email_allowed: false }), list[1]])
  assert.deepEqual(response.data.fail_list, [])
  assert.equal(read(b, manual).eval.arm, 'manual')
  assert.ok(read(b, manual).eval.blocked)
  assert.equal(read(b, manual).eval.action, 'no_action')
  assert.equal(buildExperimentReport(s, b).assigned, 2)
  assert.equal(s.model(b.id).n, 0)
})

test('rejected assignment survives retries and blocks a second enrollment until the common horizon', (t) => {
  const { s, launch, read, time } = setup(t)
  const b = launch({ ...config, actions: config.actions.map((a) => ({ ...a, attributionHours: 1 })) })
  const player = member(b, 'manual')
  const row = input(b, player)
  const original = prepare(s, b.id, row, 1, 'one')
  finish(s, original, 'rejected')
  const retry = prepare(s, b.id, row, 1, 'two')
  assert.equal(retry.d?.id, original.d?.id)
  finish(s, retry, 'rejected')
  assert.equal(read(b, player).eval.arm, 'manual')
  assert.equal(buildExperimentReport(s, b).arms[1].rejected, 1)
  time(2)
  const next = launch({ ...config, run: 'R02' })
  const later = input(next, player)
  assert.equal(prepare(s, next.id, later, 1, 'three').item.error, 'UPLIFT_WINDOW_OPEN')
  time(6)
  assert.ok(prepare(s, next.id, later, 1, 'four').d?.eval.arm)
})

test('example uses real routing and settlement without advancing the clock or touching current decisions', (t) => {
  const { s, launch } = setup(t)
  const b = launch(config)
  const now = s.now()
  const id = s.tx(() => demoExperiment(s))
  const report = buildExperimentReport(s, s.get('binding', id)!)
  assert.equal(report.assigned, 720)
  assert.ok(report.final)
  assert.equal(s.model(id).n, report.arms[0].assigned)
  assert.equal(demoExperiment(s), id)
  assert.equal(s.now(), now)
  assert.equal(buildExperimentReport(s, b).assigned, 0)
  const real = new Store('test', ':memory:')
  t.after(() => real.db.close())
  assert.throws(() => demoExperiment(real), /SIMULATION_ONLY/)
})

test('V2.9.9 nested exploration is limited to AI and cannot train on a revoked batch candidate', async (t) => {
  const { s, launch, read, time, feedback } = setup(t)
  const b = launch({
    ...config,
    mode: 'batch',
    revenue: {
      capCents: 10000,
      costs: [],
      payGuard: { referenceBps: 3000, maxDropBps: 100 },
      uplift: { minSamples: 2, exploreBps: 1000, v250: v299Defaults },
    },
  })
  const ai = member(b, 'ai')
  const manual = member(b, 'manual')
  const holdout = member(b, 'holdout')
  const rows = [ai, manual, holdout].map((player) => input(b, player))
  const batch = precompute(
    s,
    b,
    rows.map((r) => r.custom_params),
    'nested',
  )
  assert.ok(batch.rows[0].eval?.uplift?.v250?.earlyGuard)
  assert.equal(batch.rows[1].eval?.uplift, undefined)
  assert.equal(batch.rows[2].eval?.uplift, undefined)
  bindBatch(s, b, batch.id, 1)
  const response = await webhook(s, b.id, [input(b, ai, { email_allowed: false }), rows[1], rows[2]])
  assert.deepEqual(response.data.fail_list, [])
  assert.equal(read(b, ai).eval.action, 'no_action')
  assert.ok(read(b, ai).eval.blocked)
  assert.equal(read(b, ai).eval.uplift, undefined)
  time(7)
  feedback(b, 'payments', [payment(holdout, 'organic', 1500)])
  assert.equal(buildExperimentReport(s, b).ready, 3)
  assert.equal(s.model(b.id).n, 0)
})
