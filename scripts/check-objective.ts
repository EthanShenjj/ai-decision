// Independent cash and membership audit. Reads the two generations of raw
// files, without importing simulation, policy, training or reporting code.
import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { randomGroups } from '../lib/evaluation'
import type { ObjectiveReport, ObjectiveTotal, ObjectiveView } from '../lib/objective-contract'
import type { Span } from '../lib/member-contract'

const prior = '.data/coffeebar/lifetime/'
const name = process.argv.includes('--protect') ? 'objective-protected' : 'objective'
const dir = '.data/coffeebar/' + name + '/'
const report: ObjectiveReport = JSON.parse(readFileSync('docs/coffeebar-' + name + '.json', 'utf8'))
const cuts = [3, 7, 30, 60, 90]
const arms = ['long', 'ai', 'rules', 'none'] as const
const refs = ['ai', 'rules'] as const
const channels = ['push', 'email', 'sms'] as const
const prices = { push: 1, email: 2, sms: 6 }
const route = { menu: 'push', cart: 'push', member: 'email', gift: 'sms', no_action: null } as const
const actions = Object.keys(route)
const count = 100_000
const weeks = 13
const legacy =
  'decision_id,player_key,arm,week_start_day,model,stage,push,email,sms,cart,progress,inactive_days,action,sent,delivered,channel_cents,withdrawal,gross72_cents,refund72_cents,gift72_cents,draw_seed,rule_on_same_inputs'
const extra =
  'old_on_same_inputs,burden,short_cents,future_cents,fatigue_cents,risk,exit_cents,score_cents'
const orderFields = 'order_id,player_key,arm,day,gross_cents,refund_id,refund_cents,gift_cents,origin'

// Read bounded UTF-8 blocks. Each synthetic row uses plain, unquoted cells.
// Only a single member's active state is needed for the entire four-way merge.
function* lines(file: string) {
  const fd = openSync(file, 'r'),
    buf = Buffer.alloc(128 * 1024),
    decoder = new StringDecoder('utf8')
  let tail = ''
  try {
    for (let n; (n = readSync(fd, buf)) > 0;) {
      const batch = (tail + decoder.write(buf.subarray(0, n))).split('\n')
      tail = batch.pop()!
      yield* batch
    }
    tail += decoder.end()
    if (tail) yield tail
  } finally {
    closeSync(fd)
  }
}
function csv(path: string, header: string) {
  const input = lines(path)
  const columns = input.next().value?.split(',') ?? []
  const required = header.split(',')
  assert.deepEqual([...columns].sort(), [...required].sort(), path)
  const map = required.map((k) => columns.indexOf(k))
  const exact = map.every((c, i) => i === c)
  let n = 0
  return {
    next() {
      const line = input.next()
      if (line.done) return
      const row = line.value.split(',')
      n++
      if (row.length !== columns.length) throw Error(path + ' invalid row ' + n)
      return exact ? row : map.map((i) => row[i])
    },
    end() {
      assert.ok(input.next().done, path + ' extra rows')
      return n
    },
  }
}
const roster = !existsSync(prior + 'roster.csv')
  ? null
  : csv(prior + 'roster.csv', 'experiment_id,revision,player_key,arm,t0,stage,prior,push,email,sms')
const paired = !existsSync(prior + 'paired.csv')
  ? null
  : csv(
      prior + 'paired.csv',
      'player_key,entry_stage,ai90_cents,rules90_cents,none90_cents,ai3_cents,rules3_cents,none3_cents',
    )
const fourWay = csv(
  dir + 'paired.csv',
  'player_key,entry_stage,original_arm,push,email,sms,long90_cents,ai90_cents,rules90_cents,none90_cents,long3_cents,ai3_cents,rules3_cents,none3_cents',
)
const visits = csv(dir + 'decisions.csv', legacy + ',' + extra)
const purchases = csv(dir + 'orders.csv', orderFields)
const originalVisits = existsSync(prior + 'decisions.csv') ? csv(prior + 'decisions.csv', legacy) : null
const originalPurchases = existsSync(prior + 'orders.csv')
  ? csv(prior + 'orders.csv', orderFields)
  : null
