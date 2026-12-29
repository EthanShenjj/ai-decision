import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import base from '../examples/coffeebar-0682.json'
import { coffeebarExperiment } from '../lib/coffeebar-v310'
import { day, example, hour, reward, schema, type Decision, type ExperimentArm } from '../lib/domain'
import { experimentArm } from '../lib/experiment'
import { buildExperimentReport } from '../lib/experiment-report'
import { ingest } from '../lib/feedback'
import { syncExperimentLogins, syncLogins } from '../lib/login-feedback'
import { decisionModel, isLoginExperiment, isLoginPolicy, pool } from '../lib/login-model'
import { loginReader, type ReadLogins } from '../lib/login-query'
import { finish, pause, prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'

const at = Date.parse('2026-12-25T17:00:00+08:00')
const end = at + 3 * day
const fail: ReadLogins = async () => {
  throw Error('unexpected query')
}
function fixture(t: TestContext) {
  const prior = new Map(
    ['TA_PROFILE_PROJECT_ID', 'TA_PROFILE_ACCOUNTS'].map((key) => [key, process.env[key]]),
  )
  const s = new Store('test', ':memory:')
  t.after(() => {
    s.db.close()
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  s.now = () => at
  const p = coffeebarExperiment()
  p.experiment!.coldStart!.explorePercent = 0
  const draft = save(s, p, 0)
  const b = publish(s, p.id, draft.revision, example(p))
  const accounts: string[] = []
  process.env.TA_PROFILE_PROJECT_ID = '1772'
  let suffix = 0
  function add(
    arm?: ExperimentArm,
    write: 'accepted' | 'rejected' | 'unknown' = 'accepted',
    blocked = false,
  ) {
    let player: string
    do {
      player = 'demo-' + ++suffix
    } while (arm && experimentArm(p.experiment!, b.id, player) !== arm)
    accounts.push(player)
    process.env.TA_PROFILE_ACCOUNTS = accounts.join(',')
    const job = prepare(
      s,
      b.id,
      {
        params: { run_id: p.run },
        custom_params: { ...(!blocked && example(p)), player_key: player },
      },
      suffix,
      'R',
    )
    assert.equal(job.item.error, undefined)
    finish(s, job, write)
    const d = s.get('decision', player, b.id)!
    if (arm) assert.equal(d.eval.arm, arm)
    return d
  }
  function clock(ms: number) {
    s.now = () => ms
  }
  return { s, p, b, clock, add, report: () => buildExperimentReport(s, b) }
}
function events(hits: Decision[], latest: number | null): ReadLogins {
  const found = new Set(hits.map((d) => d.id))
  return async (windows) =>
    new Map(
      windows.map((w) => [
        w.id,
        {
          first: found.has(w.id) ? w.at : null,
          count: found.has(w.id) ? 3 : 0,
          latest,
        },
      ]),
    )
}

test('1772 observes all three arms through pause and delivery failures, excluding only non-entrants from ITT', async (t) => {
  const { s, p, b, clock, add, report } = fixture(t)
  const ok = add('ai'),
    failed = add('ai'),
    rejected = add('ai', 'rejected'),
    unknown = add('ai', 'unknown')
  const manual = add('manual'),
    holdout = add('holdout')
  const skipped = add(undefined, 'accepted', true)
  assert.equal(skipped.eval.arm, undefined)
  s.put('decision', failed.player, { ...failed, delivery: 'failed' }, b.id)
  assert.equal(holdout.eval.action, 'no_action')
  assert.equal(manual.eval.action, 'normal')
  pause(s, b, true, 'stop new enrollment')
  process.env.TA_PROFILE_ACCOUNTS = ''
  const positives = [ok, failed, rejected, unknown, holdout]
  const poll = (latest: number | null) =>
    syncExperimentLogins(s, async (windows, now) => {
      assert.ok(!windows.some((w) => w.player === skipped.player))
      return events(positives, latest)(windows, now)
    })
  clock(at + hour)
  assert.equal((await poll(at)).queried, 6)
  const observing = await poll(at)
  assert.equal(observing.queried, 1)
  assert.equal(observing.ready, 0)
  assert.equal(s.all('event', p.source).length, 5)
  assert.equal(s.all('receipt', p.source).length, 5)
  assert.equal(report().ready, 0)
  clock(end + hour / 4 - 1)
  assert.equal((await poll(end)).ready, 5)
  clock(end + hour)
  assert.equal((await poll(end - 1)).ready, 5)
  const r = await poll(end)
  assert.deepEqual(r, {
    checked: end + hour,
    bindings: 1,
    assigned: 6,
    queried: 1,
    ready: 6,
    hits: 5,
    samples: 1,
  })
  assert.deepEqual(
    report().arms.map((a) => [a.arm, a.assigned, a.converted]),
    [
      ['ai', 4, 4],
      ['manual', 1, 0],
      ['holdout', 1, 1],
    ],
  )
  assert.equal(s.model(b.id).manifest[0].split('@')[0], ok.id)
  assert.equal(reward(s.get('decision', failed.player, b.id)!), undefined)
  assert.equal(reward(s.get('decision', rejected.player, b.id)!), undefined)
  assert.equal(reward(s.get('decision', manual.player, b.id)!), 0)
  assert.equal(s.all('event', p.source).length, 5)
  clock(end + 7 * day)
  assert.equal((await syncExperimentLogins(s, fail)).queried, 0)
})

test('1772 experiment rejects manual batches, keeps the legacy pool separate, and starts each binding fresh', async (t) => {
  const { s, p, b, clock, add } = fixture(t)
  const legacy = schema.parse(base)
  assert.ok(isLoginPolicy(legacy))
  assert.ok(!isLoginPolicy({ ...legacy, experiment: p.experiment }))
  assert.ok(!isLoginExperiment(legacy))
  assert.ok(isLoginExperiment(p))
  assert.ok(!isLoginPolicy(p))
  const d = add('ai')
  clock(end + hour)
  assert.throws(
    () =>
      ingest(s, {
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: 'ta72_fake',
        coverage_start: new Date(at).toISOString(),
        coverage_end: new Date(end).toISOString(),
        is_complete: true,
        events: [],
      }),
    /LOGIN_FEEDBACK_MANAGED/,
  )
  assert.equal(s.all('receipt').length, 0)
  const next = coffeebarExperiment('CB0682_V31_R02')
  const draft = save(s, next, 1)
  const other = publish(s, next.id, draft.revision, example(next))
  assert.equal((await syncExperimentLogins(s, events([d], end))).samples, 1)
  assert.equal(decisionModel(s, b).n, 1)
  assert.equal(decisionModel(s, other).n, 0)
  assert.equal((await syncLogins(s, [], fail)).samples, 0)
  assert.equal(s.model(pool).n, 0)
  assert.equal(s.all('model', b.id).length, 1)
})

test('1772 batches late hits across TA pages and publishes one correction model per binding', async (t) => {
  const { s, b, clock, add, report } = fixture(t)
  const rows = Array.from({ length: 101 }, () => add('ai'))
  clock(end + hour)
  assert.equal((await syncExperimentLogins(s, events([], end))).samples, 101)
  assert.equal(s.all('model', b.id).length, 1)
  clock(end + 2 * day)
  let calls = 0
  const read = loginReader(async () => {
    const page = rows.slice(calls * 100, ++calls * 100)
    return {
      returned_rows: page.length,
      has_more: false,
      rows: page.map((d) => [d.id, 1, 1, end - 1, end]),
    }
  })
  const result = await syncExperimentLogins(s, read)
  assert.equal(calls, 2)
  assert.equal(result.ready, 101)
  assert.equal(result.hits, 101)
  assert.equal(report().arms[0].converted, 101)
  assert.equal(s.all('model', b.id).length, 2)
  assert.equal(s.model(b.id).n, 101)
  for (const d of s.all('decision', b.id))
    assert.deepEqual(
      d.rewards.map((r) => r.value),
      [0, 1],
    )
  assert.equal((await syncExperimentLogins(s, fail)).queried, 0)
  assert.equal(s.all('model', b.id).length, 2)
})

test('1772 experiment keeps TA reads outside the transaction and rolls back stale or partial results', async (t) => {
  const { s, b, clock, add, report } = fixture(t)
  const a = add('ai'),
    h = add('holdout')
  clock(end + hour)
  await assert.rejects(
    syncExperimentLogins(s, async () => new Map()),
    /LOGIN_QUERY_INCOMPLETE/,
  )
  await assert.rejects(
    syncExperimentLogins(s, async (windows, now) => {
      s.tx(() => s.put('decision', h.player, { ...h, eval: { ...h.eval, arm: 'manual' } }, b.id))
      return events([a], end)(windows, now)
    }),
    /LOGIN_STATE_CHANGED/,
  )
  assert.equal(report().ready, 0)
  assert.equal(s.all('event').length, 0)
  assert.equal(s.all('receipt').length, 0)
  assert.equal(s.all('model').length, 0)
})
