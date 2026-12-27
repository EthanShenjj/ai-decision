import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  day,
  example,
  hour,
  v265Defaults,
  v270Defaults,
  v280Defaults,
  type Decision,
} from '../lib/domain'
import { choose } from '../lib/engine'
import { importExecutions } from '../lib/execution'
import { hourlyProtection } from '../lib/hourly-signal-v270'
import { payment, policy, setup, start } from './payment-fixture'

function responsive() {
  const p = policy('contextual')
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 5 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: v270Defaults },
  }
  return p
}

test('V2.7 execution stop uses confirmed failures over all assignments, expires and clears on recovery', (t) => {
  const { s, launch, decide, read, time } = setup(t)
  const b = launch(responsive())
  decide(b, 'original')
  const row = read(b, 'original')
  const copy = (id: string, at: number) => {
    s.put(
      'decision',
      id,
      { ...row, id, player: id, at, end: at + 6 * hour, gaps: [[at, at + 6 * hour]] },
      b.id,
    )
    return id
  }
  const send = (players: string[], delivery: string) =>
    s.tx(() =>
      importExecutions(
        s,
        b,
        players.map((player_key) => ({
          player_key,
          receipt_id: player_key,
          delivery,
          occurred_at: new Date(s.now()).toISOString(),
        })),
      ),
    )
  const players = Array.from({ length: 99 }, (_, i) => copy('p' + i, start))
  time(1)
  send(players.slice(0, 64), 'failed')
  assert.equal(s.model(b.id).hourly, undefined)
  send(players.slice(64, 65), 'failed')
  const model = s.model(b.id)
  const alert = model.hourly!.email
  assert.equal(alert.n, 100)
  assert.equal(alert.rate, 0.65)
  assert.equal(alert.reason, 'execution')
  assert.equal(model.n, 0)
  assert.deepEqual(read(b, players[0]).rewards, [])
  const blocked = (at: number) =>
    choose(b.config, example(b.config), model, 4, undefined, undefined, at).uplift!.v250!.hourly
  assert.deepEqual(blocked(s.now()), ['email'])
  assert.equal(blocked(s.now() - 1), undefined)
  assert.equal(blocked(s.now() + day), undefined)
  const probes = Array.from({ length: 16 }, (_, i) => copy('probe' + i, s.now()))
  time(2)
  send(probes, 'delivered')
  assert.equal(s.model(b.id).hourly, undefined)
  assert.deepEqual(s.model(b.id).manifest, model.manifest)
})

test('V2.8 checks equal-age paid outcomes, gaps, late coverage and reversals without relabelling', (t) => {
  const { launch, decide, read } = setup(t)
  const p = responsive()
  p.revenue!.uplift!.v250 = v280Defaults
  const b = launch(p)
  decide(b, 'source')
  const row = read(b, 'source')
  function batch(at: number, n: number, early: number, late = 0): Decision[] {
    return Array.from({ length: n }, (_, i) => {
      const id = at + '-' + i
      const paid = i < early + late
      return {
        ...row,
        id,
        player: id,
        at,
        end: at + 6 * hour,
        gaps: [],
        revenue: { amountCents: paid ? 500 : 0, eventIds: paid ? [id] : [] },
        ...(paid && {
          eventAt: at + (i < early ? 0.5 : 3) * hour,
          eventReceived: at + (i < early ? 1 : 4) * hour,
        }),
      }
    })
  }
  const now = start + hour
  const base = batch(start - 3 * day, 300, 90, 150)
  const recent = batch(start, 100, 1)
  const evaluate = (history = base, current = recent, at = now) =>
    hourlyProtection(p, [{ rows: history }, { rows: current }], at)
  assert.equal(evaluate()?.email.reason, 'payment')
  assert.equal(evaluate()?.email.baseline, 0.3)
  assert.equal(evaluate(undefined, undefined, now - 1), undefined)
  assert.equal(evaluate([], recent), undefined)
  assert.equal(evaluate(batch(start - 3 * day, 300, 0, 240)), undefined)
  assert.equal(evaluate(base, batch(start, 100, 23)), undefined)
  assert.equal(evaluate(base, [...recent, ...batch(now, 24, 7)], now + hour), undefined)
  recent[1].gaps = [[start, now]]
  assert.equal(evaluate(), undefined)
  recent[1].gaps = [[now, start + 6 * hour]]
  assert.equal(evaluate()?.email.rate, 0.01)
  recent[1].ambiguous = true
  assert.equal(evaluate(), undefined)
  recent[1].ambiguous = false
  p.revenue!.uplift!.v250 = v265Defaults
  assert.equal(evaluate(), undefined)
  assert.ok(recent.every((d) => d.rewards.length === 0))
})

test('Hermes hourly coverage changes the guard without settling partial short-window rewards', (t) => {
  const { s, launch, time, feedback, decide, read } = setup(t)
  const p = responsive()
  p.revenue!.uplift!.v250 = v280Defaults
  const b = launch(p)
  decide(b, 'baseline')
  const sample = read(b, 'baseline')
  function enroll(key: string, count: number) {
    for (let i = 0; i < count; i++) {
      const player = key + i
      const at = s.now()
      const end = at + 6 * hour
      s.put(
        'decision',
        player,
        {
          ...sample,
          id: player,
          player,
          at,
          end,
          accepted: at,
          gaps: [[at, end]],
        },
        b.id,
      )
    }
  }
  enroll('warm', 299)
  time(7)
  const events = Array.from({ length: 90 }, (_, i) => payment('warm' + i, 'paid' + i, 600, 0.5))
  assert.equal(feedback(b, 'first', events).accepted, 90)
  const initial = s.model(b.id)
  assert.equal(initial.n, 300)
  time(48)
  enroll('fresh', 100)
  time(49)
  feedback(b, 'partial', [], false)
  assert.equal(s.model(b.id).hourly, undefined)
  feedback(b, 'hour', [])
  const held = s.model(b.id)
  assert.equal(held.hourly?.email.reason, 'payment')
  assert.equal(held.hourly?.email.baseline, 0.3)
  assert.deepEqual(held.manifest, initial.manifest)
  assert.deepEqual(read(b, 'fresh0').rewards, [])
  // A late but valid first-hour batch must remove the provisional stop.
  const late = Array.from({ length: 30 }, (_, i) => payment('fresh' + i, 'new' + i, 600, 48.5))
  assert.equal(feedback(b, 'late', late).accepted, 30)
  assert.equal(s.model(b.id).hourly, undefined)
  assert.deepEqual(read(b, 'fresh0').rewards, [])
})
