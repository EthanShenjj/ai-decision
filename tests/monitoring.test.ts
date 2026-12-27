import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { day, hour, example, schema, type Policy, type Binding, type Decision } from '../lib/domain'
import { detect, probeChoice, week, wilson, type Observation } from '../lib/drift'
import { choose, train } from '../lib/engine'
import { matureCutoff, previewLearning, previewMonitor, refreshLearning } from '../lib/learning'
import { adaptation, monitorUsage, report, stopAdaptation } from '../lib/monitoring'
import {
  activeBoost,
  advanceAdaptation,
  boostRate,
  decayWeight,
  explorationRate,
  type Adaptation,
} from '../lib/adaptation'
import { ingest, settle } from '../lib/feedback'
import { journeyPolicy, audiencePolicy } from '../lib/paths'
import { bindBatch, computeBatch, pause, publish, save, webhook } from '../lib/service'
import { syncBatch } from '../lib/audiences'
import { digest, Store } from '../lib/store'
import { state } from '../lib/workspace'
import login from '../examples/coffeebar-0682.json'

const start = Date.UTC(2026, 0, 1) - 8 * hour
const policy = journeyPolicy('thompson')
const monitor: NonNullable<Policy['monitor']> = {
  pair: ['email', 'in_app'],
  candidates: policy.actions.map((a) => a.id),
  dailyLimit: 500,
}
const p = { ...policy, hours: 72, learning: 'recent' as const, monitor }
function setup(t: TestContext) {
  const s = new Store('simulation', ':memory:')
  s.put('clock', 'time', start)
  t.after(() => s.db.close())
  function launch(config: Policy, reset = false) {
    const rev = save(s, config, s.get('draft', config.id)?.revision ?? 0).revision
    return publish(
      s,
      config.id,
      rev,
      example(config),
      reset
        ? {
            action: 'reset',
            reason: '新素材',
            token: previewLearning(s, config).token,
          }
        : undefined,
    )
  }
  return { s, launch }
}
function cohort(w: number, hits: number[], size = 250): Observation[] {
  return monitor.pair.flatMap((action, j) =>
    Array.from({ length: size }, (_, i) => ({
      at: start + w * week + hour,
      player: [w, j, i].join('_'),
      action,
      value: +(i < hits[j]),
    })),
  )
}
const old = [70, 20],
  recent = [20, 70]
const base = [...cohort(0, old), ...cohort(1, old)]
function inspect(rows: Observation[], weeks = 3) {
  return detect(monitor.pair, rows, start, start + weeks * week, 72)
}

test('only closed UTC+8 weeks count, then confirm with an independent week against frozen history', () => {
  const rows = [...base, ...cohort(2, recent), ...cohort(3, recent)]
  const first = start + 21 * day + 72 * hour
  assert.equal(detect(monitor.pair, rows, start, matureCutoff(first - 1, 72), 72).checks.length, 0)
  const warning = inspect(rows)
  assert.equal(warning.checks[0].status, 'warning')
  assert.equal(warning.next, first + week)
  const final = inspect(rows.reverse(), 4)
  assert.deepEqual(
    final.checks.map((c) => c.status),
    ['warning', 'confirmed'],
  )
  assert.deepEqual(final.checks[0].baseline, final.checks[1].baseline)
  assert.deepEqual(
    final.checks[1].recent.arms.map((a) => a.valid),
    [250, 250],
  )
  assert.deepEqual(
    inspect([...base, ...cohort(2, recent), ...cohort(3, old)], 4).checks.map((c) => c.status),
    ['warning', 'dismissed'],
  )
})
test('one indecisive transition week can be held out, with no rolling search or repeated players', () => {
  const mixed = cohort(2, [43, 43])
  const rows = [...base, ...mixed, ...cohort(3, recent), ...cohort(4, recent)]
  const checks = inspect(rows, 5).checks
  assert.deepEqual(
    checks.map((c) => c.status),
    ['stable', 'warning', 'confirmed'],
  )
  assert.equal(checks[2].baseline.end, start + 2 * week)
  const repeated = cohort(4, recent).map((r) => ({ ...r, player: r.player.replace('4_', '3_') }))
  assert.equal(inspect([...rows.slice(0, -500), ...repeated], 5).checks.at(-1)?.status, 'insufficient')
  const quiet = inspect([...base, ...mixed, ...cohort(3, [43, 43]), ...cohort(4, recent)], 5)
  assert.equal(quiet.checks.at(-1)?.baseline.start, start + 2 * week)
  assert.equal(quiet.checks.at(-1)?.status, 'stable')
})

