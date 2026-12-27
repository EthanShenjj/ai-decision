import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomGroups } from '../lib/evaluation'
import {
  study,
  profile,
  begin,
  weeklyInput,
  weeklyModels,
  simulateWeek,
  ai,
  baseline,
  freshPeriods,
  value,
  type Snapshot,
} from '../lib/coffee-lifetime'
import { retentionPolicy } from '../lib/coffee-objective'
import {
  retentionDefaults,
  type RetentionHead,
  type Weights,
} from '../lib/retention-objective'
import { channels } from '../lib/member-contract'
const protect = process.argv.includes('--protect')
const name = protect ? 'objective-protected' : 'objective'
const dir = '.data/coffeebar/' + name + '/'
const fit = JSON.parse(readFileSync(dir + 'snapshots.json', 'utf8')) as {
  head: RetentionHead
  current: { models: Snapshot[] }
  old: { models: Snapshot[] }
  weights: Weights
}
const weights = fit.weights
const { repeatCents, ...defaults } = weights
assert.deepEqual(defaults, retentionDefaults)
assert.equal(repeatCents !== undefined, protect)
const split = randomGroups(study.n, 3, study.split)
const ids = split.flatMap((k, i) => (k === 0 ? [i] : []))
const cases: [string, Partial<Weights>][] = [
  ['短期校准', { futureWeight: 0, exitCents: 0, fatigueCents: 0, ...(protect && { repeatCents: 0 }) }],
  [protect ? '去掉后续实收' : '去掉复购项', { futureWeight: 0 }],
  ['去掉疲劳项', { fatigueCents: 0 }],
  ['去掉退订项', { exitCents: 0 }],
  ['两项成本减半', { exitCents: weights.exitCents / 2, fatigueCents: weights.fatigueCents / 2 }],
  ['两项成本加倍', { exitCents: weights.exitCents * 2, fatigueCents: weights.fatigueCents * 2 }],
]
// A zero bonus keeps the same eligibility gate for milestone messages.
if (protect) cases.splice(2, 0, ['去掉复购奖励', { repeatCents: 0 }])
const sum = () => ({
  net: 0,
  orders: 0,
  late: 0,
  organic: 0,
  subsidy: 0,
  channel: 0,
  sent: 0,
  push: 0,
  email: 0,
  sms: 0,
})
// Only the pretraining table is shared. Refit rolling models on each policy's own A feedback.
function trial(label: string, overrides: Partial<Weights>) {
  const w = { ...weights, ...overrides },
    policy = retentionPolicy(fit.head, w)
  const { models, audit } = weeklyModels(study.seed, study.warm, ids, policy)
  const check = models.map(() => 0)
  const totals = sum()
  for (let i = 0; i < study.n; i++) {
    const p = profile(i),
      state = begin(p),
      periods = freshPeriods()
    for (let k = 0; k < study.weeks; k++) {
      const input = weeklyInput(p, state, k)
      const decision = ai(p, input, models[k], k)
      const action = policy(decision, {
        entry: p.group.name,
        stage: input.s.name,
        burden: state.fatigue,
      })
      const x = simulateWeek(p, state, k, input, action, baseline, periods)
      if (split[i] === 0) check[k] += x.gross - x.refund - x.bill - x.gift
      totals.sent += +x.sent
    }
    for (const t of periods) {
      totals.net += value(t)
      totals.subsidy += t.subsidy
      totals.channel += t.channel
      totals.orders += t.orders
      totals.organic += t.organic
      for (const c of channels) totals[c] += +!!t.out[c]
    }
    totals.late += +(periods[4].orders > 0)
  }
  assert.deepEqual(check, audit)
  console.log(label, totals.net / study.n / 100, totals.sent, totals.email, totals.sms)
  return { label, weights: w, totals }
}
const variants = cases.map(([label, w]) => trial(label, w))
writeFileSync(
  'docs/coffeebar-' + name + '-sensitivity.json',
  JSON.stringify({ study, variants }, null, 2) + '\n',
)
