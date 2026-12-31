import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { demoReplay1772, referenceReplay1772, replay1772, replayStart } from '../lib/coffeebar-replay'
import {
  coffeebarRelease,
  confirmationCoffeebarExperiment,
  isCoffeebarExperiment,
  learningCoffeebarExperiment,
} from '../lib/coffeebar-v310'
import { day } from '../lib/domain'

const end = replayStart + 3 * day
function local1772(t: TestContext) {
  const prev = process.env
  process.env = {
    ...prev,
    TA_CLUSTER_PROJECT_ID: '1772',
    TA_CLUSTER_ENABLED: 'yes',
    TA_CLUSTER_HOST: 'https://web-ta-demo.thinkingdata.cn',
    TA_CLUSTER_ACCOUNTS: Array.from({ length: 10 }, (_, i) => 'demo-' + i).join(','),
    TA_CLUSTER_ENTITY_ID: '1',
  }
  t.after(() => {
    process.env = prev
  })
  t.mock.method(Date, 'now', () => end + day)
}

function sqlRead(args: string[]) {
  assert.deepEqual(args.slice(0, 3), ['analysis', 'adhoc', 'run'])
  assert.equal(args[args.indexOf('--project-id') + 1], '1772')
  return JSON.parse(args[args.indexOf('--definition') + 1]).sql as string
}
const result = (rows: unknown[][]) => ({ has_more: false, returned_rows: rows.length, rows })

test('V3.6 selects a separate 1772 pilot and keeps missing costs unknown', () => {
  const common = { adaptive: true, verified: true, uplift: true, confirmation: true }
  const previous = coffeebarRelease(common)
  assert.equal(previous.version, 'V350')
  assert.deepEqual(previous.create(), confirmationCoffeebarExperiment())
  assert.equal(previous.create().experiment!.adaptiveLearning, undefined)
  const release = coffeebarRelease({ ...common, learning: true })
  assert.equal(release.version, 'V360')
  const policy = release.create()
  assert.deepEqual(policy, learningCoffeebarExperiment())
  assert(isCoffeebarExperiment(policy))
  assert.equal(policy.run, 'CB0682_V36_R01')
  assert.equal(policy.validHours, 28 * 24)
  assert.notEqual(policy.population, previous.create().population)
  assert.equal(policy.experiment!.confirmation!.mode, 'pilot')
  assert.equal(policy.experiment!.adaptiveLearning!.objective, 'incremental_net_value')
  assert.equal(policy.experiment!.economics, undefined)
  assert(isCoffeebarExperiment(learningCoffeebarExperiment('second')))
})

test('V3.6 replays do not learn from historical labels, infer free prices or vary plans based on outcomes', () => {
  const run = (hit: boolean) =>
    replay1772(
      Array.from({ length: 120 }, (_, i) => ({
        features: { login_count_30d: 1 + (i % 5), active_days_30d: 1, days_since_login: 11 },
        hit,
      })),
      false,
      undefined,
      false,
      false,
      false,
      true,
    )
  const all = run(true),
    none = run(false)
  assert.equal(all.hits, 120)
  assert.equal(none.hits, 0)
  assert.deepEqual(all.arms, none.arms)
  assert.deepEqual(all.learning, none.learning)
  const a = all.arms[0]
  assert(a.assigned > 0)
  assert.equal(a.actions.normal, a.assigned)
  assert.equal(all.uplift!.fallback, a.assigned)
  assert.equal(all.uplift!.probe, 0)
  assert.equal(all.learning!.training, 0)
  assert.equal(all.learning!.shadow, 0)
  assert.equal(all.learning!.stages.protected, a.assigned)
  assert.equal(all.learning!.protection.no_price, a.assigned)
  assert.equal(all.learning!.estimatedNetCents, null)
  assert.equal(all.validation!.status, 'blocked')
  assert.equal(all.impact!.roi, null)
  assert.equal(all.impact!.conversions, null)
  assert.equal(all.arms[2].actions.no_action, all.arms[2].assigned)
  assert(all.arms.every((arm) => !('converted' in arm)))
  assert.equal(all.learning!.plan!.metric, 'conversion')
  assert.deepEqual(all.learning!.plan!.split, { ai: 40, manual: 30, holdout: 30 })
  assert.equal(all.learning!.plan!.total, 336094)
  assert.equal(all.learning!.plan!.currentTotal, 718750)
})

test('V3.6 anonymous replay only returns matched aggregate payments, even with a requested follow-up', async (t) => {
  local1772(t)
  const read = (count: number) =>
    referenceReplay1772(
      async (args) => {
        const sql = sqlRead(args)
        if (sql.includes('pay_amount')) return result([[count, 3, 4, 3000, 0, end]])
        assert.match(sql, /cohort_total/)
        return result([
          [2, 1, 11, 0, 78, 80, end],
          [2, 1, 11, 1, 2, 80, end],
        ])
      },
      false,
      true,
      false,
      false,
      false,
      true,
    )
  const replay = await read(80)
  assert.equal(replay.hits, 2)
  assert.deepEqual(replay.payment, { payers: 3, orders: 4, revenueCents: 3000 })
  assert.equal(replay.followup, undefined)
  assert.equal(replay.impact!.revenueCents, null)
  assert.equal(replay.impact!.netCents, null)
  assert.equal(replay.learning!.training, 0)
  assert(replay.arms.every((arm) => !('converted' in arm) && !('revenueCents' in arm)))
  await assert.rejects(read(79), /PAYMENT_COHORT_MISMATCH/)
})

test('V3.6 demo checks all ten historical accounts without revealing identities or assigning payment to arms', async (t) => {
  local1772(t)
  const replay = await demoReplay1772(
    async (args) => {
      const sql = sqlRead(args)
      return result(
        Array.from({ length: 10 }, (_, i) => {
          if (sql.includes('pay_amount')) return ['D' + i, 1, i === 0 ? 1 : 0, i === 0 ? 920 : 0, 0, end]
          if (sql.includes('account_key, lo, hi')) return ['D' + i, 1, 0, null, end]
          assert.match(sql, /CAST\(NULL AS DOUBLE\)/)
          return [i, 1, null, null, null, 0, 0, null]
        }),
      )
    },
    false,
    false,
    false,
    false,
    true,
  )
  assert.equal(replay.assigned, 10)
  assert.equal(replay.hits, 0)
  assert('payment' in replay)
  assert.deepEqual(replay.payment, { payers: 1, orders: 1, revenueCents: 920 })
  assert.equal(replay.learning!.training, 0)
  assert.equal(replay.learning!.shadow, 0)
  assert.equal(replay.impact!.netCents, null)
  assert.doesNotMatch(JSON.stringify(replay), /demo-\d|player_key|account_key/)
})
