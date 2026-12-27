import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, hour, reward, schema, v251Defaults, v262Defaults, type Policy } from '../lib/domain'
import { choose, fitModel, type Observation } from '../lib/engine'
import { fitDecisions, importFutureNets } from '../lib/learning'
import { trainable } from '../lib/history'
import { summarizeTouches } from '../lib/multitouch'
import { financials } from '../lib/profit'
import { payment, policy, setup, start } from './payment-fixture'

function config(): Policy {
  const p = policy('contextual')
  p.multiTouch = { lookbackHours: 168 }
  p.hours = 12
  for (const a of p.actions) {
    if (a.id === 'no_action') continue
    a.attributionHours = a.id === 'email' ? 12 : 4
    a.attributionFrom = a.id === 'in_app' ? 'sent' : 'delivered'
  }
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 20, billing: 'sent', couponCents: 100 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: { ...v262Defaults } },
  }
  return schema.parse(p)
}

test('V2.6.2 enables integrated feedback explicitly, preserving eligibility and receipt requirements', () => {
  const p = config()
  p.revenue!.uplift!.v250 = v251Defaults
  assert.throws(() => schema.parse(p))
  p.revenue!.uplift!.v250 = { ...v262Defaults, fastRecovery: false }
  assert.throws(() => schema.parse(p))
  p.revenue!.uplift!.v250 = v262Defaults
  p.actions[0].attributionFrom = 'decision'
  assert.throws(() => schema.parse(p))
})

test('V2.6.2 settles channels on their own clocks and trains on comparable cohorts and organic windows', (t) => {
  const { s, time, launch, decide, send, feedback, read } = setup(t)
  const b = launch(config())
  for (const [user, id] of [
    ['fast', 'webhook'],
    ['slow', 'email'],
    ['ctrl', 'no_action'],
    ['failed', 'email'],
    ['pending', 'email'],
  ])
    decide(b, user, id)
  time(1)
  send(b, 'fast', 1)
  send(b, 'failed', 1, 'sent')
  time(2)
  send(b, 'failed', 2, 'failed')
  time(6)
  send(b, 'slow', 6)
  feedback(b, 'early', [
    payment('fast', 'p1', 1000, 4),
    payment('fast', 'at-end', 2000, 5),
    payment('slow', 'before', 1000, 2),
    payment('ctrl', 'organic', 500, 3),
  ])
  assert.equal(read(b, 'fast').rewards.at(-1)?.amountCents, 1000)
  assert.equal(s.model(b.id).n, 0)
  time(13)
  const events = [payment('slow', 'delayed', 2400, 12), payment('ctrl', 'outside', 1500, 4)]
  feedback(b, 'middle', events)
  assert.equal(s.model(b.id).n, 0)
  time(19)
  feedback(b, 'late', [])
  const model = s.model(b.id)
  assert.equal(model.n, 3)
  assert.equal(read(b, 'slow').end, start + 18 * hour)
  assert.equal(read(b, 'slow').rewards.at(-1)?.amountCents, 2400)
  assert.equal(read(b, 'ctrl').rewards.at(-1)?.amountCents, 2000)
  assert.equal(read(b, 'ctrl').controlCents?.webhook, 500)
  assert.equal(trainable(read(b, 'failed')), false)
  assert.equal(financials(b.config, read(b, 'failed')).netCents, -20)
  assert.equal(reward(read(b, 'pending')), undefined)
  const scored = choose(b.config, example(b.config), model, 3)
  assert.equal(scored.scores.find((s) => s.id === 'webhook')!.uplift!.controlNetCents, 500)
  assert.equal(scored.scores.find((s) => s.id === 'email')!.uplift!.controlNetCents, 2000)
  assert.equal(feedback(b, 'repeated', events).duplicate, 2)
  assert.equal(s.model(b.id).id, model.id)
  // Late transactions update neither the accepted reward nor the training
  // cohort until review resolves the conflict.
  feedback(b, 'disputed', [payment('ctrl', 'new', 100, 2)])
  assert.equal(read(b, 'ctrl').conflict, true)
  assert.equal(s.model(b.id).n, 2)
})

