import {
  arms,
  channels,
  cuts,
  periodHeader,
  rosterHeader,
  type Guard,
  type Reading,
  type Span,
  type TrackerInput,
  type TrackerMeta,
  type TrackingReport,
  type TrackingSlice,
  type TrackingView,
} from './member-contract'
import { randomGroups } from './evaluation'
import { compareMeans } from './evaluation-stats'
import {
  add,
  applyPeriod,
  day,
  metadata,
  readMembers,
  segments,
  totals,
  zeros,
  type Member,
} from './member-tracking-input'

function blank(): Reading {
  return {
    ...totals(),
    enrolled: 0,
    due: 0,
    n: 0,
    prior: 0,
    payers: 0,
    repeat: 0,
    organicRepeat: 0,
    late: 0,
    reached: 0,
    sent: zeros(),
    delivered: zeros(),
    allowed: zeros(),
    authMissing: zeros(),
    out: zeros(),
    p90: 0,
    net: 0,
    sumSquares: 0,
  }
}
function empty() {
  return { ai: blank(), rules: blank(), none: blank() }
}
type Burden = Map<Reading, Map<number, number>>

// Each person contributes one observation, even with multiple purchases or
// no delivery. Keep an exact histogram to compute P90 without exposing IDs.
function include(group: Reading, m: Member, due: boolean, hist: Burden) {
  group.enrolled++
  if (m.authMissing)
    for (let j = 0; j < channels.length; j++) {
      if (m.authMissing & (1 << j)) group.authMissing[channels[j]]++
    }
  if (!due) return
  group.due++
  if (!m.complete) return
  group.n++
  group.prior += m.prior
  group.payers += Number(m.orders > 0)
  group.repeat += m.prior * Number(m.orders > 0)
  group.organicRepeat += m.prior * Number(m.organic > 0)
  group.late += Number(m.late)
  group.gross = add(group.gross, m.gross)
  group.refund = add(group.refund, m.refund)
  group.channel = add(group.channel, m.channel)
  group.subsidy = add(group.subsidy, m.subsidy)
  group.orders = add(group.orders, m.orders)
  group.organic = add(group.organic, m.organic)
  const net = add(m.gross - m.refund, -add(m.channel, m.subsidy))
  group.net = add(group.net, net)
  group.sumSquares += net * net
  let count = 0
  for (let j = 0; j < channels.length; j++) {
    const c = channels[j],
      mask = 1 << j
    group.sent[c] = add(group.sent[c], m.sent[c])
    group.delivered[c] = add(group.delivered[c], m.delivered[c])
    if (m.allowed & mask) {
      group.allowed[c]++
      if (m.out & mask) group.out[c]++
    }
    count = add(count, m.delivered[c])
  }
  if (count > 0) group.reached++
  let bins = hist.get(group)
  if (!bins) hist.set(group, (bins = new Map()))
  bins.set(count, (bins.get(count) ?? 0) + 1)
}

function confidence(a: Reading, b: Reading): Span | null {
  const result = compareMeans({ ...a, sum: a.net }, { ...b, sum: b.net }, 0.95, 1)
  return result && { delta: result.delta, low: result.low, high: result.high }
}

// Four prespecified safety endpoints. Two-sided Wilson limits at 98.75%
// (Bonferroni 95% family); Newcombe's method 10 avoids zero-width limits
// when no one has withdrawn. All proportions below are fractions.
function wilson(k: number, n: number) {
  const z = 2.497705474412374,
    p = k / n,
    z2 = (z * z) / n
  const center = p + z2 / 2,
    radius = z * Math.sqrt((p * (1 - p) + z2 / 4) / n)
  return {
    p,
    low: Math.max(0, (center - radius) / (1 + z2)),
    high: Math.min(1, (center + radius) / (1 + z2)),
  }
}
export function guardDifference(h1: number, n1: number, h2: number, n2: number): Span | null {
  if (!n1 || !n2) return null
  const a = wilson(h1, n1),
    b = wilson(h2, n2),
    delta = a.p - b.p
  return {
    delta,
    low: Math.max(-1, delta - Math.hypot(a.p - a.low, b.high - b.p)),
    high: Math.min(1, delta + Math.hypot(a.high - a.p, b.p - b.low)),
  }
}
function safety(meta: TrackerMeta, point: TrackingSlice, verified: boolean): Guard[] {
  const { ai: a, rules: b } = point.groups
  return (['late', ...channels] as const).map((id) => {
    const interval =
      !verified || point.status !== '完整'
        ? null
        : id === 'late'
          ? guardDifference(a.late, a.n, b.late, b.n)
          : a.authMissing[id] || b.authMissing[id]
            ? null
            : guardDifference(a.out[id], a.allowed[id], b.out[id], b.allowed[id])
    const pass =
      interval && (id === 'late' ? interval.low >= meta.minLate : interval.high <= meta.maxOptout)
    const fail =
      interval && (id === 'late' ? interval.high < meta.minLate : interval.low > meta.maxOptout)
    return { id, interval, state: pass ? '通过' : fail ? '越界' : '证据不足' }
  })
}

