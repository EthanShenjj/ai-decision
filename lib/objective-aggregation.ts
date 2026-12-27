import { compareMeans, pairedDifferences, type Stats } from './evaluation-stats'
import { channels, cuts, type Channel, type Span } from './member-contract'
import type { Period } from './coffee-lifetime'
import {
  strategies,
  type ObjectiveReport,
  type ObjectiveTotal,
  type ObjectiveView,
  type Risk,
  type Safety,
  type Strategy,
} from './objective-contract'

type Run = { periods: Period[]; actions: string[] }
type Permissions = Record<Channel, boolean>
type Results = Pick<ObjectiveReport, 'overall' | 'stages' | 'assigned' | 'validation'>

const actionIds = ['menu', 'member', 'cart', 'gift', 'no_action']
const actionEnds = cuts.map((day) => Math.ceil(day / 7))
const weeklyCount = actionEnds.at(-1)!
const count = () => ({ push: 0, email: 0, sms: 0 })

function totals(): ObjectiveTotal {
  return {
    n: 0,
    gross: 0,
    refund: 0,
    subsidy: 0,
    channel: 0,
    net: 0,
    orders: 0,
    organic: 0,
    repeat: 0,
    organicRepeat: 0,
    late: 0,
    reached: 0,
    allowed: count(),
    out: count(),
    sent: count(),
    delivered: count(),
    actions: Object.fromEntries(actionIds.map((id) => [id, 0])),
  }
}
const deltas = () => ({ ai: [] as number[], rules: [] as number[] })
const discordance = () => ({ n: 0, gain: 0, loss: 0 })
const events = () => ({
  email: discordance(),
  sms: discordance(),
  push: discordance(),
  late: discordance(),
})
function bucket(stage: string) {
  return {
    stage,
    points: cuts.map((day) => ({
      day,
      groups: { long: totals(), ai: totals(), rules: totals(), none: totals() },
      vs: deltas(),
    })),
    guards: { ai: events(), rules: events() },
  }
}
type Bucket = ReturnType<typeof bucket>
type Counts = ReturnType<typeof discordance>

function track(c: Counts, action: boolean, reference: boolean) {
  c.n++
  if (action && !reference) c.gain++
  if (reference && !action) c.loss++
}

// Each paired rate difference is P(new only) - P(reference only). Bound both
// terms together, including all ties in their common denominator. This also
// keeps a non-empty uncertainty interval if no discordances are observed.
// Two-sided z = Phi^-1(1 - .05 / (2 tails * 8 contrasts * 2 directions)).
function wilson(k: number, n: number) {
  const z = 2.955166847497828,
    z2 = z * z
  const mid = k + z2 / 2
  const offset = z * Math.sqrt(k * (1 - k / n) + z2 / 4)
  return {
    low: Math.max(0, (mid - offset) / (n + z2)),
    high: Math.min(1, (mid + offset) / (n + z2)),
  }
}
function safeguard(id: Risk, { n, gain, loss }: Counts): Safety {
  if (!n) return { delta: 0, low: -1, high: 1, state: '证据不足' }
  const a = wilson(gain, n),
    b = wilson(loss, n)
  const low = a.low - b.high,
    high = a.high - b.low
  const pass = id === 'late' ? low >= -0.005 : high <= 0.002
  const fail = id === 'late' ? high < -0.005 : low > 0.002
  return {
    delta: (gain - loss) / n,
    low,
    high,
    state: pass ? '通过' : fail ? '越界' : '证据不足',
  }
}

function guardResults(g: ReturnType<typeof events>) {
  return {
    late: safeguard('late', g.late),
    push: safeguard('push', g.push),
    email: safeguard('email', g.email),
    sms: safeguard('sms', g.sms),
  }
}

function span({ delta, low, high }: Span): Span {
  return { delta, low, high }
}
function paired(values: number[]): Span {
  if (!values.length) throw Error('缺少配对会员')
  const summary = pairedDifferences(values, 0.95, 2)
  if (summary) return span(summary)
  // With a constant observed monetary difference, the empirical spread is zero.
  return { delta: values[0], low: values[0], high: values[0] }
}
function pairResults(v: ReturnType<typeof deltas>) {
  return { ai: paired(v.ai), rules: paired(v.rules) }
}
function view(s: Bucket): ObjectiveView {
  return {
    stage: s.stage,
    points: s.points.map(({ day, groups, vs }) => ({ day, groups, vs: pairResults(vs) })),
    guards: { ai: guardResults(s.guards.ai), rules: guardResults(s.guards.rules) },
  }
}
const observations = (): Stats => ({ n: 0, sum: 0, sumSquares: 0 })
function observe(stat: Stats, amount: number) {
  stat.n++
  stat.sum += amount
  stat.sumSquares += amount * amount
}
function independent(a: Stats, b: Stats): Span {
  const ci = compareMeans(a, b, 0.95, 1)
  if (ci) return span(ci)
  if (a.n < 2 || b.n < 2) throw Error('独立分组样本不足')
  const delta = a.sum / a.n - b.sum / b.n
  return { delta, low: delta, high: delta }
}

