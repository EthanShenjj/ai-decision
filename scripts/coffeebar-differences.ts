// Regenerate from the closed CoffeeBar fixture with:
// node scripts/run.mjs tsx scripts/coffeebar.ts
// node scripts/run.mjs tsx scripts/coffeebar-differences.ts
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { personal } from '../lib/coffeebar-simulation'
import { choose } from '../lib/engine'
import { createDifferences, movements, summarize } from '../lib/decision-differences'

const root = '.data/coffeebar/synthetic/'
const model = JSON.parse(readFileSync(root + 'model.json', 'utf8'))
assert.equal(model.id, 'M001')
// The deterministic synthetic fixture contains only plain unquoted fields.
function* rows(name: string) {
  const [header, ...lines] = readFileSync(root + name + '.csv', 'utf8')
    .trimEnd()
    .split(/\r?\n/)
  const keys = header.split(',')
  for (const line of lines) {
    const values = line.split(',')
    assert.equal(values.length, keys.length)
    yield Object.fromEntries(keys.map((key, i) => [key, values[i]]))
  }
}
const profiles = new Map<string, Record<string, string>>()
for (const p of rows('profiles')) if (p.split === 'test') profiles.set(p.player_key, p)
assert.equal(profiles.size, 20000)
const arms = [
  { id: 'personal', name: '个性化净收益' },
  { id: 'rules', name: '运营规则' },
  { id: 'none', name: '全部不触达' },
  { id: 'conversion', name: '个性化转化率' },
  { id: 'global', name: '全局净收益' },
  { id: 'random', name: '均匀随机' },
]
const archive = createDifferences(arms, 20261226)
let previous = ''
for (const row of rows('evaluation')) {
  assert.ok(row.player_key > previous)
  previous = row.player_key
  const p = profiles.get(previous)!
  const features = {
    customer_stage: p.customer_stage,
    push_allowed: p.push_allowed === '1',
    email_allowed: p.email_allowed === '1',
    sms_allowed: p.sms_allowed === '1',
    cart_allowed: p.cart_allowed === '1',
  }
  const decision = choose(personal, features, model, +row.seed)
  assert.equal(decision.action, row.personal_action)
  archive.visit({
    segment: p.customer_stage,
    candidates: personal.actions.filter((a) => !decision.excluded[a.id]).map((a) => a.id),
    outcomes: arms.map(({ id }) => {
      const action = row[id + '_action'],
        grossCents = +row[id + '_amount_cents'],
        costCents = +row[id + '_cost_cents']
      assert.equal(grossCents - costCents, +row[id + '_net_cents'])
      const giftCents = action === 'gift' ? costCents - 6 : 0
      assert.ok(giftCents === 0 || giftCents === 900)
      return { action, grossCents, costCents, giftCents }
    }),
    sample: () => ({
      id: row.player_key,
      seed: +row.seed,
      profile: {
        orders: +p.order_count,
        days: +p.inactive_days,
        progress: +p.member_progress,
        cart: +p.cart_abandoned,
        push: +p.push_allowed,
        email: +p.email_allowed,
        sms: +p.sms_allowed,
      },
      scores: {
        personal: decision.scores.map((s) => ({
          id: s.id,
          gross: s.expectedCents!,
          cost: s.expectedCosts!.totalCents,
          net: s.netCents!,
          draw: s.draw * personal.revenue!.capCents,
        })),
      },
    }),
  })
}
const report = summarize(movements(archive.result, 0, 1))
assert.deepEqual([report.n, report.changed, report.net, report.forced], [20000, 5888, 585775, 1110])
writeFileSync('docs/coffeebar-differences.json', JSON.stringify(archive.result) + '\n')
console.log(report)
