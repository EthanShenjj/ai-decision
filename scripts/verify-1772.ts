import assert from 'node:assert/strict'
import examplePolicy from '../examples/coffeebar-0682.json'
import { example, hour, reward, schema } from '../lib/domain'
import { choose, random, train } from '../lib/engine'
import { syncLogins } from '../lib/login-feedback'
import { decisionModel } from '../lib/login-model'
import { routeValue } from '../lib/paths'
import { publish, save } from '../lib/service'
import { Store } from '../lib/store'

// Everything in this replay, including the read side of the webhook, stays in memory.
delete process.env.TA_1772_MODEL_DATABASE
const policy = schema.parse(examplePolicy)
const globalPolicy = { ...policy, algorithm: 'thompson' as const }
const uniform = { ...policy, algorithm: 'random' as const }
const rates: Record<string, number>[] = [
  { normal: 0.38, member: 0.09, cart: 0.15, no_action: 0.06 },
  { normal: 0.09, member: 0.38, cart: 0.15, no_action: 0.06 },
]
const context = (progress: number) => ({
  order_count: 10,
  total_paid_cents: 5500,
  member_progress: progress,
  menu_allowed: true,
  member_allowed: true,
  cart_allowed: true,
})
const seeds = 10,
  nTrain = 1600,
  nTest = 2000
const at = Date.parse('2026-01-01T12:00:00+08:00'),
  end = at + 72 * hour
const methods = ['random', 'global', 'contextual', 'shuffled'] as const
type Method = (typeof methods)[number]
async function run(seed: number) {
  const s = new Store('test', ':memory:')
  const rng = random(seed),
    test = random(seed + 100000)
  const cold = { id: 'M000', params: {} }
  try {
    s.now = () => at
    save(s, policy, 0)
    const b = publish(s, policy.id, 1, example(policy))
    const first = new Map<string, number>()
    s.tx(() => {
      for (let i = 0; i < nTrain; i++) {
        const player = 'synthetic_' + i,
          id = 'D' + i,
          group = i % 2
        const progress = (group ? 75 : 10) + Math.floor(16 * rng())
        const selection = choose(policy, context(progress), cold, Math.floor(rng() * 2 ** 32))
        // The environment samples a login only for the action actually taken.
        if (rng() < rates[group][selection.action])
          first.set(id, at + 1 + Math.floor(rng() * (72 * hour - 1)))
        s.put(
          'decision',
          player,
          {
            id,
            binding: b.id,
            player,
            at,
            end,
            eval: selection,
            write: 'accepted',
            attempts: 1,
            accepted: at,
            route: routeValue(policy, selection.action),
            gaps: [[at, end]],
            rewards: [],
          },
          b.id,
        )
      }
    })
    s.now = () => end + hour
    const result = await syncLogins(
      s,
      [],
      async (windows) =>
        new Map(
          windows.map((w) => [
            w.id,
            { first: first.get(w.id) ?? null, count: Number(first.has(w.id)), latest: end + 1 },
          ]),
        ),
    )
    assert.equal(result.samples, nTrain)
    assert.equal(result.rows.filter((r) => r.reward === 1).length, first.size)
    assert.equal(result.progressCheck?.low, 'normal')
    assert.equal(result.progressCheck?.high, 'member')
    const model = decisionModel(s, b)
    assert.equal(model.id, 'L001')
    const observed = s
      .all('decision', b.id)
      .map((d) => ({ action: d.eval.action, value: reward(d)!, x: d.eval.x }))
    const baseline = { id: 'G001', params: train('thompson', observed) }
    const conversions: Record<Method, number> = { random: 0, global: 0, contextual: 0, shuffled: 0 }
    let menu = 0,
      member = 0,
      paired = 0
    // Matched test pairs share the same draw seed. Only member_progress changes.
    for (let i = 0; i < nTest / 2; i++) {
      const draw = Math.floor(test() * 2 ** 32)
      const low = context(15),
        high = context(85)
      const a = choose(policy, low, model, draw).action,
        b = choose(policy, high, model, draw).action
      menu += Number(a === 'normal')
      member += Number(b === 'member')
      paired += Number(a === 'normal' && b === 'member')
      for (const g of [0, 1]) {
        const row = g ? high : low
        const selected = {
          random: choose(uniform, row, cold, draw).action,
          global: choose(globalPolicy, row, baseline, draw).action,
          contextual: g ? b : a,
          shuffled: test() < 0.5 ? a : b,
        }
        const u = test()
        for (const m of methods) conversions[m] += Number(u < rates[g][selected[m]])
      }
    }
    return { seed, observedLogins: first.size, conversions, menu, member, paired }
  } finally {
    s.db.close()
  }
}
async function main() {
  const runs: Awaited<ReturnType<typeof run>>[] = []
  for (let i = 0; i < seeds; i++) runs.push(await run(1772 + i))
  const total = seeds * nTest
  const mean = Object.fromEntries(
    methods.map((m) => [m, runs.reduce((t, r) => t + r.conversions[m], 0) / total]),
  )
  const lowMenu = (runs.reduce((t, r) => t + r.menu, 0) * 2) / total
  const highMember = (runs.reduce((t, r) => t + r.member, 0) * 2) / total
  const matchedSwitch = (runs.reduce((t, r) => t + r.paired, 0) * 2) / total
  const wins = runs.filter(
    ({ conversions: c }) => c.contextual > Math.max(c.global, c.random, c.shuffled),
  ).length
  const passed = lowMenu > 0.8 && highMember > 0.8 && matchedSwitch > 0.7 && wins >= 9
  console.log(
    JSON.stringify(
      {
        source: 'synthetic-only',
        seeds,
        nTrain,
        nTest,
        rates,
        mean,
        lowMenu,
        highMember,
        matchedSwitch,
        wins,
        passed,
        runs,
      },
      null,
      2,
    ),
  )
  assert.ok(passed, 'Personalization criteria failed')
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
