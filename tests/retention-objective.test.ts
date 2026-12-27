import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keys, rankRetention, retentionDefaults, type RetentionHead } from '../lib/retention-objective'
import { fitRetention, retentionPolicy } from '../lib/coffee-objective'
import {
  weeklyModels,
  profile,
  begin,
  ai,
  weeklyInput,
  simulateWeek,
  study,
} from '../lib/coffee-lifetime'
import report from '../docs/coffeebar-objective-protected.json'
import initial from '../docs/coffeebar-objective.json'
import validation from '../docs/coffeebar-objective-validation.json'
import old from '../docs/coffeebar-lifetime-audit.json'

const ctx = { entry: '加购未付', stage: '加购未付', burden: 0 }
const suggestion = (id: string = 'gift') => ({
  scores: [
    { id, mean: 0.03, draw: 0.03 },
    { id: 'no_action', mean: 0.02, draw: 0.02 },
  ],
})
function head(future = 0, out = 0, repeat = 0, action = 'gift') {
  const h: RetentionHead = { effects: {}, risk: {}, cap: 10000 }
  const key = keys(ctx, action)
  h.effects[key.path] = { n: 100, short: 10000, future: 100 * future, repeat }
  for (const burden of [0, 1, 2]) h.risk[keys({ ...ctx, burden }, action).risk] = { sent: 100, out }
  return h
}
test('future order displacement, accumulated delivery pressure and withdrawal cost individually flip a choice', () => {
  const best = (future: number, out: number, burden: number) =>
    rankRetention(head(future, out), suggestion(), { ...ctx, burden })[0]
  assert.equal(best(0, 0, 0).action, 'gift')
  assert.equal(best(-110, 0, 0).action, 'no_action')
  assert.equal(best(-60, 0, 2).action, 'no_action')
  assert.equal(best(0, 2, 0).action, 'no_action')
  assert.ok(Math.abs(best(0, 1, 0).total - 20) < 1e-8)
  const controls = rankRetention(head(), { scores: suggestion().scores.slice(1) }, ctx)
  assert.equal(controls.length, 1)
  assert.equal(controls[0].total, 0)
  assert.throws(() => rankRetention(head(), { scores: [] }, ctx))
})
test('the protected version credits probability lift, constrains email and never adds unqualified options', () => {
  const weights = { ...retentionDefaults, repeatCents: 5000 }
  const [gift] = rankRetention(head(-130, 0, 2), suggestion(), ctx, weights)
  assert.equal(gift.action, 'gift')
  assert.equal(gift.bonus, 100)
  assert.ok(Math.abs(gift.total - 70) < 1e-8)
  const email = head(0, 0, 0, 'member')
  assert.equal(rankRetention(email, suggestion('member'), ctx)[0].action, 'member')
  assert.equal(rankRetention(email, suggestion('member'), ctx, weights)[0].action, 'no_action')
  const milestone = { ...ctx, stage: '临近升级' }
  email.effects[keys(milestone, 'member').path] = email.effects[keys(ctx, 'member').path]
  assert.equal(rankRetention(email, suggestion('member'), milestone, weights)[0].action, 'member')
})
test('feedback is for the re-ranked action and is never replaced by the shadow valuation', () => {
  const members = Array.from({ length: 160 }, (_, i) => i)
  const h = fitRetention(study.seed, 400)
  const select = retentionPolicy(h, { ...retentionDefaults, repeatCents: 5000 })
  const { models, audit } = weeklyModels(study.seed, 400, members, select)
  const bank = members.map((i) => {
    const p = profile(i)
    return { p, j: begin(p) }
  })
  let switched = 0
  for (const [k, m] of models.entries()) {
    let net = 0,
      usable = 0
    for (const { p, j } of bank) {
      const input = weeklyInput(p, j, k)
      const previous = ai(p, input, m, k)
      const choice = select(previous, { entry: p.group.name, stage: input.s.name, burden: j.fatigue })
      switched += +(choice !== previous.action)
      const x = simulateWeek(p, j, k, input, choice)
      net += x.gross - x.refund - x.gift - x.bill
      if (!previous.blocked && (!x.sent || x.arrived)) usable++
    }
    assert.equal(net, audit[k])
    if (models[k + 1]) assert.equal(m.trained + usable, models[k + 1].trained)
  }
  assert.ok(switched > 0)
  assert.throws(() => weeklyModels(study.seed, 400, members, () => 'unknown'))
})
test('exact original paired baseline and training split survive both objectives', () => {
  for (const r of [report, initial]) {
    const { long, ai, rules, none } = r.overall.points.at(-1)!.groups
    assert.deepEqual([ai.net, rules.net, none.net], old.replay.全部会员.net)
    assert.equal(long.net, long.gross - long.refund - long.channel - long.subsidy)
    assert.equal(r.validation.n, 66666)
    assert.equal(r.assigned.nA, 33334)
    assert.equal(
      r.migration.reduce((n, g) => n + g.n, 0),
      1300000,
    )
    for (const e of r.examples) {
      assert.equal(e.scores[0].action, e.chosen)
      for (const s of e.scores) assert.equal(s.total, s.short + s.future - s.fatigue - s.optout)
    }
  }
  assert.deepEqual(validation.original.full.end.groups, report.overall.points.at(-1)!.groups)
  assert.notEqual(validation.original.seed, validation.independent.seed)
  assert.equal(validation.independent.full.end.groups.long.n, study.n)
})