test('V2.6.2 longer comparisons neither change a short control settlement nor invent missing coverage', (t) => {
  const { s, launch, time, decide, feedback, read } = setup(t)
  const p = config()
  p.hours = 4
  const b = launch(p)
  decide(b, 'u', 'no_action')
  time(5)
  feedback(b, 'one', [])
  assert.equal(reward(read(b, 'u')), 0)
  assert.equal(read(b, 'u').controlCents, undefined)
  assert.equal(s.model(b.id).n, 0)
  time(14)
  feedback(b, 'two', [payment('u', 'after', 1000, 9)])
  const d = read(b, 'u')
  assert.equal(reward(d), 0)
  assert.equal(d.controlCents?.email, 1000)
  assert.equal(d.rewards.length, 1)
  assert.equal(s.model(b.id).n, 1)
  const row = fitDecisions(p, [d])
  const scores = choose(p, example(p), { id: 'm', ...row }, 9).scores
  assert.equal(scores.find((x) => x.id === 'email')!.uplift!.controlNetCents, 1000)
  assert.equal(scores.find((x) => x.id === 'webhook')!.uplift!.controlNetCents, 0)
})

test('V2.6.2 snapshots past touches, credits a linked order once and excludes the assisted contact', (t) => {
  const { s, time, launch, decide, send, feedback, read } = setup(t)
  const p = config()
  const first = launch({ ...p, id: 'previous', property: 'previous_route' })
  const a = decide(first, 'u', 'email')
  time(1)
  send(first, 'u', 1)
  time(2)
  const second = launch(p)
  const b = decide(second, 'u', 'webhook')
  const frozen = read(second, 'u').eval
  assert.equal(frozen.touch?.last, 'email')
  assert.equal(frozen.touch?.channels.email.responses, 0)
  time(3)
  send(second, 'u', 3)
  time(16)
  feedback(second, 'linked', [payment('u', 'order', 2300, 4, a.id)])
  assert.equal(read(first, 'u').attribution?.method, 'direct')
  assert.equal(read(second, 'u').attribution?.method, 'assisted')
  assert.equal(s.model(second.id).n, 0)
  assert.equal(read(first, 'u').revenue?.amountCents, 2300)
  assert.equal(read(second, 'u').revenue?.amountCents, 0)
  assert.deepEqual(read(second, 'u').eval, frozen)
  assert.equal(b.route, p.run + '|webhook')
})

function responseRows(p: Policy) {
  const rows: Observation[] = []
  for (const seen of [false, true]) {
    const touch = summarizeTouches(
      start,
      168,
      seen ? [{ at: start - hour, channel: 'email', responded: false }] : [],
    )
    for (const action of ['webhook', 'email', 'in_app', 'no_action']) {
      const paid = action === 'email' ? (seen ? 10 : 80) : action === 'webhook' ? 40 : 5
      for (const value of [0, 0.5]) {
        rows.push({
          action,
          weight: value ? paid : 100 - paid,
          value,
          features: example(p),
          touch,
          fold: false,
          controls: { webhook: value, in_app: value },
          uplift: {
            action,
            probability: 0.25,
            actualExploreRate: 1,
            exploring: true,
            candidates: p.actions.map((a) => a.id),
          },
        })
      }
    }
  }
  return rows
}
test('V2.6.2 personalizes from randomized pre-touch cells, with a fallback for rare histories', () => {
  const p = config()
  p.revenue!.uplift!.exploreBps = 200
  p.revenue!.uplift!.minSamples = 50
  const rows = responseRows(p)
  const model = { id: 'm', ...fitModel(p, rows) }
  const predict = (touch: Observation['touch']) => choose(p, example(p), model, 9, undefined, touch)
  assert.equal(predict(rows[0].touch).uplift?.v250?.best, 'email')
  const repeated = predict(rows.at(-1)!.touch)
  assert.equal(repeated.uplift?.v250?.best, 'webhook')
  assert.ok(repeated.uplift?.v250?.touchMatched?.includes('email'))
  const unseen = summarizeTouches(start, 168, [{ at: start - hour, channel: 'other', responded: false }])
  assert.deepEqual(predict(unseen).uplift?.v250?.touchMatched, [])
})

