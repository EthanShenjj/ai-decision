// Synthetic 0683 replay. A new in-memory database per scenario, never a receiver or live binding.
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import profiles from '../examples/coffeebar-0683-profiles.json'
import { flowPolicy, routes } from '../lib/flow-0683'
import { choose, random, train } from '../lib/engine'
import { hour, reward, type Model } from '../lib/domain'
import { ingest, settle } from '../lib/feedback'
import { publish, save } from '../lib/service'
import { routeValue } from '../lib/paths'
import { Store } from '../lib/store'

const policy = flowPolicy('Offline0683')
assert.deepEqual(
  routes.map((r) => r.id),
  ['webhook', 'email', 'gift_email', 'no_action'],
)
assert.equal(policy.hours, 72)
assert.equal(policy.event, 'login')
assert.equal(policy.algorithm, 'contextual')
const steps = [0, 10, 500, 2000, 5000]
const size = 10000
const seed = 683
const row = (i: number) => ({
  ...profiles[i % profiles.length],
  logins_30d: 0,
  webhook_allowed: true,
  email_allowed: true,
})
const index = (action: string) => {
  const j = routes.findIndex((r) => r.id === action)
  assert.ok(j >= 0)
  return j
}
const empty = () => routes.map(() => 0)
const iso = (at: number) => new Date(at).toISOString()
const uniform = { ...policy, algorithm: 'random' as const }
const prior = { id: 'M000', params: {} }
const randomSeed = (rng: () => number) => Math.floor(rng() * 2 ** 32)
function replay(neutral: boolean) {
  const rates = profiles.map(({ member_progress }) => {
    const p = member_progress / 100
    // A Feishu notification itself has no assumed effect on the recipient's login.
    return neutral ? [0.1, 0.1, 0.1, 0.1] : [0.1, 0.2 - 0.08 * p, 0.12 + 0.12 * p, 0.1]
  })
  const db = new Store('simulation', ':memory:')
  const history = ['id,profile,path,decision_utc,login_utc,reward']
  const draws = random(seed),
    test = random(seed + 1)
  // Pair outcomes across policies. No test roll, offset or probability enters model features.
  const people = Array.from({ length: size }, (_, i) => ({
    g: i % profiles.length,
    roll: test(),
    offset: Math.floor(test() * policy.hours * hour),
    seed: randomSeed(test),
  }))
  function evaluate(model: Model) {
    const settled = db.all('decision', binding.id)
    const overall = {
      id: 'global',
      params: train(
        'thompson',
        settled.map((d) => ({ action: d.eval.action, x: [], value: reward(d)! })),
      ),
    }
    const ai = people.map(({ g, seed }) => index(choose(policy, row(g), model, seed).action))
    const shuffled = [...ai],
      shuffle = random(seed + 2)
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(shuffle() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }
    const global = { ...policy, algorithm: 'thompson' as const }
    const assignments = {
      random: people.map(({ g, seed }) => index(choose(uniform, row(g), prior, seed).action)),
      global: people.map(({ g, seed }) => index(choose(global, row(g), overall, seed).action)),
      shuffled,
      ai,
    }
    const records = ['id,profile,strategy,path,login_delay_hours,reward']
    function measure(key: string, paths: number[]) {
      const mix = empty(),
        hits = empty(),
        counts = profiles.map(empty),
        wins = profiles.map(() => 0)
      let expected = 0
      people.forEach(({ g, roll, offset }, i) => {
        const j = paths[i],
          probability = rates[g][j],
          hit = Number(roll < probability)
        mix[j]++
        counts[g][j]++
        hits[j] += hit
        wins[g] += hit
        expected += probability
        if (!neutral && model.n === steps.at(-1))
          records.push(
            ['test' + i, g + 1, key, routes[j].id, hit ? (offset / hour).toFixed(6) : '', hit].join(','),
          )
      })
      return {
        key,
        mix,
        hits,
        counts,
        wins,
        logins: hits.reduce((a, b) => a + b, 0),
        expected: expected / size,
      }
    }
    const results = Object.entries(assignments).map(([k, v]) => measure(k, v))
    assert.deepEqual(results[2].mix, results[3].mix)
    if (neutral) assert.ok(results.every((r) => r.logins === results[0].logins))
    if (records.length > 1) writeFileSync('docs/0683-evaluation.csv', records.join('\n') + '\n')
    const sample = people.slice(0, profiles.length).map(({ g, roll }, i) => {
      const a = ai[i],
        r = assignments.random[i]
      return { a, r, aiLogin: roll < rates[g][a], randomLogin: roll < rates[g][r] }
    })
    const feedback = routes.map(({ id }) => {
      const p = model.params[id]
      return p ? [p.s + p.f, p.s] : [0, 0]
    })
    console.log(
      neutral ? 'neutral' : 'preference',
      model.n,
      results.map((m) => [m.key, m.logins, (m.expected * 100).toFixed(2), m.mix]),
    )
    return { n: model.n, results, feedback, sample }
  }
  db.put('clock', 'time', Date.UTC(2026, 0, 1))
  const draft = save(db, policy, 0)
  const binding = publish(db, policy.id, draft.revision, { ...row(0), player_key: 'sim0' })
  try {
    const snapshots = steps.map((n, k) => {
      const start = db.now(),
        end = start + policy.hours * hour
      if (n > 0)
        db.tx(() => {
          const events = []
          for (let i = steps[k - 1]; i < n; i++) {
            const g = i % profiles.length,
              player = 'train' + i
            // Randomized exploration logs. The learner sees only the chosen route's outcome.
            const ev = choose(uniform, row(g), prior, randomSeed(draws))
            const hit = draws() < rates[g][index(ev.action)],
              time = start + Math.floor(draws() * (end - start))
            db.put(
              'decision',
              player,
              {
                id: 'D' + i,
                binding: binding.id,
                player,
                at: start,
                end,
                eval: ev,
                write: 'accepted',
                accepted: start,
                attempts: 1,
                route: routeValue(policy, ev.action),
                gaps: [[start, end]],
                rewards: [],
              },
              binding.id,
            )
            if (hit)
              events.push({
                player_key: player,
                event_name: policy.event,
                event_id: 'E' + i,
                occurred_at: iso(time),
              })
            history.push([player, g + 1, ev.action, iso(start), hit ? iso(time) : '', +hit].join(','))
          }
          db.put('clock', 'time', end)
          const receipt = ingest(db, {
            source_id: policy.source,
            population_id: policy.population,
            batch_id: 'sim' + k,
            event_name: policy.event,
            coverage_start: iso(start),
            coverage_end: iso(end),
            is_complete: true,
            events,
          })
          assert.deepEqual(receipt.errors, [])
          assert.equal(receipt.accepted, events.length)
          assert.equal(settle(db, undefined, binding.id), n - steps[k - 1])
        })
      const model = db.model(binding.id)
      assert.equal(model.n, n)
      return evaluate(model)
    })
    if (!neutral) writeFileSync('docs/0683-training.csv', history.join('\n') + '\n')
    return { neutral, rates, snapshots }
  } finally {
    db.db.close()
  }
}
const report = { profiles, seed, size, scenarios: [replay(false), replay(true)] }
const html = readFileSync('scripts/feedback-0683.html', 'utf8')
assert.ok(html.includes('/*DATA*/null'))
writeFileSync('docs/feedback-0683.html', html.replace('/*DATA*/null', JSON.stringify(report)))
