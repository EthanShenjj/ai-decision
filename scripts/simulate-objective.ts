// One independent world per strategy and member. The same indexed shocks are
// reused in each world, while actual authorization, orders and history evolve.
import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import {
  ai,
  baseline,
  begin,
  cohortKey,
  freshPeriods,
  profile,
  simulateWeek,
  study,
  value,
  weeklyInput,
  type Profile,
  type Snapshot,
  type Period,
} from '../lib/coffee-lifetime'
import {
  rankRetention,
  retentionDefaults,
  type RetentionHead,
  type Weights,
} from '../lib/retention-objective'
import { randomGroups } from '../lib/evaluation'
import { aggregator } from '../lib/objective-aggregation'
import { strategies, type Example, type ObjectiveReport, type Strategy } from '../lib/objective-contract'
import { objectiveRows } from '../app/objective-results'
import { csv } from '../app/ui'
import prev from '../docs/coffeebar-lifetime-audit.json'
import original from '../docs/coffeebar-lifetime.json'

const prior = '.data/coffeebar/lifetime/'
const protect = process.argv.includes('--protect')
const suffix = protect ? '-protected' : ''
const dir = '.data/coffeebar/objective' + suffix + '/'
type Training = { models: Snapshot[]; audit: number[] }
const snapshots = JSON.parse(readFileSync(dir + 'snapshots.json', 'utf8')) as {
  weights: Weights
  study: typeof study
  old: Training
  current: Training
  head: RetentionHead
}
assert.deepEqual(snapshots.study, study)
const { repeatCents, ...fixed } = snapshots.weights
assert.deepEqual(fixed, retentionDefaults)
assert.equal(protect, repeatCents !== undefined)
const { current, old, head } = snapshots
const split = randomGroups(study.n, 3, study.split)
const archive = existsSync(prior + 'paired.csv')
  ? readFileSync(prior + 'paired.csv', 'utf8')
      .trimEnd()
      .split('\n')
  : undefined
