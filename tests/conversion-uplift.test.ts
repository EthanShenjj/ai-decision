import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { upliftCoffeebarExperiment, verifiedCoffeebarExperiment } from '../lib/coffeebar-v310'
import { example, hour, schema, type Decision, type ExperimentArm, type Row } from '../lib/domain'
import { experimentArm, routeExperiment, suppressRevoked } from '../lib/experiment'
import { fitConversionUplift } from '../lib/conversion-uplift'
import { compatible, trainable } from '../lib/history'
import { importHermes } from '../lib/hermes-reconciliation'
import { finish, prepare } from '../lib/service'
import { settle } from '../lib/feedback'
import { refreshEligibility } from '../lib/quota'
import { setup } from './payment-fixture'

const empty = { id: 'M000', params: {} }
const iso = (ms: number) => new Date(ms).toISOString()
const receipt = (d: Decision) => ({
  receipt_id: d.id,
  decision_id: d.id,
  run_id: d.route.split('|')[0],
  player_key: d.player,
  route: d.route,
  action_id: d.eval.action,
  flow_uuid: 'flow_34',
  node_id: '1',
  message_id: 'm_' + d.id,
  delivery: 'sent',
  occurred_at: iso(d.at + hour / 2),
})

test('conversion uplift must use a verified contextual experiment with fresh randomized support', () => {
  const p = upliftCoffeebarExperiment()
  const e = p.experiment!
  assert.equal(compatible(verifiedCoffeebarExperiment(), p), false)
  assert.equal(compatible(p, upliftCoffeebarExperiment('NEXT_RUN')), false)
  for (const changes of [
    { algorithm: 'thompson' },
    { mode: 'batch' },
    { learning: 'recent' },
    { experiment: { ...e, verification: undefined } },
    { experiment: { ...e, coldStart: { ...e.coldStart, explorePercent: 0 } } },
    { actions: p.actions.map((a) => (a.id === 'member' ? { ...a, attributionHours: 3 } : a)) },
  ])
    assert.equal(schema.safeParse({ ...p, ...changes }).success, false)
})

test('probes are reproducible, uniform over eligible actions and independent of outer controls', () => {
  const p = upliftCoffeebarExperiment()
  const row = { ...example(p), cart_allowed: false }
  const counts: Record<string, number> = { normal: 0, member: 0, no_action: 0 }
  let ai = 0
  for (let i = 0; i < 6000; i++) {
    const id = 'id_' + i
    const e = routeExperiment('fixed', id, p, row, empty, i)
    const u = e.conversionUplift
    if (e.arm !== 'ai') {
      assert.equal(e.action, e.arm === 'manual' ? 'normal' : 'no_action')
      assert.equal(u, undefined)
      continue
    }
    ai++
    assert.ok(u)
    assert.deepEqual(u.candidates, ['normal', 'member', 'no_action'])
    assert.equal(u.reason, 'samples')
    assert.equal(u.control, null)
    assert.ok(Math.abs(u.probability - (e.action === 'normal' ? 0.8 : 0.1)) < 1e-10)
    if (u.mode === 'probe') counts[e.action]++
    else assert.equal(e.action, 'normal')
    if (i < 100) assert.deepEqual(routeExperiment('fixed', id, p, row, empty, i + 8100), e)
  }
  for (const count of Object.values(counts)) assert.ok(Math.abs(count / ai - 0.1) < 0.025)
})

test('missing profiles and constrained budgets never expand the exploration set', () => {
  const p = upliftCoffeebarExperiment()
  const ids = Array.from({ length: 200 }, (_, i) => 'p' + i).filter(
    (id) => experimentArm(p.experiment!, 'B', id) === 'ai',
  )
  for (const id of ids) {
    const e = routeExperiment('B', id, p, { menu_allowed: true }, empty, 8)
    assert.equal(e.action, 'normal')
    assert.equal(e.conversionUplift?.reason, 'missing')
    assert.equal(e.conversionUplift?.probability, 1)
  }
  p.rules = {
    audience: [],
    frequency: null,
    budgets: [{ action: 'member', dailyCents: 4, unitCents: 4 }],
  }
  const usage = { contacts: 0, spent: { member: 4 } }
  const row = { ...example(p), cart_allowed: false }
  const full = ids.map((id) => routeExperiment('B', id, p, row, empty, 1))
  const control = full.find((e) => e.action === 'no_action')!
  assert.ok(control)
  assert.equal(refreshEligibility(p, control, row, usage).blocked, true)
  assert.equal(suppressRevoked(p, control, { ...row, member_allowed: false }).blocked, true)
  for (const id of ids) {
    const e = routeExperiment('B', id, p, row, empty, 1, usage)
    assert.deepEqual(e.conversionUplift?.candidates, ['normal', 'no_action'])
    assert.notEqual(e.action, 'member')
    const blocked = routeExperiment('B', id, p, { ...row, menu_allowed: false }, empty, 1, usage)
    assert.equal(blocked.blocked, true)
    assert.equal(blocked.arm, undefined)
  }
})

