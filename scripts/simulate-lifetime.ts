// Run from the project root. Only aggregate, synthetic data goes into docs/.
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createDifferences } from '../lib/decision-differences'
import { randomGroups } from '../lib/evaluation'
import { compareMeans } from '../lib/evaluation-stats'
import { personal, segments, actionIds } from '../lib/coffeebar-simulation'
import {
  arms,
  channels,
  cuts,
  periodHeader,
  rosterHeader,
  type Arm,
  type TrackerMeta,
} from '../lib/member-contract'
import {
  ai,
  available,
  baseline,
  begin,
  cohortKey,
  decisionSeed,
  freshPeriods,
  profile,
  simulateWeek,
  stamp,
  study,
  sums,
  value,
  weeklyInput,
  weeklyModels,
  type Period,
  type Profile,
  type Scenario,
  type Week,
} from '../lib/coffee-lifetime'

const dir = '.data/coffeebar/lifetime/'
mkdirSync(dir, { recursive: true })
function save(name: string, data: unknown) {
  writeFileSync(name, JSON.stringify(data, null, 2) + '\n')
}
function output(file: string, header: string) {
  const fd = openSync(dir + file + '.csv', 'w')
  let text = header + '\n'
  function flush() {
    writeFileSync(fd, text)
    text = ''
  }
  return {
    push(row: (string | number)[]) {
      text += row.join(',') + '\n'
      if (text.length >= 1024 * 256) flush()
    },
    end() {
      flush()
      closeSync(fd)
    },
  }
}
const meta: TrackerMeta = {
  id: 'CoffeeBar90',
  revision: 1,
  source: 'simulation',
  seed: study.split,
  n: study.n,
  asOf: stamp(97),
  graceDays: 7,
  minGain: 20,
  maxOptout: 0.002,
  minLate: -0.005,
  version: 'CB90 · 每周更新的个性化净收益 / 固定规则 / 本场景不触达',
  scope: '人民币分 · 全店实付减退款、渠道费及核销赠品，不含商品成本、税费及固定费用',
  safe: true,
  ledger: Object.fromEntries(cuts.map((c) => [c, sums()])),
}
const split = randomGroups(study.n, 3, study.split)
const { models, audit } = weeklyModels(
  study.seed,
  study.warm,
  split.flatMap((k, i) => (k === 0 ? [i] : [])),
)
save(dir + 'snapshots.json', { models, audit })
const roster = output('roster', rosterHeader)
const periods = cuts.map((c) => output('period-' + c, periodHeader))
const visits = output(
  'decisions',
  'decision_id,player_key,arm,week_start_day,model,stage,push,email,sms,cart,progress,inactive_days,action,sent,delivered,channel_cents,withdrawal,gross72_cents,refund72_cents,gift72_cents,draw_seed,rule_on_same_inputs',
)
const receipts = output(
  'orders',
  'order_id,player_key,arm,day,gross_cents,refund_id,refund_cents,gift_cents,origin',
)
const controls = output(
  'paired',
  'player_key,entry_stage,ai90_cents,rules90_cents,none90_cents,ai3_cents,rules3_cents,none3_cents',
)
const changes = createDifferences(
  [
    { id: 'personal', name: '个性化净收益' },
    { id: 'rules', name: '固定运营规则' },
    { id: 'none', name: '不触达' },
  ],
  study.seed,
)
const balance = Array<number>(models.length).fill(0)
const weeks = models.map((m) => ({
  model: m.id,
  n: m.trained,
  changed: 0,
  forced: 0,
  opportunities: 0,
  choices: arms.map(() => Object.fromEntries(actionIds.map((id) => [id, 0])) as Record<string, number>),
}))
function stats() {
  return { n: 0, sum: 0, sumSquares: 0 }
}
function count(r: ReturnType<typeof stats>, x: number) {
  r.n++
  r.sum += x
  r.sumSquares += x * x
}
function paired() {
  return {
    n: 0,
    net: [0, 0, 0],
    timing: [0, 0, 0],
    added: [0, 0, 0],
    lost: [0, 0, 0],
    early: [0, 0, 0],
    late: [0, 0, 0],
    contacts: [0, 0, 0],
    reversals: 0,
  }
}
const replay = Object.fromEntries(['全部会员', ...segments.map((s) => s.name)].map((k) => [k, paired()]))
const nextMeta = (d: number) => meta.ledger[cuts.find((c) => c > d)!]!
let orderCount = 0,
  refundCount = 0