function decide(report: TrackingReport) {
  const { overall, meta, issues, reasons } = report
  const end = overall.points.at(-1)!
  if (!meta.safe) {
    reasons.push('触发预设安全红线，优先人工复核，保留原分组继续观察。')
    return '建议回退'
  }
  if (end.status !== '完整' || issues.length) {
    if (end.status !== '完整')
      reasons.push('90 天全体会员尚未完整结算。当前状态为「' + end.status + '」。')
    reasons.push(...issues)
    return '数据待核对'
  }
  if (!report.verified) {
    reasons.push('外部分组未验证随机分配，组间差异仅供描述。')
    return '仅描述'
  }
  const range = end.vs.rules
  if (range && range.high < 0) reasons.push('AI 相对规则的 90 天人均净收益差区间上限低于零。')
  if (overall.guards.some((g) => g.state === '越界'))
    reasons.push('至少一项护栏的整个区间越过预设界限。')
  if (reasons.length) return '建议回退'
  if (!range) reasons.push('会员数量或净收益波动不足，无法估计可靠区间。')
  else if (range.low <= meta.minGain) reasons.push('90 天人均净收益差区间下限未超过最低值得投入的增益。')
  if (overall.guards.some((g) => g.state !== '通过')) reasons.push('尚无充分证据确认所有护栏达标。')
  if (reasons.length) return '暂不扩大'
  reasons.push('90 天人均净收益差区间下限超过预设门槛，四项护栏全部通过。')
  return '可分批扩大'
}
function view(stage: string): TrackingView {
  return { stage, points: [], guards: [] }
}
export function trackMembers(input: TrackerInput): TrackingReport {
  const meta = metadata(input.meta)
  const issues = new Set<string>()
  const { members, stages, asOf, ready } = readMembers(meta, input.roster, issues)
  const files = segments(meta, input.periods)
  const verified = meta.source !== 'external'
  const overall = view('全部会员')
  const byStage = new Map([...stages].sort().map((name) => [name, view(name)]))
  const views = [overall, ...byStage.values()]
  let from = 0,
    missing = false
  for (const cut of cuts) {
    const text = files.get(cut)
    if (!text && !meta.ledger[cut]) missing = true
    if (!text && meta.ledger[cut]) issues.add('对账单包含第 ' + cut + ' 天分段，缺少对应文件')
    const checked = text && applyPeriod(meta, members, text, from, cut, issues)
    const groups = empty()
    const buckets = new Map([...byStage.keys()].map((k) => [k, empty()]))
    const hist: Burden = new Map()
    for (const m of members.values()) {
      const due = m.at + cut * day <= asOf
      if (due && text && m.seen !== cut)
        throw Error('第 ' + cut + ' 天分段缺少已到期会员，请补齐每人一行或标记 complete=0')
      if (!checked || !due) m.complete = false
      include(groups[m.arm], m, due, hist)
      include(buckets.get(m.stage)![m.arm], m, due, hist)
    }
    for (const [g, bins] of hist) {
      let rank = Math.ceil(g.n * 0.9)
      for (const [v, n] of [...bins].sort(([a], [b]) => a - b)) {
        if ((rank -= n) <= 0) {
          g.p90 = v
          break
        }
      }
    }
    for (const v of views) {
      const counts = v === overall ? groups : buckets.get(v.stage)!
      const { ai, rules, none } = counts
      const status = missing
        ? '未采集'
        : arms.some((a) => counts[a].due < counts[a].enrolled)
          ? '观察中'
          : arms.some((a) => counts[a].n < counts[a].enrolled)
            ? '待补数据'
            : '完整'
      const ok = verified && status === '完整'
      v.points.push({
        day: cut,
        groups: counts,
        status,
        vs: {
          rules: ok ? confidence(ai, rules) : null,
          none: ok ? confidence(ai, none) : null,
        },
      })
    }
    from = cut
  }
  for (const v of views) v.guards = safety(meta, v.points.at(-1)!, verified)
  if (asOf < ready && overall.points.at(-1)!.status === '完整') issues.add('仍在退款对账宽限期内')
  const report: TrackingReport = {
    meta,
    overall,
    stages: [...byStage.values()],
    readyAt: new Date(ready).toISOString(),
    verified,
    issues: [...issues],
    reasons: [],
    verdict: '数据待核对',
  }
  report.verdict = decide(report)
  return report
}

export function trackingExample(): TrackerInput {
  const meta: TrackerMeta = {
    id: 'demo',
    revision: 1,
    source: 'simulation',
    seed: 42,
    n: 30,
    asOf: '2026-05-01T00:00:00Z',
    graceDays: 7,
    minGain: 20,
    maxOptout: 0.002,
    minLate: -0.005,
    version: 'demo-v1',
    scope: '合成示例 · 全部订单和本次营销费用',
    safe: true,
    ledger: {},
  }
  const roster = [rosterHeader],
    blocks = cuts.map(() => [periodHeader])
  const groups = randomGroups(meta.n, arms.length, meta.seed)
  for (let i = 0; i < meta.n; i++) {
    const id = 'DEMO' + String(i + 1).padStart(3, '0'),
      arm = arms[groups[i]]
    roster.push(
      [meta.id, 1, id, arm, '2026-01-01T00:00:00Z', i % 2 ? '高频熟客' : '首单新客', 1, 1, 1, 1].join(
        ',',
      ),
    )
    cuts.forEach((cut, j) => {
      const sent = Number(!j && arm !== 'none')
      const orders = Number((i + j) % 4 === 0)
      const gross = orders * 2800
      const bill = (meta.ledger[cut] ??= totals())
      bill.gross += gross
      bill.orders += orders
      bill.organic += orders
      bill.channel += sent
      blocks[j].push(
        [
          meta.id,
          1,
          id,
          cut,
          gross,
          0,
          sent,
          0,
          orders,
          orders,
          sent,
          0,
          0,
          sent,
          0,
          0,
          '',
          '',
          '',
          1,
        ].join(','),
      )
    })
  }
  return { meta, roster: roster.join('\n'), periods: blocks.map((b) => b.join('\n')) }
}
