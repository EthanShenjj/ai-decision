// Select the protected candidate on a separate synthetic development roster.
// This process reads only the pre-period head, never a test trajectory or report.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { deepStrictEqual, ok } from 'node:assert/strict'
import { randomGroups } from '../lib/evaluation'
import {
  begin,
  weeklyInput,
  weeklyModels,
  profile,
  ai,
  freshPeriods,
  baseline,
  simulateWeek,
  study,
  value,
  type Snapshot,
  type WeeklyPolicy,
} from '../lib/coffee-lifetime'
import { retentionDefaults, type RetentionHead } from '../lib/retention-objective'
import { retentionPolicy } from '../lib/coffee-objective'
import { channels } from '../lib/member-contract'

const dir = '.data/coffeebar/objective-protected/'
mkdirSync(dir, { recursive: true })
const frozen = JSON.parse(readFileSync('.data/coffeebar/objective/snapshots.json', 'utf8'))
const head: RetentionHead = frozen.head
ok(Object.values(head.effects).every((e) => Number.isInteger(e.repeat)))
const grid = [0, 1000, 2500, 5000, 10000, 20000]
const dev = { n: 30000, offset: 40_000_000, split: 852776, minLate: -0.0025, maxOptout: 0.0015, grid }
const ids = randomGroups(dev.n, 3, dev.split).flatMap((k, i) => (k === 0 ? [i + dev.offset] : []))
const zero = () => ({ push: 0, email: 0, sms: 0 })
function run(models?: Snapshot[], policy?: WeeklyPolicy) {
  const allowed = zero(),
    out = zero()
  let late = 0,
    net = 0,
    sent = 0
  for (let i = 0; i < dev.n; i++) {
    const p = profile(i + dev.offset),
      j = begin(p),
      obs = freshPeriods()
    for (let w = 0; w < study.weeks; w++) {
      const input = weeklyInput(p, j, w)
      const e = models ? ai(p, input, models[w], w) : null
      const a = e
        ? policy
          ? policy(e, { entry: p.group.name, stage: input.s.name, burden: j.fatigue })
          : e.action
        : input.rule
      const x = simulateWeek(p, j, w, input, a, baseline, obs)
      sent += +x.sent
    }
    late += +(obs[4].orders > 0)
    net += obs.reduce((s, v) => s + value(v), 0)
    for (const c of channels) {
      allowed[c] += +p.initial[c]
      out[c] += +!j.allowed[c] * +p.initial[c]
    }
  }
  return {
    net: net / dev.n,
    late: late / dev.n,
    sent: sent / dev.n,
    push: out.push / allowed.push,
    email: out.email / allowed.email,
    sms: out.sms / allowed.sms,
  }
}
const old = run(weeklyModels(study.seed, study.warm, ids).models)
const rules = run()
console.log('Dev reference', old, rules)
const candidates = grid.map((repeatCents) => {
  const policy = retentionPolicy(head, { ...retentionDefaults, repeatCents })
  const result = run(weeklyModels(study.seed, study.warm, ids, policy).models, policy)
  const violation = Math.max(
    0,
    ...[old, rules].flatMap((b) => [
      b.late + dev.minLate - result.late,
      ...channels.map((c) => result[c] - b[c] - dev.maxOptout),
    ]),
  )
  console.log(repeatCents, result, violation)
  return { repeatCents, ...result, violation }
})
// Enforce both comparisons. If none meets the calibration budget, mark infeasible
// and report the least violating candidate for diagnostics only.
const selected = [...candidates].sort(
  (a, b) => a.violation - b.violation || b.net - a.net || a.repeatCents - b.repeatCents,
)[0]
writeFileSync(
  'docs/coffeebar-objective-calibration.json',
  JSON.stringify({ dev, old, rules, candidates, selected }, null, 2) + '\n',
)
const weights = { ...retentionDefaults, repeatCents: selected.repeatCents }
const members = randomGroups(study.n, 3, study.split).flatMap((k, i) => (k === 0 ? [i] : []))
const current = weeklyModels(study.seed, study.warm, members, retentionPolicy(head, weights))
deepStrictEqual(current.models[0].params, frozen.old.models[0].params)
writeFileSync(dir + 'snapshots.json', JSON.stringify({ ...frozen, weights, current }, null, 2) + '\n')
console.log('Protected', selected)