const effects = arms.map(() => ({ n: 0, sent: 0, arrived: 0, moved: 0, extra: 0, lost: 0, gifts: 0 }))
function saveActual(p: Profile, key: string, arm: Arm, obs: Period[]) {
  roster.push([meta.id, 1, key, arm, stamp(0), p.group.name, 1, ...channels.map((c) => +p.initial[c])])
  obs.forEach((w, h) =>
    periods[h].push([
      meta.id,
      1,
      key,
      cuts[h],
      w.gross,
      w.refund,
      w.channel,
      w.subsidy,
      w.orders,
      w.organic,
      ...channels.map((c) => w.sent[c]),
      ...channels.map((c) => w.delivered[c]),
      ...channels.map((c) => w.out[c]),
      1,
    ]),
  )
}
function replayOne(p: Profile, h: number, scenario: Scenario, actual: boolean, main: boolean) {
  const key = cohortKey(p.i),
    arm = arms[h],
    obs = freshPeriods(),
    j = begin(p)
  const ids = new Set<number>()
  const saveOrder = actual
    ? (o: import('../lib/coffee-lifetime').Receipt) => {
        assert(!ids.has(o.id))
        ids.add(o.id)
        const id = key + '_' + (o.id < 0 ? 'M' + -o.id : 'N' + o.id)
        receipts.push([
          id,
          key,
          arm,
          o.day,
          o.gross,
          o.refund ? 'RF_' + id : '',
          o.refund,
          o.gift,
          o.kind,
        ])
        orderCount++
        if (o.refund) refundCount++
        const t = nextMeta(o.day)
        t.gross += o.gross
        t.refund += o.refund
        t.subsidy += o.gift
        t.orders += +!o.refund
        t.organic += +(!o.refund && !o.gift)
        effects[h].gifts += +(o.gift > 0)
      }
    : undefined
  let first!: Week
  let contacts = 0
  for (let k = 0; k < models.length; k++) {
    const input = weeklyInput(p, j, k)
    const decision = h === 0 ? ai(p, input, models[k], k) : undefined
    const action = decision?.action ?? (h === 1 ? input.rule : 'no_action')
    const progress = j.progress
    const x = simulateWeek(p, j, k, input, action, scenario, obs, saveOrder)
    contacts += +x.arrived
    if (!k) first = x
    if (main) {
      const w = weeks[k]
      w.choices[h][action]++
      if (decision) {
        w.changed += +(action !== input.rule)
        w.forced += +!!decision.blocked
        w.opportunities++
      }
    }
    if (actual) {
      const f = input.features
      visits.push([
        key + '_' + k,
        key,
        arm,
        k * 7,
        decision?.model ?? arm,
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
        decision?.seed ?? '',
        input.rule,
      ])
      effects[h].sent += +x.sent
      effects[h].arrived += +x.arrived
      nextMeta(k * 7).channel += x.bill
      if (decision) balance[k] += x.gross - x.refund - x.bill - x.gift
    }
  }
  if (actual) {
    saveActual(p, key, arm, obs)
    effects[h].n++
    effects[h].moved += j.advanced
    effects[h].extra += j.extra
    effects[h].lost += j.lost
  }
  const net = obs.reduce((n, w) => n + value(w), 0)
  const early = value(obs[0])
  assert.equal(early, first.gross - first.refund - first.bill - first.gift)
  return {
    net,
    early,
    contacts,
    timing: j.advanced,
    added: j.extra,
    lost: j.lost,
    late: +(obs[4].orders > 0),
    first,
  }
}
const numeric = ['net', 'early', 'contacts', 'timing', 'added', 'lost', 'late'] as const
for (let i = 0; i < study.n; i++) {
  const p = profile(i),
    key = cohortKey(i)
  const set = arms.map((_, h) => replayOne(p, h, baseline, split[i] === h, true))
  const f = weeklyInput(p, begin(p), 0)
  changes.visit({
    segment: p.group.name,
    candidates: available(f),
    outcomes: set.map(({ first: x }) => ({
      action: x.action,
      grossCents: x.gross - x.refund,
      costCents: x.bill + x.gift,
      refundCents: x.refund,
      giftCents: x.gift,
      delivery: !x.sent ? '未触达' : x.arrived ? '已送达' : '未送达，已计费',
    })),
    sample: () => ({
      id: key,
      seed: decisionSeed(p, 0),
      profile: {
        days: -p.last,
        progress: p.progress,
        cart: +f.cart,
        orders: p.orders,
        push: +p.initial.push,
        email: +p.initial.email,
        sms: +p.initial.sms,
      },
      scores: {
        personal: ai(p, f, models[0], 0).scores.map((s) => ({
          id: s.id,
          gross: s.expectedCents!,
          cost: s.expectedCosts!.totalCents,
          net: s.netCents!,
          draw: s.draw * personal.revenue!.capCents,
        })),
      },
    }),
  })
  controls.push([key, p.group.name, ...set.map((x) => x.net), ...set.map((x) => x.early)])
  for (const g of [replay['全部会员'], replay[p.group.name]]) {
    g.n++
    set.forEach((x, h) => {
      for (const k of numeric) g[k][h] += x[k]
    })
    if (set[0].early > set[1].early && set[0].net < set[1].net) g.reversals++
  }
  if (i % 25000 === 24999) console.log(i + 1, 'members')
}
assert.deepEqual(audit, balance)
for (const w of [visits, receipts, controls, roster, ...periods]) w.end()
save(dir + 'meta.json', meta)
save('docs/coffeebar-lifetime-actions.json', changes.result)
console.log('Main paired totals', replay['全部会员'])
// Stress the exact same trained snapshots in alternate environments, without
// silently refitting/tuning on the evaluation sample. These are sensitivity
// checks, not independent trials.
const tests = [
  { label: '原假设，同批子样本', scenario: baseline },
  { label: '没有响应，只保留费用', scenario: { response: 0, advance: 0, fatigue: 0 } },
  { label: '无疲劳和赠品依赖', scenario: { ...baseline, fatigue: 0 } },
  { label: '有机会就提前购买', scenario: { ...baseline, advance: 1 } },
  { label: '疲劳和依赖加倍', scenario: { ...baseline, fatigue: 2 } },
]
const sensitivity = tests.map(({ label, scenario }) => {
  const totals = paired()
  // A fixed subset shared by all sensitivity scenarios and an identical base replay.
  for (let i = 0; i < 20000; i++) {
    const p = profile(i)
    totals.n++
    for (let h = 0; h < arms.length; h++) {
      const x = replayOne(p, h, scenario, false, false)
      for (const k of numeric) totals[k][h] += x[k]
    }
  }
  console.log(label, totals.net)
  return { label, scenario, ...totals }
})
// The two follow-up questions have their own new rosters and independent splits.
// Randomize only the first action. No further contact, including in the controls.
function followUp(basket: boolean) {
  const countPerStudy = 20000,
    seed = study.seed + (basket ? 730 : 960)
  const plan = randomGroups(countPerStudy, 2, seed + 31)
  const arms = [basket ? 'gift' : 'no_action', basket ? 'no_action' : 'menu']
  const groups = arms.map((action) => ({
    action,
    first: stats(),
    end: stats(),
    organic: 0,
    late: 0,
    quit: 0,
  }))
  for (let i = 0, n = 0; n < countPerStudy; i++) {
    const p = profile((basket ? 20_000_000 : 30_000_000) + i, study.seed)
    if (
      basket
        ? p.group.id !== 'basket' || p.initial.push || !p.initial.sms
        : p.group.id !== 'regular' || !p.initial.push
    )
      continue
    const g = groups[plan[n++]],
      j = begin(p),
      obs = freshPeriods()
    for (let k = 0; k < study.weeks; k++) {
      const x = simulateWeek(
        p,
        j,
        k,
        weeklyInput(p, j, k),
        k === 0 ? g.action : 'no_action',
        baseline,
        obs,
      )
      g.quit += +!!x.withdrawal
    }
    count(g.first, value(obs[0]))
    count(
      g.end,
      obs.reduce((n, w) => n + value(w), 0),
    )
    g.organic += +obs.some((w) => w.organic > 0)
    g.late += +(obs[4].orders > 0)
  }
  return {
    seed,
    stage: basket ? '加购未付' : '高频熟客',
    groups,
    short: compareMeans(groups[0].first, groups[1].first, 0.95, 2),
    long: compareMeans(groups[0].end, groups[1].end, 0.95, 2),
  }
}
const probes = [followUp(true), followUp(false)]
save('docs/coffeebar-lifetime-audit.json', {
  study,
  baseline,
  orderCount,
  refundCount,
  effects,
  weeks,
  replay,
  sensitivity,
  probes,
})