if (archive) assert.equal(archive.length, study.n + 1)
function output(name: string, header: string) {
  const fd = openSync(dir + name + '.csv', 'w')
  let chunk = header + '\n'
  function flush() {
    writeFileSync(fd, chunk)
    chunk = ''
  }
  return {
    row(cells: (string | number)[]) {
      chunk += cells.join(',') + '\n'
      if (chunk.length >= 1024 * 256) flush()
    },
    close() {
      flush()
      closeSync(fd)
    },
  }
}
const decisions = output(
  'decisions',
  'decision_id,player_key,arm,week_start_day,model,stage,push,email,sms,cart,progress,inactive_days,action,sent,delivered,channel_cents,withdrawal,gross72_cents,refund72_cents,gift72_cents,draw_seed,rule_on_same_inputs,old_on_same_inputs,burden,short_cents,future_cents,fatigue_cents,risk,exit_cents,score_cents',
)
const orders = output(
  'orders',
  'order_id,player_key,arm,day,gross_cents,refund_id,refund_cents,gift_cents,origin',
)
const paired = output(
  'paired',
  'player_key,entry_stage,original_arm,push,email,sms,long90_cents,ai90_cents,rules90_cents,none90_cents,long3_cents,ai3_cents,rules3_cents,none3_cents',
)
const agg = aggregator()
const recorded = new Map<string, Example>()
const counts = new Map<string, number>()
const book = { long: current.models.map(() => 0), ai: old.models.map(() => 0) }
type Path = { periods: Period[]; actions: string[]; net: number; early: number }
function replay(p: Profile, arm: Strategy): Path {
  const state = begin(p),
    periods = freshPeriods(),
    actions: string[] = []
  const key = cohortKey(p.i),
    path = key + '_' + arm
  for (let k = 0; k < study.weeks; k++) {
    const input = weeklyInput(p, state, k),
      f = input.features
    const previous = arm === 'long' || arm === 'ai' ? ai(p, input, old.models[k], k) : undefined
    const base = arm === 'long' ? ai(p, input, current.models[k], k) : previous
    const burden = state.fatigue
    const ctx = { entry: p.group.name, stage: input.s.name, burden }
    const scores = arm === 'long' ? rankRetention(head, base!, ctx, snapshots.weights) : undefined
    const best = scores?.[0]
    const action = best?.action ?? previous?.action ?? (arm === 'rules' ? input.rule : 'no_action')
    actions.push(action)
    if (scores) {
      const from = previous!.action,
        pair = from + '>' + action
      counts.set(pair, (counts.get(pair) ?? 0) + 1)
      if (from !== action && !recorded.has(pair) && scores.length >= 2) {
        recorded.set(pair, {
          id: key,
          day: 7 * k,
          ...ctx,
          previous: from,
          chosen: action,
          rule: input.rule,
          scores,
        })
      }
    }
    const progress = state.progress
    const x = simulateWeek(p, state, k, input, action, baseline, periods, (o) => {
      const id = path + '_' + (o.id < 0 ? 'M' + -o.id : 'N' + o.id)
      orders.row([id, key, arm, o.day, o.gross, o.refund ? 'RF_' + id : '', o.refund, o.gift, o.kind])
    })
    if (split[p.i] === 0 && (arm === 'ai' || arm === 'long'))
      book[arm][k] += x.gross - x.refund - x.bill - x.gift
    decisions.row([
      path + '_' + k,
      key,
      arm,
      k * 7,
      base?.model ?? arm,
      input.s.name,
      +f.push_allowed,
      +f.email_allowed,
      +f.sms_allowed,
      +input.cart,
      progress,
      input.days,
      action,
      +x.sent,
      +x.arrived,
      x.bill,
      x.withdrawal,
      x.gross,
      x.refund,
      x.gift,
      base?.seed ?? '',
      input.rule,
      ...(best
        ? [
            previous!.action,
            burden,
            best.short,
            best.future,
            best.fatigue,
            best.risk,
            best.optout,
            best.total,
          ]
        : ['', '', '', '', '', '', '', '']),
    ])
  }
  return {
    periods,
    actions,
    net: periods.reduce((sum, v) => sum + value(v), 0),
    early: value(periods[0]),
  }
}
for (let i = 0; i < study.n; i++) {
  const member = profile(i)
  const key = cohortKey(i),
    entry = member.group.name
  const worlds = Object.fromEntries(strategies.map((arm) => [arm, replay(member, arm)])) as Record<
    Strategy,
    Path
  >
  const net = strategies.map((arm) => worlds[arm].net),
    early = strategies.map((arm) => worlds[arm].early)
  if (archive) assert.equal([key, entry, ...net.slice(1), ...early.slice(1)].join(','), archive[i + 1])
  paired.row([
    key,
    entry,
    ['ai', 'rules', 'none'][split[i]],
    +member.initial.push,
    +member.initial.email,
    +member.initial.sms,
    ...net,
    ...early,
  ])
  agg.add(entry, split[i], worlds, member.initial)
  if ((i + 1) % 20000 === 0) console.log('Paired and checked', i + 1)
}
for (const file of [paired, decisions, orders]) file.close()
assert.deepEqual(book.long, current.audit)
assert.deepEqual(book.ai, old.audit)
const result = agg.finish()
for (const [i, k] of (['ai', 'rules', 'none'] as const).entries()) {
  assert.equal(result.overall.points[0].groups[k].net, prev.replay.全部会员.early[i])
  assert.equal(result.overall.points.at(-1)!.groups[k].net, prev.replay.全部会员.net[i])
}
assert.ok(
  Math.abs(result.assigned.aiVsRules.delta - original.overall.points.at(-1)!.vs.rules.delta) < 1e-6,
)
const migration = [...counts]
  .map(([pair, n]) => {
    const [from, to] = pair.split('>')
    return { from, to, n }
  })
  .sort((a, b) => b.n - a.n)
const examples = migration.flatMap(({ from, to }) =>
  from !== to ? [recorded.get(from + '>' + to)!] : [],
)
const { minGain, minLate, maxOptout } = original.meta
const { exitCents, fatigueCents, decay } = retentionDefaults
const report: ObjectiveReport = {
  config: { ...study, exitCents, fatigueCents, decay, repeatCents, minGain, minLate, maxOptout },
  ...result,
  migration,
  examples,
}
writeFileSync('docs/coffeebar-objective' + suffix + '.json', JSON.stringify(report, null, 2) + '\n')
writeFileSync(
  'docs/coffeebar-objective' + suffix + '.csv',
  '\ufeff' +
    csv([report.overall, ...report.stages].flatMap((v, i) => objectiveRows(report, v).slice(i ? 1 : 0))),
)
console.log('Paired D90', result.overall.points.at(-1)!.vs, 'Assigned', report.assigned)