test('V2.6.2 prices failed execution before optimization and preserves marginal propensities', () => {
  const p = config()
  p.revenue!.uplift!.exploreBps = 200
  const rows = responseRows(p)
  const score = () => {
    const model = {
      id: 'm',
      ...fitModel(p, rows),
      reliability: { email: 0.25 },
      sendRates: { email: 0.75 },
    }
    return choose(p, example(p), model, 9, undefined, rows[0].touch)
  }
  const e = score()
  assert.equal(e.uplift?.v250?.best, 'webhook')
  const email = e.scores.find((s) => s.id === 'email')!
  assert.equal(email.payRate, 0.2)
  assert.equal(email.expectedCents, 1000)
  assert.equal(email.netCents, 965)
  assert.equal(email.expectedCosts!.channelCents, 15)
  assert.equal(email.uplift!.effectCents, 715)
  assert.equal(email.uplift!.v250!.combinedCents, 715)
  const u = e.uplift!,
    rate = u.actualExploreRate!
  const regular = e.payPlan!.mix.find((x) => x.id === e.action)?.share ?? 0
  assert.ok(
    Math.abs(u.probability - rate * u.explorationShares![e.action] - (1 - rate) * regular) < 1e-10,
  )
  p.revenue!.uplift!.v250!.explain = false
  const quiet = score()
  assert.equal(quiet.action, e.action)
  assert.equal(quiet.uplift!.probability, u.probability)
})

test('V2.6.2 realigns control purchases exactly once across short and 90-day value', (t) => {
  const { s, time, launch, decide, send, feedback, read } = setup(t)
  const p = config()
  const b = launch(p)
  decide(b, 'arm', 'webhook')
  decide(b, 'base', 'no_action')
  time(1)
  send(b, 'arm', 1)
  time(14)
  feedback(b, 'complete', [
    payment('arm', 'earned', 1200, 3),
    payment('base', 'early', 200, 3),
    payment('base', 'later', 300, 9),
  ])
  time(90 * 24)
  const labels = ['arm', 'base'].map((id) => {
    const d = read(b, id)
    return {
      bindingId: b.id,
      decisionId: d.id,
      from: d.end,
      through: start + 90 * 24 * hour,
      futureNetCents: id === 'arm' ? 650 : 100,
    }
  })
  assert.equal(importFutureNets(s, labels).updated, 2)
  const scores = choose(p, example(p), s.model(b.id), 2).scores
  const v = scores.find((x) => x.id === 'webhook')!.uplift!.v250!
  assert.equal(v.shortCents, 1000)
  assert.equal(v.futureCents, 250)
  assert.equal(v.combinedCents, 1250)
})

test('V2.6.2 withholds extended organic controls when a second campaign intervenes', (t) => {
  const { s, time, launch, decide, send, feedback, read } = setup(t)
  const p = config()
  p.hours = 4
  const b = launch(p)
  decide(b, 'shared', 'no_action')
  time(5)
  feedback(b, 'initial', [])
  const other = launch({ ...p, id: 'followup', property: 'followup_route' })
  decide(other, 'shared', 'in_app')
  time(6)
  send(other, 'shared', 6, 'sent')
  time(15)
  feedback(b, 'intervening', [payment('shared', 'second', 500, 7)])
  const d = read(b, 'shared')
  assert.equal(reward(d), 0)
  assert.equal(d.controlCents?.email, undefined)
  assert.equal(read(other, 'shared').revenue?.amountCents, 500)
  const scores = choose(p, example(p), s.model(b.id), 3).scores
  assert.equal(scores.find((x) => x.id === 'email')?.uplift?.controlN, 0)
  assert.equal(scores.find((x) => x.id === 'webhook')?.uplift?.controlN, 1)
})