function scenario(t: TestContext) {
  const { s, launch, time, feedback, read } = setup(t)
  const p = upliftCoffeebarExperiment()
  p.experiment!.coldStart!.minSamples = 90
  const b = launch(p)
  const profile = (member_progress: number) => ({ ...example(p), member_progress, cart_allowed: false })
  let serial = 0
  // Fill a synthetic response table via the real routing and receipt path.
  function assign(
    arm: ExperimentArm,
    action: string,
    progress: number,
    probe = true,
    cart_allowed = false,
  ) {
    const row = { ...profile(progress), cart_allowed }
    for (let i = 0; i < 1000; i++) {
      const player = 'player_' + ++serial
      if (experimentArm(p.experiment!, b.id, player) !== arm) continue
      const e = routeExperiment(b.id, player, p, row, empty, 0)
      if (e.action !== action || (arm === 'ai' && (e.conversionUplift?.mode === 'probe') !== probe))
        continue
      const job = prepare(
        s,
        b.id,
        { params: { run_id: p.run }, custom_params: { ...row, player_key: player } },
        serial,
        'test',
      )
      finish(s, job, 'accepted')
      assert.equal(job.item.error, undefined)
      assert.deepEqual(job.d!.eval.conversionUplift, e.conversionUplift)
      return job.d!
    }
    throw Error('no matching random draw')
  }
  const login = (d: Decision) => ({
    event_id: 'l_' + d.id,
    player_key: d.player,
    event_name: 'login',
    occurred_at: iso(d.at + hour),
  })
  const sync = (receipts: unknown[], complete = false) =>
    s.tx(() => importHermes(s, b, { receipts, complete_through: complete ? iso(s.now()) : undefined }))

  return { s, launch, time, feedback, read, p, b, assign, sync, login, profile }
}

test('an execution watermark alone releases a settled probe without training a new run', (t) => {
  const { s, b, assign, launch, time, feedback, sync } = scenario(t)
  const d = assign('ai', 'normal', 10)
  time(73)
  feedback(b, 'no_logins', [])
  sync([receipt(d)])
  assert.equal(s.model(b.id).n, 0)
  sync([], true)
  assert.equal(s.model(b.id).n, 1)
  const next = launch(upliftCoffeebarExperiment('NEXT_RUN'))
  assert.equal(s.model(next.id).n, 0)
})

test('incomplete or failed probe cohorts cannot select only successful sends for learning', (t) => {
  const { s, b, assign, time, feedback, sync, login, read } = scenario(t)
  const high = assign('ai', 'normal', 100)
  const missing = assign('ai', 'member', 0)
  assign('ai', 'no_action', 25)
  const otherSet = assign('ai', 'normal', 45, true, true)
  time(24)
  const successful = assign('ai', 'normal', 100)
  const failed = assign('ai', 'member', 0)
  assign('ai', 'no_action', 50)
  time(97)
  sync(
    [receipt(high), receipt(otherSet), receipt(successful), { ...receipt(failed), delivery: 'failed' }],
    true,
  )
  feedback(b, 'partial', [login(high), login(successful)], false)
  assert.equal(s.model(b.id).n, 0)
  feedback(b, 'complete', [])
  assert.equal(trainable(read(b, failed.player)), false)
  assert.equal(s.model(b.id).n, 1)
  assert.equal(s.model(b.id).coldStart?.converted, 0)
  sync([receipt(missing)], true)
  assert.equal(s.model(b.id).n, 4)
  assert.equal(s.model(b.id).coldStart?.converted, 1)
  assert.deepEqual(s.model(b.id).conversionUplift?.byAction.no_action, { samples: 1, converted: 0 })
})

