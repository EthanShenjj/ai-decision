// A follow-up, fixed before the new batch: retain the operational rule for first
// purchasers and dormant members. Fit on AI feedback only from enrolled stages.
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { aggregator } from '../lib/objective-aggregation'
import {
  ai,
  baseline,
  begin,
  profile,
  study,
  weeklyModels,
  weeklyInput,
  freshPeriods,
  simulateWeek,
  type Snapshot,
  type WeeklyPolicy,
} from '../lib/coffee-lifetime'
import { fitRetention, retentionPolicy } from '../lib/coffee-objective'
import { randomGroups } from '../lib/evaluation'
import type { Weights } from '../lib/retention-objective'
import { strategies } from '../lib/objective-contract'

const settings = JSON.parse(readFileSync('docs/coffeebar-objective-calibration.json', 'utf8'))
const prior = JSON.parse(readFileSync('.data/coffeebar/objective-protected/snapshots.json', 'utf8'))
const weights: Weights = prior.weights
assert.equal(weights.repeatCents, settings.selected.repeatCents)
// Synthetic IDs are local to a batch. Check that latent profile streams
// are unique across training, calibration, evaluation and replication.
const streams = new Set<number>()
for (const [seed, offset, n] of [
  [study.seed, settings.dev.offset, settings.dev.n],
  ...[study.seed, (study.seed ^ 0x6a500000) >>> 0].flatMap((seed) => [
    [seed, 0, study.n],
    [seed, 10_000_000, study.warm],
  ]),
]) {
  for (let i = 0; i < n; i++) {
    const id = profile(i + offset, seed).stream
    assert(!streams.has(id))
    streams.add(id)
  }
}
const covered = (id: string) => id !== 'first' && id !== 'sleep'
function verify(fresh: boolean) {
  const seed = fresh ? (study.seed ^ 0x6a500000) >>> 0 : study.seed
  const split = fresh ? 790317 : study.split
  const assignment = randomGroups(study.n, 3, split)
  const ids = assignment.flatMap((k, i) => (k === 0 ? [i] : []))
  const choose: WeeklyPolicy = retentionPolicy(fresh ? fitRetention(seed) : prior.head, weights)
  const active = ids.filter((i) => covered(profile(i, seed).group.id))
  const previous = fresh ? weeklyModels(seed, study.warm, ids) : prior.old
  const full = fresh ? weeklyModels(seed, study.warm, ids, choose) : prior.current
  const partial = weeklyModels(seed, study.warm, active, choose)
  const all = aggregator(),
    staged = aggregator()
  let coverage = 0
  const check = [previous, full, partial].map(() => Array<number>(study.weeks).fill(0))
  for (let i = 0; i < study.n; i++) {
    const p = profile(i, seed)
    function replay(mode: number, models?: Snapshot[]) {
      const state = begin(p),
        periods = freshPeriods(),
        actions: string[] = []
      for (let k = 0; k < study.weeks; k++) {
        const input = weeklyInput(p, state, k)
        const e = models ? ai(p, input, models[k], k) : undefined
        const action = e
          ? mode === 0
            ? e.action
            : choose(e, { entry: p.group.name, stage: input.s.name, burden: state.fatigue })
          : mode === 3
            ? input.rule
            : 'no_action'
        const x = simulateWeek(p, state, k, input, action, baseline, periods)
        if (assignment[i] === 0 && mode < 3) check[mode][k] += x.gross - x.refund - x.bill - x.gift
        actions.push(action)
      }
      return { periods, actions }
    }
    const arms = { ai: replay(0, previous.models), rules: replay(3), none: replay(4) }
    const on = covered(p.group.id)
    coverage += +on
    all.add(p.group.name, assignment[i], { ...arms, long: replay(1, full.models) }, p.initial)
    staged.add(
      p.group.name,
      assignment[i],
      { ...arms, long: on ? replay(2, partial.models) : arms.rules },
      p.initial,
    )
  }
  assert.deepEqual(check, [previous.audit, full.audit, partial.audit])
  const fullReport = all.finish()
  const stagedReport = staged.finish()
  if (!fresh) {
    const original = JSON.parse(readFileSync('docs/coffeebar-objective-protected.json', 'utf8'))
    for (const v of strategies)
      assert.deepEqual(
        fullReport.overall.points.at(-1)!.groups[v],
        original.overall.points.at(-1).groups[v],
      )
  }
  const compact = (r: typeof fullReport) => ({
    stages: r.stages.map((v) => ({ stage: v.stage, end: v.points.at(-1)!, guards: v.guards })),
    end: r.overall.points.at(-1)!,
    guards: r.overall.guards,
    assigned: r.assigned,
    validation: r.validation,
  })
  const result = { seed, split, coverage, full: compact(fullReport), staged: compact(stagedReport) }
  console.log(seed, coverage, result.full.end.vs, result.staged.end.vs, result.staged.guards)
  return result
}
writeFileSync(
  'docs/coffeebar-objective-validation.json',
  JSON.stringify({ original: verify(false), independent: verify(true) }, null, 2) + '\n',
)