test('minimum size, intervals, effect floor, incomplete data, loss gap and common decline suppress reversal', () => {
  const status = (r: Observation[]) => inspect([...base, ...r]).checks[0].status
  assert.equal(status(cohort(2, recent, 199)), 'insufficient')
  assert.equal(status(cohort(2, recent, 200)), 'warning')
  assert.equal(status(cohort(2, [45, 58])), 'stable') // >5pp but intervals overlap
  assert.equal(status(cohort(2, [150, 190], 1000)), 'stable') // <5pp
  assert.equal(status(cohort(2, [40, 5])), 'decline')
  const r = cohort(2, recent)
  r[0].issue = 'coverage'
  assert.equal(status(r), 'quality')
  r[0].issue = 'delivery'
  assert.equal(status(r), 'quality')
  r[0].issue = undefined
  for (const row of r.slice(0, 14)) delete row.value
  assert.equal(status(r), 'quality')
  assert.deepEqual(wilson(0, 0), [0, 1])
  assert.ok(wilson(0, 200)[1] < 0.02)
  assert.ok(wilson(200, 200)[0] > 0.98)
  const repeated = cohort(2, recent).map((r) => ({ ...r, player: r.player.replace('2_', '1_') }))
  assert.equal(status(repeated), 'insufficient')
})

function member(b: Binding, index: number, path?: string) {
  for (let i = 0; i < 10000; i++) {
    const id = 'P' + index + '_' + i
    const key = digest(['monitor-v1', b.id, id])
    const probe = probeChoice(
      parseInt(key.slice(0, 8), 16) / 2 ** 32,
      parseInt(key.slice(8, 16), 16) / 2 ** 32,
      b.config.monitor!.candidates,
    )
    if (probe && (!path || probe.action === path)) return id
  }
  throw Error('no matching probe')
}
test('real-time monitored routing follows eligibility, preserves per-item receipts and obeys both caps', async (t) => {
  const { s, launch } = setup(t)
  const b = launch({
    ...p,
    monitor: { ...monitor, dailyCents: 5 },
    rules: {
      audience: [],
      frequency: null,
      budgets: [{ action: 'email', unitCents: 5, dailyCents: 1000 }],
    },
  })
  const req = (i: number) => ({
    params: { run_id: p.run },
    custom_params: { ...example(p), player_key: member(b, i, 'email') },
  })
  const ineligible = { ...req(0), custom_params: { ...req(0).custom_params, email_allowed: false } }
  const payload = [ineligible, req(1), req(2)]
  await webhook(s, b.id, payload, true)
  assert.equal(monitorUsage(s, p, s.now()).count, 0)
  const result = await webhook(s, b.id, payload)
  assert.deepEqual(result, { return_code: 0, return_message: '', data: { fail_list: [] } })
  const decisions = s.all('decision', b.id)
  assert.equal(decisions[0].eval.probe, undefined)
  assert.notEqual(decisions[0].eval.action, 'email')
  assert.equal(decisions[1].route, p.run + '|email')
  assert.deepEqual(decisions[1].eval.probe, {
    probability: 0.02,
    conditional: 0.25,
    action: 'email',
    candidates: monitor.candidates,
  })
  assert.equal(decisions[2].eval.probe, undefined)
  assert.deepEqual(await webhook(s, b.id, payload), result)
  assert.deepEqual(s.all('decision', b.id), decisions)
  assert.deepEqual(monitorUsage(s, p, s.now()), { count: 1, cents: 5 })
  s.put('clock', 'time', s.now() + day)
  assert.equal(monitorUsage(s, p, s.now()).count, 0)
  assert.equal(previewMonitor(s, b.config).users, 2)
})

