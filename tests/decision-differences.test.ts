import assert from 'node:assert/strict'
import { test } from 'node:test'
import original from '../docs/coffeebar-differences.json'
import lifetime from '../docs/coffeebar-lifetime-actions.json'
import audit from '../docs/coffeebar-lifetime-audit.json'
import {
  categories,
  category,
  createDifferences,
  differenceRows,
  eligiblePool,
  movements,
  summarize,
  type DifferenceArchive,
} from '../lib/decision-differences'
import { runCoffee } from '../lib/evaluation-run'

const archive: DifferenceArchive = original
const rows = movements(archive, 0, 1)
test('the 100k first-decision matrix reconciles to the weekly model and the independent lifetime ledger', () => {
  const w = audit.weeks[0]
  const s = summarize(movements(lifetime, 0, 1))
  assert.deepEqual(
    [s.n, s.changed, s.forced, s.skip],
    [100000, w.changed, w.forced, w.choices[0].no_action - w.forced],
  )
  assert.ok(s.a.refund > 0 && s.b.refund > 0)
  for (let i = 0; i < 3; i++) {
    const { a } = summarize(movements(lifetime, i, (i + 1) % 3))
    assert.equal(a.gross - a.cost, audit.replay.全部会员.early[i])
  }
})
test('M001 reproduces the paired cash ledger, including every unchanged and forced decision', () => {
  const s = summarize(rows)
  assert.deepEqual([s.n, s.changed, s.n - s.changed, s.forced, s.skip], [20000, 5888, 14112, 1110, 3196])
  assert.deepEqual(
    [s.paid, s.gross, s.cost, s.net, s.channel, s.gift, s.coupon],
    [287, 961300, 375525, 585775, 10125, 365400, 0],
  )
  assert.equal(rows.filter((r) => r.from !== r.to).length, 13)
  assert.deepEqual(
    categories.map((c) => {
      const sub = summarize(rows.filter((r) => category(r) === c))
      return [sub.n, sub.net]
    }),
    [
      [2475, 380138],
      [2521, 164721],
      [892, 40916],
      [14112, 0],
    ],
  )
  const changed = differenceRows(
    archive,
    0,
    1,
    rows.filter((r) => r.from !== r.to),
    'M001',
  ).slice(1)
  assert.equal(changed.length, 13)
  assert.equal(
    changed.reduce((n, row) => n + Number(row[17]), 0),
    s.net,
  )
  assert.doesNotMatch(JSON.stringify(changed), /SIMCB/)
})

test('all strategy pairs reverse exactly, sharing cash on the diagonal and member counts in both directions', () => {
  for (let i = 0; i < archive.arms.length; i++)
    for (let j = i + 1; j < archive.arms.length; j++) {
      const forward = movements(archive, i, j),
        back = movements(archive, j, i)
      const a = summarize(forward),
        b = summarize(back)
      assert.equal(a.n, 20000)
      assert.deepEqual([a.a, a.b, a.changed, a.net], [b.b, b.a, b.changed, -b.net])
      for (const cell of forward) {
        assert.equal(cell.example.outcomes[i].action, cell.to)
        assert.equal(cell.example.outcomes[j].action, cell.from)
        assert.ok(
          cell.example.candidates.includes(cell.from) && cell.example.candidates.includes(cell.to),
        )
        if (cell.from === cell.to) assert.deepEqual(cell.a, cell.b)
      }
    }
  assert.throws(() => movements(archive, 1, 1))
})

test('the first loss example is selected by input order and keeps the frozen estimate and draw distinct', () => {
  const changes = rows
    .filter((r) => r.from !== r.to)
    .sort((x, y) => summarize([x]).net - summarize([y]).net)
  const loss = changes[0],
    best = changes.at(-1)!
  assert.deepEqual(
    [loss.stage, loss.from, loss.to, loss.n, loss.a.paid, loss.b.paid, summarize([loss]).net],
    ['加购未付', 'cart', 'gift', 30, 10, 10, -7350],
  )
  assert.equal(loss.example.id, 'SIMCB081077')
  const scores = loss.example.scores!.personal
  assert.deepEqual(
    scores.slice(0, 2).map((s) => [s.id, Math.round(s.net), Math.round(s.draw)]),
    [
      ['gift', 1000, 1043],
      ['cart', 1112, 1031],
    ],
  )
  assert.deepEqual(
    [best.stage, best.from, best.to, best.n, summarize([best]).paid, summarize([best]).net],
    ['加购未付', 'no_action', 'gift', 425, 82, 193550],
  )
  assert.equal(eligiblePool(archive, best.stage, best.from, best.to), 1579)
  assert.equal(eligiblePool(archive, best.stage, best.from, best.to, true), 425)
  assert.equal(eligiblePool(archive, loss.stage, loss.from, loss.to), 1154)
  const regular = rows.find((r) => r.stage === '高频熟客' && r.from === 'menu' && r.to === 'no_action')!
  assert.deepEqual(
    [regular.n, summarize([regular]).net, summarize([regular]).channel],
    [2331, 168731, -2331],
  )
  assert.equal(eligiblePool(archive, regular.stage, regular.from, regular.to), 2616)
})

test('inconsistent paired rows are rejected and failed, billed delivery stays in the denominator', () => {
  const create = () => createDifferences(archive.arms.slice(0, 2), 0)
  const first = { action: 'gift', grossCents: 0, costCents: 6, refundCents: 2500, delivery: '发送失败' }
  const input = {
    segment: '',
    candidates: ['gift', 'no_action'],
    outcomes: [first, { action: 'no_action', grossCents: 0, costCents: 0 }],
    sample: () => ({ id: 'S1' }),
  }
  assert.throws(() => create().visit({ ...input, candidates: ['no_action'] }), /无资格/)
  assert.throws(
    () => create().visit({ ...input, outcomes: [first, { ...first, costCents: 0 }] }),
    /不一致/,
  )
  assert.throws(
    () => create().visit({ ...input, outcomes: [first, { ...first, couponCents: 7 }] }),
    /金额/,
  )
  const archive2 = create()
  archive2.visit(input)
  const pair = movements(archive2.result, 0, 1)
  assert.equal(pair[0].stage, '未提供')
  assert.deepEqual(
    [summarize(pair).n, summarize(pair).net, summarize(pair).refund, summarize(pair).paid],
    [1, -6, 2500, 0],
  )
})

test('a new run preserves the independently randomized denominator and reconciles every pair to its own replay', () => {
  const run = runCoffee({
    seed: 20261226,
    scenario: 'base',
    rounds: 1,
    ids: ['personal', 'rules', 'none', 'explore10', 'uplift'],
  })
  assert.equal(run.kind, 'coffee')
  const { replay, differences, sameAction } = run.simulation
  assert.ok(differences)
  assert.ok(differences.samples.some((s) => s.uplift?.some((v) => v.effectCents != null)))
  assert.equal(
    run.arms.reduce((acc, a) => acc + a.n, 0),
    20000,
  )
  for (let i = 0; i < replay.length; i++)
    for (let j = i + 1; j < replay.length; j++) {
      const s = summarize(movements(differences, i, j))
      assert.deepEqual(
        [s.n, s.n - s.changed, s.a.gross, s.b.cost, s.net],
        [20000, sameAction[i][j], replay[i].gross, replay[j].cost, replay[i].sum - replay[j].sum],
      )
    }
  assert.ok(!JSON.stringify(differences).includes('expectedCents'))
})