// Keep a running balance for this person only. Each cut receives exactly one
// cumulative observation per strategy, regardless of how often they ordered.
function include(g: ObjectiveTotal, m: ObjectiveTotal) {
  g.n++
  g.gross += m.gross
  g.refund += m.refund
  g.channel += m.channel
  g.subsidy += m.subsidy
  g.net += m.net
  g.orders += m.orders
  g.organic += m.organic
  g.repeat += Number(m.orders > 0)
  g.organicRepeat += Number(m.organic > 0)
  g.late += m.late
  g.reached += Number(m.reached > 0)
  for (const c of channels) {
    g.out[c] += m.out[c]
    g.allowed[c] += m.allowed[c]
    g.sent[c] += m.sent[c]
    g.delivered[c] += m.delivered[c]
  }
  for (const id of actionIds) g.actions[id] += m.actions[id]
}

function accumulate(m: ObjectiveTotal, run: Run, i: number) {
  const p = run.periods[i]
  m.gross += p.gross
  m.refund += p.refund
  m.channel += p.channel
  m.subsidy += p.subsidy
  m.net = m.gross - m.refund - m.channel - m.subsidy
  m.orders += p.orders
  m.organic += p.organic
  if (cuts[i] === 90) m.late = Number(p.orders > 0)
  for (const c of channels) {
    if (p.out[c]) {
      if (!m.allowed[c] || m.out[c]) throw Error('退订渠道无初始授权或重复撤权')
      m.out[c]++
    }
    m.sent[c] += p.sent[c]
    m.delivered[c] += p.delivered[c]
    m.reached += p.delivered[c]
  }
  for (let w = actionEnds[i - 1] ?? 0; w < actionEnds[i]; w++) {
    const id = run.actions[w]
    if (!Object.hasOwn(m.actions, id)) throw Error('未知的模拟动作')
    m.actions[id]++
  }
}

export function aggregator() {
  const overall = bucket('全部会员')
  const stages = new Map<string, Bucket>()
  const heldOut = deltas()
  const assigned = { long: observations(), ai: observations(), rules: observations() }

  function add(stage: string, assignment: number, data: Record<Strategy, Run>, initial: Permissions) {
    if (![0, 1, 2].includes(assignment)) throw Error('未知的原始分组')
    const group = stages.get(stage) ?? bucket(stage)
    if (!stages.has(stage)) stages.set(stage, group)
    const member = { long: totals(), ai: totals(), rules: totals(), none: totals() }
    for (const id of strategies) {
      if (data[id].periods.length !== cuts.length || data[id].actions.length !== weeklyCount)
        throw Error('观察分段或周决策不完整')
      for (const c of channels) member[id].allowed[c] = Number(initial[c])
    }

    const { long, ai, rules } = member
    for (let i = 0; i < cuts.length; i++) {
      const full = overall.points[i],
        cohort = group.points[i]
      for (const id of strategies) {
        accumulate(member[id], data[id], i)
        include(full.groups[id], member[id])
        include(cohort.groups[id], member[id])
      }
      for (const p of [full, cohort]) {
        p.vs.ai.push(long.net - ai.net)
        p.vs.rules.push(long.net - rules.net)
      }
    }

    for (const ref of ['ai', 'rules'] as const) {
      for (const g of [overall.guards[ref], group.guards[ref]]) {
        track(g.late, !!long.late, !!member[ref].late)
        for (const c of channels) if (initial[c]) track(g[c], !!long.out[c], !!member[ref].out[c])
      }
    }
    if (assignment === 0) {
      observe(assigned.long, long.net)
      observe(assigned.ai, ai.net)
    } else {
      heldOut.ai.push(long.net - ai.net)
      heldOut.rules.push(long.net - rules.net)
      if (assignment === 1) observe(assigned.rules, rules.net)
    }
  }

  function finish(): Results {
    const { long, ai, rules } = assigned
    return {
      overall: view(overall),
      stages: [...stages.keys()].sort().map((stage) => view(stages.get(stage)!)),
      validation: { n: heldOut.ai.length, vs: pairResults(heldOut) },
      assigned: {
        long: long.sum / long.n,
        ai: ai.sum / ai.n,
        rules: rules.sum / rules.n,
        nA: long.n,
        nB: rules.n,
        longVsRules: independent(long, rules),
        aiVsRules: independent(ai, rules),
      },
    }
  }
  return { add, finish }
}