test('TA predictions use only their two eligible channels, cap reservations once and survive sync retries', async (t) => {
  const { s, launch } = setup(t)
  const channels: [string, string] = ['email', 'webhook']
  const b = launch({
    ...audiencePolicy('contextual'),
    monitor: { pair: channels, candidates: channels, dailyLimit: 1 },
  })
  const rows = [0, 1].map((i) => ({
    ...example(b.config),
    player_key: member(b, i),
    email_allowed: true,
    webhook_allowed: true,
  }))
  const trial = await computeBatch(s, b, rows, 'preview', true)
  assert.ok(!trial.rows[0].eval?.probe)
  const batch = await computeBatch(s, b, rows, 'test', false)
  assert.equal(batch.rows[0].eval?.probe?.conditional, 0.5)
  assert.equal(batch.rows[1].eval?.probe, undefined)
  const sync = await syncBatch(s, b.id, batch.id)
  assert.deepEqual(await syncBatch(s, b.id, batch.id), sync)
  assert.deepEqual(
    s.all('decision', b.id).map((d) => d.eval),
    batch.rows.map((r) => r.eval),
  )
  assert.equal(monitorUsage(s, b.config, s.now()).count, 1)
})
test('legacy traffic, incompatible cohorts, unsupported algorithms and shared login cannot seed monitoring', (t) => {
  const { s, launch } = setup(t)
  assert.throws(() => schema.parse({ ...p, algorithm: 'random' }))
  assert.throws(() => schema.parse({ ...p, monitor: { ...monitor, pair: ['email', 'email'] } }))
  assert.throws(() => schema.parse({ ...p, monitor: { ...monitor, candidates: ['email', 'in_app'] } }))
  const db = new Store('test', ':memory:')
  t.after(() => db.db.close())
  const shared = schema.parse(login)
  assert.throws(
    () =>
      save(
        db,
        {
          ...shared,
          monitor: {
            ...monitor,
            pair: ['normal', 'member'],
            candidates: shared.actions.map((a) => a.id),
          },
        },
        0,
      ),
    /SHARED_LEARNING/,
  )
  const a = launch({ ...p, monitor: undefined })
  assert.equal(report(s, a.id), undefined)
  s.put('clock', 'time', start + week)
  const b = launch({ ...p, run: 'R02' })
  assert.equal(report(s, b.id)?.start, start + week)
  s.put('clock', 'time', start + 2 * week)
  const c = launch({ ...p, run: 'R03', monitor: { ...monitor, pair: ['webhook', 'email'] } })
  assert.equal(report(s, c.id)?.start, start + 2 * week)
  s.put('clock', 'time', start + 3 * week)
  const d = launch({ ...c.config, run: 'R04' }, true)
  assert.equal(report(s, d.id)?.start, start + 3 * week)
})

