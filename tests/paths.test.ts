import { test } from 'node:test'
import assert from 'node:assert/strict'
import { example, schema } from '../lib/domain'
import { choose } from '../lib/engine'
import { examplePayload, journeyPolicy, learningModes, simulatedBranch, split } from '../lib/paths'
import { finish, prepare, publish, save, webhook } from '../lib/service'
import { Store } from '../lib/store'
import { initialize } from '../lib/workspace'

test('global decisions use only path eligibility, personal decisions require a scoring feature', () => {
  const global = journeyPolicy('thompson')
  const personal = journeyPolicy('contextual')
  const model = { id: 'cold', params: {} }
  const row = example(global)
  assert(examplePayload(global).every((r) => !('segment' in r.custom_params)))
  const trial = choose(global, row, model, 42)
  assert.deepEqual(trial.x, [])
  assert.deepEqual(trial, choose(global, { ...row, segment: 'unknown' }, model, 42))
  assert.throws(() => choose(personal, row, model, 42), /FEATURE_MISSING/)
  assert.throws(() => schema.parse({ ...personal, features: personal.features.slice(1) }))
  const a = choose(personal, { ...row, segment: 'A' }, model, 42)
  const restricted = choose(personal, { segment: 'A', email_allowed: true }, model, 42)
  assert.deepEqual(a.x, [1, 1, 0])
  assert.deepEqual(a.x, restricted.x)
  assert.deepEqual(restricted.scores.map((x) => x.id).sort(), ['email', 'no_action'])
  assert.deepEqual(choose(personal, { segment: 'B' }, model, 42).x, [1, 0, 1])
})

test('paired demo learns from 12 complete windows and is initialized only once in simulation', () => {
  const s = new Store('simulation', ':memory:')
  const live = new Store('test', ':memory:')
  try {
    initialize(live)
    assert.equal(live.all('binding').length, 0)
    initialize(s)
    const original = s.all('binding')
    initialize(s)
    assert.deepEqual(s.all('binding'), original)
    assert(original.some((b) => b.config.id === 'recall_batch'))
    for (const mode of learningModes) {
      const p = journeyPolicy(mode)
      const b = original.find((b) => b.config.id === p.id)!
      const model = s.model(b.id)
      assert.equal(model.n, 960)
      assert.equal(s.all('receipt', p.source).length, 12)
      const [a, bGroup] = ['A', 'B'].map((segment) => choose(p, { ...example(p), segment }, model, 42))
      if (mode === 'thompson') {
        assert.deepEqual(a, bGroup)
        const rows = s.all('decision', b.id)
        const inApp = (start: number) =>
          rows.slice(start, start + 80).filter((d) => d.eval.action === 'in_app').length
        assert(inApp(880) > inApp(0))
      } else {
        assert.equal(a.action, 'email')
        assert.equal(bGroup.action, 'in_app')
      }
    }
  } finally {
    s.db.close()
    live.db.close()
  }
})

test('feature split checks the receipt first and only accepts a complete current route', () => {
  const p = journeyPolicy('contextual')
  for (const v of [
    undefined,
    '',
    'email',
    'R00|email',
    'R01|email_old',
    'R01|unknown',
    'R01|no_action ',
  ])
    assert.equal(split(p, false, v).outcome, 'unmatched')
  for (const a of p.actions) {
    const v = p.run + '|' + a.id
    assert.equal(split(p, true, v).outcome, 'failure')
    assert.equal(split(p, false, v).outcome, a.id === 'no_action' ? 'skip' : 'route')
  }
  assert.equal(simulatedBranch(p, undefined, undefined, 'current').outcome, 'failure')
})

test('revoked eligibility fails closed on retry without rerolling an accepted decision', async () => {
  for (const mode of learningModes) {
    const p = journeyPolicy(mode)
    const s = new Store('simulation', ':memory:')
    try {
      save(s, p, 0)
      const b = publish(s, p.id, 1, example(p))
      const [row] = examplePayload(p)
      const seed = Array.from({ length: 50 }, (_, i) => i).find(
        (i) => choose(p, row.custom_params, s.model(b.id), i).action === 'email',
      )
      assert.notEqual(seed, undefined)
      const job = prepare(s, b.id, row, 1, 'retry', false, { simulationSeed: seed })
      finish(s, job, 'accepted')
      const original = s.get('decision', 'P007', b.id)!
      assert.equal(original.route, 'R01|email')
      const revoked = { ...row, custom_params: { ...row.custom_params, email_allowed: false } }
      const receipt = await webhook(s, b.id, [row, revoked])
      assert.deepEqual(receipt.data.fail_list, [{ index: 2, message: 'ACTION_INELIGIBLE' }])
      assert.deepEqual(s.get('decision', 'P007', b.id), original)
      assert.equal(simulatedBranch(p, original, 'ACTION_INELIGIBLE', 'current').outcome, 'failure')
      for (const visibility of ['old', 'missing'] as const)
        assert.equal(simulatedBranch(p, original, undefined, visibility).outcome, 'unmatched')
    } finally {
      s.db.close()
    }
  }
})