test('only mature randomized probes drive individualized uplift, suppression and corrected snapshots', (t) => {
  const { s, b, p, assign, time, feedback, sync, login, read, profile } = scenario(t)
  const external = [
    assign('manual', 'normal', 100),
    assign('holdout', 'no_action', 100),
    assign('ai', 'normal', 100, false),
  ]
  const probes: Decision[] = []
  const events = external.map(login)
  for (const progress of [0, 100]) {
    const hits =
      progress === 0 ? { normal: 5, member: 1, no_action: 16 } : { normal: 2, member: 18, no_action: 6 }
    for (const [action, n] of Object.entries(hits)) {
      const size = progress === 0 ? 20 : action === 'normal' ? 19 : action === 'member' ? 21 : 20
      for (let i = 0; i < size; i++) {
        const d = assign('ai', action, progress)
        probes.push(d)
        if (i < n) events.push(login(d))
      }
    }
  }
  time(73)
  feedback(b, 'login_1', events)
  assert.equal(s.model(b.id).n, 0)
  const receipts = [...external, ...probes].filter((d) => d.eval.action !== 'no_action').map(receipt)
  sync(receipts)
  assert.equal(s.model(b.id).n, 0)
  sync([], true)
  const model = s.model(b.id)
  assert.equal(model.n, 120)
  assert.equal(model.coldStart?.samples, 120)
  assert.equal(model.conversionUplift?.samples, 120)
  assert.deepEqual(model.conversionUplift?.byAction.no_action, { samples: 40, converted: 22 })
  for (const d of external) assert.equal(trainable(read(b, d.player)), false)
  for (const d of probes) assert.equal(trainable(read(b, d.player)), true)
  const forged = read(b, probes[0].player)
  forged.eval.conversionUplift!.probability = 0.5
  assert.equal(trainable(forged), false)
  sync(receipts, true)
  assert.equal(s.model(b.id).id, model.id)

  const policyChoice = (row: Row) =>
    routeExperiment(b.id, external[2].player, p, row, model, 8).conversionUplift!
  // Preserve the design and support, but simulate only one rare login.
  const sparseRows = probes.map((d, i) => {
    const copy = read(b, d.player)
    copy.rewards.at(-1)!.value = Number(i === 0)
    return copy
  })
  const sparse = { id: 'sparse', ...fitConversionUplift(p, sparseRows) }
  const rare = routeExperiment(b.id, external[2].player, p, profile(100), sparse, 8).conversionUplift!
  assert.equal(rare.reason, 'no_conversion')
  assert.equal(rare.mode, 'fallback')
  assert.ok(rare.scores.every((s) => s.lift === null))
  const high = policyChoice(profile(100))
  assert.equal(high.mode, 'uplift')
  assert.equal(high.action, 'member')
  assert.ok(high.control! < 0.45)
  assert.ok(high.scores.find((s) => s.action === 'member')!.lift! > 0.3)
  const low = policyChoice(profile(0))
  assert.equal(low.mode, 'suppress')
  assert.equal(low.action, 'no_action')
  assert.ok(low.scores.filter((s) => s.action !== 'no_action').every((s) => s.lift! < 0))
  const novel = policyChoice({ ...profile(100), member_allowed: false })
  assert.equal(novel.mode, 'fallback')
  assert.equal(novel.control, null)
  assert.equal(novel.action, 'normal')
  p.experiment!.uplift!.minLiftPercent = 99
  assert.equal(policyChoice(profile(100)).mode, 'suppress')
  // Only one path has fewer than 40 probes. Do not interpret it as harmful.
  p.experiment!.uplift!.minPerAction = 40
  assert.equal(policyChoice(profile(0)).mode, 'fallback')

  const late = probes[19]
  feedback(b, 'late_1', [login(late)])
  assert.equal(s.model(b.id).n, 0)
  assert.equal(
    routeExperiment(b.id, external[2].player, p, profile(0), s.model(b.id), 8).conversionUplift?.mode,
    'fallback',
  )
  s.tx(() => settle(s, late.id))
  const corrected = s.model(b.id)
  assert.notEqual(corrected.id, model.id)
  assert.equal(corrected.n, 120)
  assert.equal(corrected.conversionUplift?.byAction.normal.converted, 8)
  const silent = probes.find((d) => d.eval.action === 'no_action')!
  sync([{ ...receipt(silent), action_id: 'normal' }], true)
  assert.equal(s.model(b.id).n, 0)
  assert.equal(s.model(b.id).conversionUplift?.samples, 0)
})