function integer(v: string) {
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 0 || String(n) !== v) throw Error('Invalid count or charge ' + v)
  return n
}
function near(x: number, y: number, id: string, epsilon = 1e-7) {
  if (!(Math.abs(x - y) <= epsilon)) throw Error(id + ' mismatch ' + x + ' vs ' + y)
}
function counters() {
  return { push: 0, email: 0, sms: 0 }
}
function empty(): ObjectiveTotal {
  return {
    n: 0,
    gross: 0,
    refund: 0,
    channel: 0,
    subsidy: 0,
    orders: 0,
    organic: 0,
    net: 0,
    repeat: 0,
    organicRepeat: 0,
    late: 0,
    reached: 0,
    allowed: counters(),
    out: counters(),
    sent: counters(),
    delivered: counters(),
    actions: { menu: 0, member: 0, cart: 0, gift: 0, no_action: 0 },
  }
}
const scalars = [
  'n',
  'gross',
  'refund',
  'channel',
  'subsidy',
  'orders',
  'organic',
  'net',
  'repeat',
  'organicRepeat',
  'late',
  'reached',
] as const
function add(g: ObjectiveTotal, t: ObjectiveTotal) {
  for (const k of scalars) g[k] += t[k]
  for (const c of channels) {
    g.allowed[c] += t.allowed[c]
    g.out[c] += t.out[c]
    g.sent[c] += t.sent[c]
    g.delivered[c] += t.delivered[c]
  }
  for (const a of actions) g.actions[a] += t.actions[a]
}
function moment() {
  return { n: 0, sum: 0, squares: 0 }
}
type Moment = ReturnType<typeof moment>
function observe(m: Moment, x: number) {
  m.n++
  m.sum += x
  m.squares += x * x
}
function variance(m: Moment) {
  return (m.squares - (m.sum * m.sum) / m.n) / (m.n - 1) / m.n
}
function comparisons() {
  return { ai: moment(), rules: moment() }
}
function curve() {
  return cuts.map(() => ({
    long: empty(),
    ai: empty(),
    rules: empty(),
    none: empty(),
    differences: comparisons(),
  }))
}
const overall = curve(),
  stages = new Map<string, ReturnType<typeof curve>>()
const validation = comparisons(),
  assigned = { ai: moment(), long: moment(), rules: moment() }
const migrations = new Map<string, number>()
const original = JSON.parse(readFileSync('docs/coffeebar-lifetime-audit.json', 'utf8'))
const split = randomGroups(count, 3, original.study.split)
const snap = JSON.parse(readFileSync(dir + 'snapshots.json', 'utf8'))
const audit = { ai: Array(weeks).fill(0), long: Array(weeks).fill(0) }
assert.equal(original.study.seed, report.config.seed)
assert.equal(original.study.n, count)
assert.equal(original.study.split, 278901)
assert.equal(report.config.decay, snap.weights.decay)
assert.equal(report.config.exitCents, snap.weights.exitCents)
assert.equal(report.config.fatigueCents, snap.weights.fatigueCents)
let order = purchases.next(),
  refunds = 0,
  redemptions = 0
