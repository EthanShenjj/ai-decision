import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, example, hour, schema, v280Defaults, v295Defaults, type Score } from '../lib/domain'
import { emptyRules, emptyUsage, paceSharedBudget, sharedUnit } from '../lib/constraints'
import { candidates, choose } from '../lib/engine'
import { usageReader, refreshEligibility } from '../lib/quota'
import { bindBatch, finish, precompute, prepare } from '../lib/service'
import { policies, start } from '../scripts/value-trial'
import { setup } from './payment-fixture'

function policy(limit = 25) {
  const p = policies('stable').v250
  p.revenue!.uplift!.v250 = { ...v295Defaults, sharedDailyCents: limit }
  p.revenue!.uplift!.exploreBps = 10000
  return p
}

test('shared daily cents are optional, versioned, nonnegative and integral', () => {
  for (const n of [-1, 0.1, Infinity, 1_000_000_001]) assert.throws(() => schema.parse(policy(n)))
  const p = policy(0)
  assert.doesNotThrow(() => schema.parse(p))
  p.revenue!.uplift!.v250 = { ...v280Defaults, sharedDailyCents: 100 }
  assert.throws(() => schema.parse(p))
})

test('daily pool coexists with route ceilings and only reserves known fixed charges', () => {
  const p = policy(12)
  p.rules = { ...emptyRules(), budgets: [{ action: 'sms', unitCents: 3, dailyCents: 3 }] }
  p.revenue!.costs = [
    { action: 'sms', smsCents: 8, channelCents: 1, giftOn: 'contact', giftCents: 2, couponCents: 100 },
    { action: 'email', channelCents: 0, giftCents: 50, giftOn: 'payment' },
  ]
  assert.equal(sharedUnit(p, 'sms'), 11)
  assert.equal(sharedUnit(p, 'email'), 0)
  assert.equal(sharedUnit(p, 'no_action'), 0)
  const input = example(p)
  const tooLittle = candidates(p, input, { contacts: 0, spent: { other: 12 } })
  assert.match(tooLittle.excluded.sms, /共享预算/)
  assert.deepEqual(
    tooLittle.actions.map((a) => a.id),
    ['email', 'no_action'],
  )
  const pathOnly = candidates(p, input, {
    contacts: 0,
    spent: { sms: 3 },
    shared: { dailyCents: 12, spentCents: 0 },
  })
  assert.match(pathOnly.excluded.sms, /预算/)
  assert.doesNotMatch(pathOnly.excluded.sms, /共享/)
})

test('shared pool gives priority to lift per cent only when ahead of time or CSV progress', () => {
  const p = policy(100)
  const scores = (): Score[] => [
    { id: 'sms', draw: 0.22, mean: 0.22, netCents: 1100 },
    { id: 'email', draw: 0.16, mean: 0.16, netCents: 800 },
    { id: 'no_action', draw: 0, mean: 0 },
  ]
  const usage = { ...emptyUsage(), shared: { dailyCents: 100, spentCents: 60 } }
  const early = scores()
  paceSharedBudget(p, early, usage, start)
  assert.ok(early[0].draw < early[1].draw)
  assert.equal(early[0].netCents, 1100)
  const late = scores()
  paceSharedBudget(p, late, usage, start + 18 * hour)
  assert.deepEqual(late, scores())
  const batch = scores()
  paceSharedBudget(p, batch, { ...usage, shared: { ...usage.shared, batchProgress: 0.7 } }, start)
  assert.deepEqual(batch, scores())
  p.revenue!.uplift!.v250 = v280Defaults
  const prior = scores()
  paceSharedBudget(p, prior, usage, start)
  assert.deepEqual(prior, scores())
})

test('webhook reservations, definite failures, ambiguous retries and day rollover share one quota', (t) => {
  const { s, launch, time } = setup(t)
  const p = policy(20)
  const b = launch(p)
  const row = example(p)
  let seed = 0
  while (seed < 1000 && choose(p, row, s.model(b.id), seed).action !== 'sms') seed++
  assert.ok(seed < 1000)
  const take = (player_key: string, preview = false) =>
    s.tx(() =>
      prepare(
        s,
        b.id,
        { params: { run_id: p.run }, custom_params: { ...row, player_key } },
        1,
        'req',
        preview,
        { simulationSeed: seed },
      ),
    )
  const spent = () => usageReader(s, p).read('any').shared!.spentCents
  // Service previews use a fixed seed, while the actual request is seeded above.
  assert.equal(take('preview', true).d!.eval.action, choose(p, row, s.model(b.id), 42).action)
  assert.equal(spent(), 0)
  const first = take('a')
  assert.equal(first.d!.eval.action, 'sms')
  assert.equal(spent(), 20)
  const blocked = take('b')
  assert.equal(blocked.d!.eval.action, 'no_action')
  assert.ok(blocked.d!.eval.blocked)
  assert.equal(blocked.d!.eval.usage?.shared?.spentCents, 20)
  assert.equal(blocked.d!.route, p.run + '|no_action')
  finish(s, first, 'rejected')
  assert.equal(spent(), 0)
  const retry = take('a')
  finish(s, retry, 'unknown')
  assert.equal(spent(), 20)
  const same = take('a')
  assert.equal(same.d!.id, first.d!.id)
  finish(s, same, 'accepted')
  assert.equal(spent(), 20)
  assert.equal(take('a').d!.eval.action, 'sms')
  time(16)
  assert.equal(spent(), 0)
  assert.equal(take('c').d!.eval.action, 'sms')
})

test('same-day upgrades price old contacts at the historical cost, never at the new tariff', (t) => {
  const { s, launch, decide } = setup(t)
  const p = policy()
  p.revenue!.uplift!.v250 = v280Defaults
  const earlier = launch(p)
  decide(earlier, 'one', 'sms')
  const next = policy()
  next.run = 'R02'
  next.revenue!.costs![0].smsCents = 75
  launch(next)
  assert.equal(usageReader(s, next).read('two').shared?.spentCents, 20)
  assert.equal(usageReader(s, next, s.now() + day).read('two').shared?.spentCents, 0)
})

test('batch snapshots spend in order without reserving twice and recheck on activation', (t) => {
  const { s, launch } = setup(t)
  const p = policy(10)
  p.mode = 'batch'
  const b = launch(p)
  const rows = Array.from({ length: 32 }, (_, i) => ({ ...example(p), player_key: 'p' + i }))
  const preview = precompute(s, b, rows, 'preview', true)
  assert.equal(preview.rows.filter((r) => r.eval?.action === 'email').length, 2)
  assert.equal(preview.rows.at(-1)?.eval?.blocked, true)
  const file = precompute(s, b, rows, 'file')
  const reserved = file.rows.find((r) => r.eval?.action === 'email')!
  assert.ok(reserved?.eval)
  assert.equal(usageReader(s, p).read('x').shared!.spentCents, 0)
  const late = refreshEligibility(p, reserved.eval, {}, { contacts: 0, spent: { email: 10 } })
  assert.equal(late.action, 'no_action')
  assert.equal(late.blocked, true)
  bindBatch(s, b, file.id, b.version)
  const input = {
    params: { run_id: p.run },
    custom_params: { ...example(p), player_key: reserved.player },
  }
  const job = s.tx(() => prepare(s, b.id, input, 1, 'activate'))
  assert.equal(job.d?.route, p.run + '|email')
  finish(s, job, 'accepted')
  s.tx(() => prepare(s, b.id, input, 1, 'again'))
  assert.equal(usageReader(s, p).read('x').shared!.spentCents, 5)
})