function seeder(s: Store) {
  return (b: Binding, rows: Observation[]) =>
    s.tx(() => {
      const events = []
      const at = rows[0].at
      const end = at + 72 * hour
      for (const row of rows) {
        const ev = choose(p, example(p), { id: 'M000', params: {} }, 7)
        const decision: Decision = {
          player: row.player,
          id: 'D' + row.player,
          binding: b.id,
          at,
          end,
          eval: {
            ...ev,
            action: row.action,
            probe: {
              action: row.action,
              candidates: monitor.candidates,
              probability: 0.02,
              conditional: 0.25,
            },
          },
          route: b.config.run + '|' + row.action,
          write: 'accepted',
          accepted: at,
          attempts: 1,
          gaps: [[at, end]],
          rewards: [],
        }
        s.put('decision', row.player, decision, b.id)
        if (row.value)
          events.push({
            event_id: 'E' + row.player,
            player_key: row.player,
            event_name: p.event,
            occurred_at: new Date(at + hour).toISOString(),
          })
      }
      s.put('clock', 'time', end)
      ingest(s, {
        source_id: p.source,
        population_id: p.population,
        batch_id: 'B' + at,
        event_name: p.event,
        coverage_start: new Date(at).toISOString(),
        coverage_end: new Date(end).toISOString(),
        is_complete: true,
        events,
      })
      assert.equal(settle(s), rows.length)
    })
}
test('settlement publishes and retracts cross-run alerts once, without revising routes or training policy', (t) => {
  const { s, launch } = setup(t)
  const seed = seeder(s)
  const a = launch(p)
  seed(a, cohort(0, old))
  seed(a, cohort(1, old))
  s.put('clock', 'time', start + 2 * week)
  const b = launch({ ...p, run: 'R02' })
  seed(b, cohort(2, recent))
  assert.equal(report(s, b.id)?.checks.length, 0)
  s.put('clock', 'time', start + 3 * week + 72 * hour)
  settle(s)
  const snapshot = state(s, b.id)
  assert.equal(snapshot.monitorStatus?.[b.id], 'warning')
  assert.equal(snapshot.monitoring?.checks[0].baseline.arms[0].valid, 500)
  const audit = () => s.all('audit', b.id).filter((a) => a.message.startsWith('路径监测'))
  assert.equal(audit().length, 1)
  settle(s)
  assert.equal(audit().length, 1)
  seed(b, cohort(3, recent))
  s.put('clock', 'time', start + 4 * week + 72 * hour)
  settle(s)
  const current = state(s, b.id)
  assert.equal(current.monitorStatus?.[b.id], 'confirmed')
  assert.equal(audit().length, 2)
  // Withdrawing a first-week label cancels the frozen comparison. The next
  // ordinary 14-day baseline no longer includes that week.
  const first = s.all('decision', a.id)[0]
  s.put('decision', first.player, { ...first, delivery: 'failed' }, a.id)
  refreshLearning(s, a)
  assert.equal(report(s, b.id)?.checks.at(-1)?.status, 'stable')
  assert.ok(audit().some((a) => a.message.includes('已撤回')))
  s.put('decision', first.player, first, a.id)
  // A second-week failure remains inside both windows and pauses sampling.
  const row = s.all('decision', a.id).find((d) => d.at >= start + week)!
  s.put('decision', row.player, { ...row, delivery: 'failed' }, a.id)
  refreshLearning(s, a)
  assert.equal(report(s, b.id)?.checks[0].status, 'quality')
  assert.equal(report(s, b.id)?.checks.at(-1)?.status, 'quality')
  assert.ok(audit().some((a) => a.message.includes('修订')))
  assert.equal(s.get('meta', b.id, 'monitor-paused'), '1')
  assert.equal(s.model(b.id).n, 1999)
  assert.deepEqual(s.all('decision', b.id), current.decisions)
  s.put('decision', row.player, row, a.id)
  refreshLearning(s, a)
  assert.equal(report(s, b.id)?.checks.at(-1)?.status, 'confirmed')
  assert.equal(s.get('meta', b.id, 'monitor-paused'), '')
  assert.equal(s.model(b.id).n, 2000)
  const count = audit().length
  refreshLearning(s, a)
  assert.equal(audit().length, count)
})

const auto = { ...p, monitor: { ...monitor, autoAdapt: true } }
const confirmedAt = start + 4 * week + 72 * hour
function reversal(t: TestContext, config: Policy = auto, delay = 0) {
  const { s, launch } = setup(t)
  const b = launch(config),
    seed = seeder(s)
  for (let i = 0; i < 4; i++) {
    seed(b, cohort(i, i < 2 ? old : recent))
    s.put('clock', 'time', start + (i + 1) * week + 72 * hour + (i === 3 ? delay : 0))
    refreshLearning(s, b)
    if (i < 3) assert.equal(adaptation(s, b.id)?.periods.length ?? 0, 0)
  }
  assert.equal(report(s, b.id)?.checks.at(-1)?.status, 'confirmed')
  return { s, b, launch }
}
function extra(b: Binding, index: number) {
  for (let i = 0; i < 10000; i++) {
    const player = 'extra_' + index + '_' + i,
      key = digest(['monitor-v1', b.id, player])
    const probe = probeChoice(
      parseInt(key.slice(0, 8), 16) / 2 ** 32,
      parseInt(key.slice(8, 16), 16) / 2 ** 32,
      monitor.candidates,
      boostRate,
    )
    if (probe?.baseline === false && probe.action === 'email') return player
  }
  throw Error('no extra probe')
}
const request = (b: Binding, player: string) => ({
  params: { run_id: b.config.run },
  custom_params: { ...example(b.config), player_key: player },
})