assert.equal(report.config.n, count)
assert.equal(report.config.weeks, weeks)
assert.equal(report.config.seed, 49172026)
for (let i = 1; i <= count; i++) {
  const key = 'CB90-' + String(i).padStart(6, '0')
  const first = visits.next()
  assert.ok(first, key)
  const entry = first[5],
    group = arms[split[i - 1] + 1]
  const ledger = fourWay.next()
  assert.ok(ledger, key)
  assert.equal(ledger[0], key)
  assert.equal(ledger[1], entry, key)
  assert.equal(ledger[2], group, key)
  for (let j = 0; j < 3; j++) assert.equal(ledger[3 + j], first[6 + j], key)
  const r = roster?.next(),
    control = paired?.next()
  if (roster) {
    assert.ok(r, key)
    assert.equal(r[2], key)
    assert.equal(r[3], group, key)
    assert.equal(r[5], entry, key)
    for (let j = 0; j < 3; j++) assert.equal(r[7 + j], first[6 + j], key)
  }
  if (paired) {
    assert.ok(control, key)
    assert.equal(control[0], key)
    assert.equal(control[1], entry, key)
  }
  if (!stages.has(entry)) stages.set(entry, curve())
  const sub = stages.get(entry)!
  const longNet: number[] = []
  const natural = new Map<string, number>()
  let startProgress = -1,
    startDays = -1,
    firstOld = ''
  for (const arm of arms) {
    const t = empty()
    t.n = 1
    for (const [j, c] of channels.entries()) {
      assert.ok(first[6 + j] === '0' || first[6 + j] === '1', key)
      t.allowed[c] = +first[6 + j]
    }
    const seen = new Set<string>()
    let pressure = 0,
      previousDay = -1,
      next = 0,
      last = -1,
      progress = 0
    // Settle all boundaries at or before the next event. An event exactly
    // at D30 therefore belongs to the fourth segment, never the third.
    function before(day: number) {
      while (next < cuts.length && cuts[next] <= day) {
        t.net = t.gross - t.refund - t.channel - t.subsidy
        t.repeat = Number(t.orders > 0)
        t.organicRepeat = Number(t.organic > 0)
        for (const view of [overall[next], sub[next]]) {
          add(view[arm], t)
          if (arm === 'ai' || arm === 'rules') observe(view.differences[arm], longNet[next] - t.net)
        }
        if (next === 0 || next === 4) {
          assert.equal(
            String(t.net),
            ledger![(next === 0 ? 10 : 6) + arms.indexOf(arm)],
            key + ' ' + arm + ' D' + cuts[next],
          )
        }
        if (arm === 'long') longNet.push(t.net)
        else if (control && (next === 0 || next === 4)) {
          const offset = arm === 'ai' ? 0 : arm === 'rules' ? 1 : 2
          assert.equal(
            t.net,
            +control[(next === 0 ? 5 : 2) + offset],
            key + ' ' + arm + ' D' + cuts[next],
          )
        }
        next++
      }
    }
    for (let k = 0; k < weeks; k++) {
      const id = key + '_' + arm + '_' + k,
        day = k * 7
      before(day)
      const d: string[] | undefined = arm === 'long' && !k ? first : visits.next()
      assert.ok(d, id)
      assert.equal(d[0], id)
      assert.equal(d[1], key, id)
      assert.equal(d[2], arm, id)
      assert.equal(d[3], String(day), id)
      const model =
        arm === 'ai' ? snap.old.models[k].id : arm === 'long' ? snap.current.models[k].id : arm
      assert.equal(d[4], model, id)
      if (!k) {
        assert.equal(d[5], entry, id)
        if (arm === 'long') {
          startDays = integer(d[11])
          startProgress = integer(d[10])
          firstOld = d[22]
        }
        if (arm === 'ai') assert.equal(d[12], firstOld, id)
        progress = startProgress
        last = -startDays
      }
      assert.equal(integer(d[10]), progress, id)
      assert.equal(integer(d[11]), day - last, id)
      for (const [j, c] of channels.entries())
        assert.equal(integer(d[j + 6]), t.allowed[c] - t.out[c], id)
      if (group === arm && originalVisits) {
        const old = originalVisits.next()
        assert.ok(old, id)
        assert.equal(old[0], key + '_' + k, id)
        for (let j = 1; j < old.length; j++) assert.equal(d[j], old[j], id + ' col ' + j)
      }
      const action = d[12] as keyof typeof route
      assert.ok(Object.hasOwn(route, action), id)
      const c = route[action],
        delivered = integer(d[14])
      const rule: string =
        +d[9] && +d[6]
          ? 'cart'
          : day - last >= 21 && +d[8]
            ? 'gift'
            : progress >= 85 && +d[7]
              ? 'member'
              : +d[6]
                ? 'menu'
                : 'no_action'
      assert.equal(d[21], rule, id)
      if (arm === 'rules') assert.equal(action, rule, id)
      if (arm === 'none') assert.equal(action, 'no_action', id)
      if (action === 'cart') assert.equal(d[9], '1', id)
      assert.equal(d[13], c ? '1' : '0', id)
      assert.equal(integer(d[15]), c ? prices[c] : 0, id)
      assert.ok(delivered <= Number(!!c), id)
      t.actions[action]++
      if (c) {
        assert.equal(t.allowed[c] - t.out[c], 1, id)
        t.sent[c]++
        t.delivered[c] += delivered
        t.channel += prices[c]
        if (delivered) t.reached = 1
      }
      if (d[16]) {
        assert.ok(c && d[16] === c && delivered === 1, id)
        t.out[c]++
      }
      if (arm === 'long') {
        const old = d[22]
        assert.ok(Object.hasOwn(route, old), id)
        const move = old + '>' + action
        migrations.set(move, 1 + (migrations.get(move) ?? 0))
        const [burden, short, future, fatigue, risk, exit, total] = d.slice(23).map(Number)
        assert.ok(burden >= 0 && fatigue >= 0 && risk >= 0 && risk <= 1 && exit >= 0, id)
        near(burden, pressure, id)
        near(fatigue, c ? pressure * report.config.fatigueCents : 0, id)
        near(exit, risk * report.config.exitCents, id)
        near(total, short + future - fatigue - exit, id)
        if (c) assert.ok(total > 0, id)
        else assert.ok(total === 0 && short === 0 && future === 0 && risk === 0, id)
        pressure = pressure * report.config.decay + delivered
      }
      let gross = 0,
        refund = 0,
        gift = 0
      while (order && order[1] === key && order[2] === arm && +order[3] < day + 7) {
        const [oid, , , date, payment, refundId, reversal, subsidy, kind] = order
        const at = integer(date),
          amount = integer(payment),
          rev = integer(reversal),
          cost = integer(subsidy)
        before(at)
        const prefix = key + '_' + arm + '_',
          token = oid.slice(prefix.length)
        assert.ok(at >= day && at < 90 && at > previousDay, oid)
        previousDay = at
        assert.ok(oid.startsWith(prefix) && !seen.has(token), oid)
        seen.add(token)
        assert.ok(amount > 0 && (!rev || rev === amount), oid)
        assert.equal(refundId, rev ? 'RF_' + oid : '', oid)
        if (kind === 'new') assert.equal(token, 'M' + (k + 1), oid)
        else {
          assert.equal(token[0], 'N', oid)
          const planned = integer(token.slice(1))
          if (kind === 'natural') assert.equal(at, planned, oid)
          else assert.ok(kind === 'advance' && planned >= day + 3 && planned < day + 14, oid)
          const ticket = rev ? -amount : amount
          assert.equal(natural.get(token) ?? ticket, ticket, oid)
          natural.set(token, ticket)
        }
        if (kind !== 'natural') assert.ok(at < day + 3 && delivered, oid)
        if (cost)
          assert.ok(delivered && action === 'gift' && at < day + 3 && !rev && cost === 900 && !gift, oid)
        if (group === arm && originalPurchases) {
          const old = originalPurchases.next()
          assert.ok(old, oid)
          assert.equal(old[0], key + '_' + token, oid)
          for (let j = 1; j < old.length; j++) if (j !== 5) assert.equal(old[j], order[j], oid)
        }
        t.gross += amount
        t.refund += rev
        t.subsidy += cost
        if (rev) refunds++
        else {
          t.orders++
          if (cost) redemptions++
          else t.organic++
          if (at >= 60) t.late = 1
          progress = (progress + 13) % 100
          last = at
        }
        if (at < day + 3) {
          gross += amount
          refund += rev
          gift += cost
        }
        order = purchases.next()
      }
      assert.equal(integer(d[17]), gross, id)
      assert.equal(integer(d[18]), refund, id)
      assert.equal(integer(d[19]), gift, id)
      if (group === 'ai' && (arm === 'ai' || arm === 'long'))
        audit[arm][k] += gross - refund - gift - (c ? prices[c] : 0)
    }
    before(90)
    if (arm === 'none') {
      for (const token of natural.keys())
        if (+token.slice(1) < 90) assert.ok(seen.has(token), key + ' ' + token)
    } else {
      if (group === 'ai' && arm !== 'rules') observe(assigned[arm], t.net)
      if (group === 'rules' && arm === 'rules') observe(assigned.rules, t.net)
      if (group !== 'ai' && arm !== 'long') observe(validation[arm], longNet[4] - t.net)
    }
  }
}

