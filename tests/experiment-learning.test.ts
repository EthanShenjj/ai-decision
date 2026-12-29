import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { day, example, hour, initialWindow, type Decision, type Policy } from '../lib/domain'
import { choose } from '../lib/engine'
import { importExecutions } from '../lib/execution'
import { ingest, settle } from '../lib/feedback'
import { previewLearning, trainable } from '../lib/learning'
import { forecast } from '../lib/monitoring'
import { journeyPolicy } from '../lib/paths'
import { publish, save } from '../lib/service'
import { Store } from '../lib/store'

const start = Date.UTC(2026, 0, 1)
const iso = (hours: number) => new Date(start + hours * hour).toISOString()

function setup(t: TestContext, tracked = false) {
  const s = new Store('simulation', ':memory:')
  t.after(() => s.db.close())
  s.put('clock', 'time', start)
  const p = journeyPolicy('thompson')
  p.experiment = { ai: 40, manual: 40, holdout: 20, priority: ['email', 'in_app', 'webhook'] }
  if (tracked) for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  const launch = (config: Policy) =>
    publish(s, p.id, save(s, config, s.get('draft', p.id)?.revision ?? 0).revision, example(config))
  const b = launch(p)
  // Keep the score set identical across all arms. Learning must depend on the
  // recorded assignment, not on whether the selected action looks voluntary.
  function assign(player: string, arm: Decision['eval']['arm'], action: string) {
    const d: Decision = {
      id: 'D_' + player,
      player,
      binding: b.id,
      at: start,
      ...initialWindow(p, action, start),
      eval: { ...choose(p, example(p), s.model(b.id), 42), arm, action },
      write: 'accepted',
      accepted: start,
      route: p.run + '|' + action,
      attempts: 1,
      rewards: [],
    }
    s.put('decision', player, d, b.id)
  }
  s.put('clock', 'time', start + 2 * day)
  function feedback(batch_id: string, players: string[]) {
    const receipt = ingest(s, {
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      batch_id,
      coverage_start: iso(0),
      coverage_end: iso(48),
      is_complete: true,
      events: players.map((player_key) => ({
        event_id: 'event_' + player_key,
        event_name: p.event,
        player_key,
        occurred_at: iso(2),
      })),
    })
    assert.deepEqual(receipt.errors, [])
    return settle(s)
  }
  return { s, p, b, assign, launch, feedback }
}

test('all arms settle but only AI learns, including voluntary no_action and inherited samples', (t) => {
  const { s, p, b, assign, launch, feedback } = setup(t)
  assign('aContact', 'ai', 'email')
  assign('aSkip', 'ai', 'no_action')
  assign('manual', 'manual', 'email')
  assign('organic', 'holdout', 'no_action')
  assert.equal(feedback('initial', ['aSkip', 'organic']), 4)
  const rows = s.all('decision', b.id)
  assert.ok(rows.every((d) => d.rewards.length === 1))
  assert.deepEqual(
    rows
      .filter(trainable)
      .map((d) => d.player)
      .sort(),
    ['aContact', 'aSkip'],
  )
  assert.equal(previewLearning(s, p).samples, 2)
  const m = s.model(b.id)
  assert.equal(m.n, 2)
  assert.equal(m.params.email.f, 1)
  assert.equal(m.params.no_action.s, 1)
  const later = { ...p, run: 'R02', experiment: undefined }
  const next = launch(later)
  const inherited = s.model(next.id)
  assert.equal(inherited.inherited, 2)
  assert.deepEqual(inherited.manifest, m.manifest)
  const preview = forecast(
    s,
    {
      ...later,
      monitor: { pair: ['email', 'in_app'], candidates: p.actions.map((a) => a.id), dailyLimit: 100 },
    },
    [b],
  )
  assert.equal(preview.users, 2)
  assert.equal(feedback('late', ['manual']), 0)
  assert.equal(settle(s, 'D_manual', b.id), 1)
  assert.equal(s.get('decision', 'manual', b.id)?.rewards.at(-1)?.value, 1)
  assert.deepEqual(s.model(b.id), m)
  assert.deepEqual(s.model(next.id), inherited)
})

test('manual delivery failure cannot change AI channel reliability, even after republishing', (t) => {
  const { s, p, b, assign, launch, feedback } = setup(t, true)
  assign('aContact', 'ai', 'email')
  assign('manual', 'manual', 'email')
  importExecutions(s, b, [
    { player_key: 'aContact', receipt_id: 'ok', delivery: 'delivered', occurred_at: iso(1) },
    { player_key: 'manual', receipt_id: 'bad', delivery: 'failed', occurred_at: iso(1) },
  ])
  feedback('initial', ['aContact'])
  assert.equal(s.model(b.id).reliability?.email, 1)
  const next = launch({ ...p, run: 'R02', experiment: undefined })
  assert.equal(s.model(next.id).reliability?.email, 1)
})