test('acceleration needs recent global TS and full eligibility, ignores old P1 evidence on opt-in', (t) => {
  assert.throws(() => schema.parse({ ...auto, learning: 'cumulative' }))
  assert.throws(() => schema.parse({ ...auto, algorithm: 'contextual' }))
  assert.throws(() =>
    schema.parse({
      ...auto,
      monitor: { ...auto.monitor, candidates: ['email', 'in_app', 'no_action'] },
    }),
  )
  const { s, b, launch } = reversal(t, p)
  assert.equal(adaptation(s, b.id), undefined)
  const next = launch({ ...auto, run: 'R02' })
  assert.equal(report(s, next.id)?.checks.at(-1)?.status, 'confirmed')
  assert.equal(adaptation(s, next.id)?.periods.length, 0)
})
test('each signal is consumed once, cooldown and post-boost baseline are both mandatory', () => {
  const checks = inspect([...base, ...cohort(2, recent), ...cohort(3, recent)], 4).checks
  const state: Adaptation = { periods: [] }
  function update(offset: number, from: number) {
    const now = confirmedAt + offset * day
    const c = structuredClone(checks.at(-1)!)
    c.baseline.start = confirmedAt + from * day
    c.recent.end = now - 72 * hour
    advanceAdaptation(state, [c], now, c.recent.end)
  }
  update(0, -31)
  update(0, -31)
  assert.equal(explorationRate(state, confirmedAt + week - 1), 0.08)
  assert.equal(explorationRate(state, confirmedAt + week), 0.02)
  update(14, -17)
  assert.equal(state.blocked, '冷却期内')
  update(28, -3)
  assert.equal(state.blocked, '等待新的完整基线')
  update(42, 11)
  assert.equal(state.periods.length, 2)
  assert.equal(decayWeight(start, start + 49 * day, state.periods), 2 ** (-42 / 28 - 7 / 3.5))
  assert.equal(decayWeight(start + 30 * day, start + 35 * day, state.periods), 2 ** (-5 / 3.5))
  assert.equal(decayWeight(start + 36 * day, start + 35 * day, state.periods), 1)
})
test('pause across midnight preserves applied decay and resume cannot replay the signal', (t) => {
  const { s, b } = reversal(t, auto, 23 * hour)
  s.put('clock', 'time', s.now() + 2 * hour)
  refreshLearning(s, b)
  const weight = s.model(b.id).decay!.weight
  pause(s, b, true, '暂停')
  assert.equal(adaptation(s, b.id)?.periods[0].reason, '策略暂停')
  assert.equal(s.model(b.id).decay!.weight, weight)
  pause(s, b, false, '恢复')
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0.02)
})
test('a mixed learning history blocks acceleration even when the monitored pair passes', (t) => {
  const { s, launch } = setup(t),
    seed = seeder(s)
  const first = launch({ ...p, monitor: undefined })
  seed(first, cohort(0, old, 1))
  const d = s.all('decision', first.id)[0]
  d.eval.scores = d.eval.scores.filter((x) => x.id !== 'webhook')
  delete d.eval.probe
  s.put('decision', d.player, d, first.id)
  s.put('clock', 'time', start + week)
  const next = launch({ ...auto, run: 'R02' })
  for (let i = 1; i <= 4; i++) seed(next, cohort(i, i <= 2 ? old : recent))
  s.put('clock', 'time', confirmedAt + week)
  refreshLearning(s, next)
  assert.equal(report(s, next.id)?.checks.at(-1)?.status, 'confirmed')
  assert.equal(adaptation(s, next.id)?.blocked, '存在其他候选集')
  assert.equal(adaptation(s, next.id)?.periods.length, 0)
})
test('compatible publication continues the window, then restores normal decay without rebound', async (t) => {
  const { s, b, launch } = reversal(t)
  const before = s.model(b.id)
  assert.equal(before.decay?.periods?.[0].from, start + 4 * week)
  refreshLearning(s, b)
  assert.equal(s.model(b.id).id, before.id)
  assert.equal(s.all('audit', b.id).filter((a) => a.message.includes('复核通过')).length, 1)
  s.put('clock', 'time', confirmedAt + 2 * day)
  const next = launch({ ...auto, run: 'R02' })
  assert.equal(activeBoost(state(s, next.id).adaptation, s.now())?.end, confirmedAt + week)
  s.put('clock', 'time', confirmedAt + week)
  await webhook(s, next.id, [request(next, extra(next, 2))])
  assert.equal(s.all('decision', next.id)[0].eval.probe, undefined)
  refreshLearning(s, next)
  const weight = s.model(next.id).decay!.weight
  assert.ok(Math.abs(weight - before.decay!.weight * 0.25) < 1e-8)
  s.put('clock', 'time', confirmedAt + week + day)
  refreshLearning(s, next)
  assert.ok(Math.abs(s.model(next.id).decay!.weight - weight * 2 ** (-1 / 28)) < 1e-8)
  const clean = launch({ ...auto, run: 'R03' }, true)
  assert.deepEqual(adaptation(s, clean.id)?.periods, [])
  assert.equal(s.model(clean.id).id, 'M000')
})
test('baseline probes remain comparable at 8%, extra allocations train and retries are immutable', async (t) => {
  const { s, b } = reversal(t)
  const payload = [request(b, member(b, 5, 'email')), request(b, extra(b, 5))]
  const receipt = await webhook(s, b.id, payload)
  assert.deepEqual(receipt, { return_code: 0, return_message: '', data: { fail_list: [] } })
  const rows = payload.map((r) => s.get('decision', r.custom_params.player_key, b.id)!)
  assert.deepEqual(
    rows.map((d) => d.eval.probe?.baseline),
    [true, false],
  )
  assert.ok(rows.every((d) => d.eval.probe?.probability === 0.08 && d.eval.probe.conditional === 0.25))
  stopAdaptation(s, b, '人工停用')
  stopAdaptation(s, b, '人工停用')
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0)
  assert.deepEqual(await webhook(s, b.id, payload), receipt)
  assert.deepEqual(monitorUsage(s, p, s.now()), { count: 2, cents: 0, extra: 1, extraCents: 0 })
  const other = member(b, 6)
  await webhook(s, b.id, [request(b, other)])
  assert.equal(s.get('decision', other, b.id)?.eval.probe, undefined)
  s.put('clock', 'time', confirmedAt + 4 * day)
  ingest(s, {
    source_id: p.source,
    population_id: p.population,
    batch_id: 'more',
    event_name: p.event,
    coverage_start: new Date(confirmedAt).toISOString(),
    coverage_end: new Date(confirmedAt + 72 * hour).toISOString(),
    is_complete: true,
    events: [],
  })
  settle(s)
  assert.equal(report(s, b.id)?.progress.arms[0].assigned, 1)
  assert.equal(s.model(b.id).n, 2003)
  assert.equal(s.all('audit', b.id).filter((a) => a.message.includes('人工停用')).length, 1)
})
test('retraction and quality issues stop a boost, corrections never replay it', (t) => {
  const { s, b } = reversal(t)
  const first = s.all('decision', b.id)[0]
  s.put('clock', 'time', confirmedAt + day)
  s.put('decision', first.player, { ...first, delivery: 'failed' }, b.id)
  refreshLearning(s, b)
  assert.equal(adaptation(s, b.id)?.periods[0].reason, '确认信号已撤回')
  s.put('decision', first.player, first, b.id)
  refreshLearning(s, b)
  const snapshot = s.model(b.id)
  const row = s.all('decision', b.id).find((r) => r.at >= start + week)!
  s.put('decision', row.player, { ...row, delivery: 'failed' }, b.id)
  refreshLearning(s, b)
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0)
  assert.equal(s.model(b.id).id, snapshot.id)
  s.put('decision', row.player, row, b.id)
  refreshLearning(s, b)
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0.02)
  assert.equal(adaptation(s, b.id)?.periods.length, 1)
})
test('mixed eligibility ends global acceleration without forcing the winner', async (t) => {
  const { s, b } = reversal(t)
  const item = request(b, extra(b, 4))
  await webhook(s, b.id, [{ ...item, custom_params: { ...item.custom_params, email_allowed: false } }])
  const decision = s.get('decision', item.custom_params.player_key, b.id)!
  assert.notEqual(decision.eval.action, 'email')
  assert.equal(decision.eval.probe, undefined)
  assert.equal(adaptation(s, b.id)?.periods[0].reason, '存在其他候选集')
  refreshLearning(s, b)
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0.02)
})
test('extra selections consume the shared daily spend cap and end the boost immediately', async (t) => {
  const { s, b } = reversal(t, {
    ...auto,
    monitor: { ...auto.monitor, dailyCents: 5 },
    rules: {
      audience: [],
      frequency: null,
      budgets: [{ action: 'email', unitCents: 5, dailyCents: 1000 }],
    },
  })
  const payload = [request(b, extra(b, 12)), request(b, member(b, 11))]
  await webhook(s, b.id, payload)
  assert.deepEqual(monitorUsage(s, p, s.now()), { count: 1, cents: 5, extra: 1, extraCents: 5 })
  assert.equal(adaptation(s, b.id)?.periods[0].reason, '随机额度已达上限')
  assert.equal(s.get('decision', payload[1].custom_params.player_key, b.id)?.eval.probe, undefined)
  s.put('clock', 'time', s.now() + day)
  refreshLearning(s, b)
  assert.equal(activeBoost(adaptation(s, b.id), s.now()), undefined)
})