assert.ok(!order, 'Unmatched purchases')
const orders = purchases.end()
assert.equal(visits.end(), count * arms.length * weeks)
assert.equal(fourWay.end(), count)
if (roster) assert.equal(roster.end(), count)
if (paired) assert.equal(paired.end(), count)
assert.deepEqual(audit.ai, snap.old.audit)
assert.deepEqual(audit.long, snap.current.audit)
if (originalVisits) assert.equal(originalVisits.end(), count * weeks)
if (originalPurchases) assert.equal(originalPurchases.end(), 550613)

// Estimate independently from the first two raw moments. A two-comparison
// 95% family has critical z approx. 2.2414, with negligible t correction here.
function verify(span: Span, m: Moment, id: string) {
  near(span.delta, m.sum / m.n, id)
  near(span.low + span.high, 2 * span.delta, id)
  near(span.high - span.delta, 2.241403 * Math.sqrt(variance(m)), id, 0.01)
}
function checkView(view: ObjectiveView, data: ReturnType<typeof curve>) {
  assert.deepEqual(
    view.points.map((p) => p.day),
    cuts,
  )
  for (const [i, p] of view.points.entries()) {
    const row = data[i]
    for (const arm of arms)
      assert.deepEqual(row[arm], p.groups[arm], view.stage + ' ' + arm + ' D' + p.day)
    for (const ref of refs)
      verify(p.vs[ref], row.differences[ref], view.stage + ' ' + ref + ' D' + p.day)
  }
  const end = data.at(-1)!
  for (const ref of refs) {
    const guard = view.guards[ref]
    for (const c of channels)
      near(
        guard[c].delta,
        (end.long.out[c] - end[ref].out[c]) / end.long.allowed[c],
        view.stage + ' ' + ref + ' ' + c,
      )
    near(
      guard.late.delta,
      (end.long.late - end[ref].late) / end.long.n,
      view.stage + ' ' + ref + ' late',
    )
  }
}
function checkOriginal(entry: string, data: ReturnType<typeof curve>) {
  const record = original.replay[entry]
  assert.equal(data[0].long.n, record.n)
  for (const [j, arm] of (['ai', 'rules', 'none'] as const).entries()) {
    assert.equal(data[0][arm].net, record.early[j], entry + ' ' + arm + ' D3')
    assert.equal(data[4][arm].net, record.net[j], entry + ' ' + arm + ' D90')
    assert.equal(data[4][arm].late, record.late[j], entry + ' ' + arm + ' late')
    assert.equal(
      channels.reduce((n, c) => n + data[4][arm].delivered[c], 0),
      record.contacts[j],
      entry + ' ' + arm + ' reached',
    )
  }
}
checkOriginal('全部会员', overall)
for (const [entry, data] of stages) checkOriginal(entry, data)
checkView(report.overall, overall)
assert.deepEqual(report.stages.map((s) => s.stage).sort(), [...stages.keys()].sort())
for (const view of report.stages) checkView(view, stages.get(view.stage)!)
assert.equal(report.validation.n, 66_666)
for (const ref of refs) {
  assert.equal(validation[ref].n, report.validation.n)
  verify(report.validation.vs[ref], validation[ref], 'Out of training ' + ref)
}
assert.equal(report.assigned.nA, 33_334)
assert.equal(report.assigned.nB, 33_333)
for (const arm of ['long', 'ai', 'rules'] as const) {
  const m = assigned[arm]
  assert.equal(m.n, arm === 'rules' ? report.assigned.nB : report.assigned.nA)
  near(report.assigned[arm], m.sum / m.n, arm)
  if (arm !== 'rules') {
    const v = arm === 'long' ? report.assigned.longVsRules : report.assigned.aiVsRules
    const b = assigned.rules
    near(v.delta, m.sum / m.n - b.sum / b.n, arm + ' assigned delta')
    near(v.high - v.delta, 1.959964 * Math.sqrt(variance(m) + variance(b)), arm + ' assigned CI', 0.02)
  }
}
for (const { from, to, n } of report.migration) {
  const key = from + '>' + to
  assert.equal(migrations.get(key) ?? 0, n, key)
  migrations.delete(key)
}
assert.equal(migrations.size, 0)
console.log('CoffeeBar same-member audit passed', {
  members: count,
  decisions: count * arms.length * weeks,
  orders,
  refunds,
  redemptions,
  originalD3AndD90: paired ? count * 3 * 2 : 0,
  originalGroups: (stages.size + 1) * 3,
  originalVisits: originalVisits ? count * weeks : 0,
  readings: (stages.size + 1) * cuts.length * arms.length,
  centsPerMember: Object.fromEntries(arms.map((a) => [a, overall.at(-1)![a].net / count])),
})