test('an extra assignment failure suspends sampling immediately without adding monitor evidence', async (t) => {
  const { s, b } = reversal(t)
  const player = extra(b, 50)
  await webhook(s, b.id, [request(b, player)])
  const original = s.get('decision', player, b.id)!
  const snapshot = s.model(b.id)
  s.put('decision', player, { ...original, delivery: 'failed' }, b.id)
  refreshLearning(s, b)
  assert.equal(report(s, b.id)?.checks.at(-1)?.status, 'confirmed')
  assert.equal(report(s, b.id)?.incident, 'delivery')
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0)
  assert.equal(s.model(b.id).id, snapshot.id)
  s.put('decision', player, original, b.id)
  refreshLearning(s, b)
  assert.equal(explorationRate(adaptation(s, b.id), s.now()), 0.02)
  assert.equal(adaptation(s, b.id)?.periods.length, 1)
})
test('random count cap trips during precompute and the bound batch keeps its assignment', async (t) => {
  const { s, b } = reversal(t, { ...auto, mode: 'batch', monitor: { ...auto.monitor, dailyLimit: 1 } })
  const rows = [extra(b, 70), extra(b, 71)].map((id) => request(b, id))
  const matrix = rows.map((row) => row.custom_params)
  const job = await computeBatch(s, b, matrix, 'p2batch', false)
  assert.equal(job.rows[0].eval?.probe?.baseline, false)
  assert.equal(job.rows[1].eval?.probe, undefined)
  assert.equal(adaptation(s, b.id)?.periods[0].reason, '随机额度已达上限')
  assert.deepEqual(await computeBatch(s, b, matrix, 'p2batch', false), job)
  bindBatch(s, b, job.id, b.version)
  stopAdaptation(s, b, '停止')
  assert.deepEqual((await webhook(s, b.id, rows)).data.fail_list, [])
  assert.equal(monitorUsage(s, p, s.now()).count, 1)
  assert.deepEqual(s.get('decision', matrix[0].player_key, b.id)?.eval.probe, job.rows[0].eval?.probe)
})
test('daily weighted counts match the raw production posterior across the decay boundary', (t) => {
  const { s, b } = reversal(t)
  s.put('clock', 'time', confirmedAt + 3 * day)
  refreshLearning(s, b)
  const snap = s.model(b.id)
  const { cutoff, periods } = snap.decay!
  const samples = [old, old, recent, recent].flatMap((hits, w) =>
    monitor.pair.flatMap((action, i) => {
      const weight = decayWeight(start + w * week + hour, cutoff, periods)
      return [
        { action, x: [], value: 1, weight: weight * hits[i] },
        { action, x: [], value: 0, weight: weight * (250 - hits[i]) },
      ]
    }),
  )
  const params = train('thompson', samples)
  for (const id of monitor.pair)
    for (const k of ['s', 'f'] as const) assert.ok(Math.abs(snap.params[id][k] - params[id][k]) < 1e-8)
})
