// Run with node scripts/run.mjs tsx scripts/check-lifetime.ts from the repository root.
// Independent of the simulation and tracking code. Only the randomized path is
// observed here; neither paired replays nor model predictions enter the sums.
import assert from 'node:assert/strict'
import { createReadStream, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { randomGroups } from '../lib/evaluation'
import {
  arms,
  channels,
  cuts,
  periodHeader,
  rosterHeader,
  type Reading,
  type TrackerMeta,
  type TrackingReport,
} from '../lib/member-contract'

const dir = '.data/coffeebar/lifetime/'
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const decisionHeader =
  'decision_id,player_key,arm,week_start_day,model,stage,push,email,sms,cart,progress,inactive_days,action,sent,delivered,channel_cents,withdrawal,gross72_cents,refund72_cents,gift72_cents,draw_seed,rule_on_same_inputs'
const orderHeader = 'order_id,player_key,arm,day,gross_cents,refund_id,refund_cents,gift_cents,origin'

// The synthetic files use plain, unquoted fields sorted by anonymous key.
// Merge the streams, retaining only one member's week-by-week events.
async function* csv(file: string, header: string) {
  const src = createInterface({ input: createReadStream(dir + file + '.csv'), crlfDelay: Infinity })
  const width = header.split(',').length
  let n = 0
  for await (const line of src) {
    if (!n++) {
      assert.equal(line, header, file)
      continue
    }
    const cells = line.split(',')
    if (cells.length !== width) throw Error(file + ' line ' + n + ' has the wrong number of fields')
    yield cells
  }
  assert.ok(n > 1, file)
}
function integer(v: string) {
  const n = Number(v)
  assert.ok(n >= 0 && Number.isSafeInteger(n) && v === String(n), 'Invalid number ' + v)
  return n
}
const route: Record<string, number> = { menu: 0, cart: 0, member: 1, gift: 2, no_action: -1 }
const price = [1, 2, 6]
const money = () => ({ gross: 0, refund: 0, channel: 0, subsidy: 0, orders: 0, organic: 0 })
const fields = Object.keys(money()) as (keyof ReturnType<typeof money>)[]
const piece = () => ({ ...money(), sent: [0, 0, 0], delivered: [0, 0, 0], out: ['', '', ''] })
const zero = () => ({ push: 0, email: 0, sms: 0 })
function summary() {
  const row: Reading = {
    ...money(),
    enrolled: 0,
    due: 0,
    n: 0,
    prior: 0,
    payers: 0,
    repeat: 0,
    organicRepeat: 0,
    late: 0,
    reached: 0,
    authMissing: zero(),
    allowed: zero(),
    sent: zero(),
    delivered: zero(),
    out: zero(),
    p90: 0,
    net: 0,
    sumSquares: 0,
  }
  return { row, frequencies: [] as number[] }
}
const stage = () => cuts.map(() => ({ ai: summary(), rules: summary(), none: summary() }))
const segment = (day: number) => cuts.findIndex((cut) => day < cut)

async function check() {
  const meta: TrackerMeta = json(dir + 'meta.json')
  const report: TrackingReport = json('docs/coffeebar-lifetime.json')
  const audit = json('docs/coffeebar-lifetime-audit.json')
  const snapshots = json(dir + 'snapshots.json')
  assert.equal(meta.n, 100000)
  assert.equal(meta.source, 'simulation')
  assert.deepEqual(report.meta, meta)
  assert.equal(report.verified, true)
  assert.deepEqual(report.issues, [])
  const assigned = randomGroups(meta.n, 3, meta.seed)
  const roster = csv('roster', rosterHeader),
    decisions = csv('decisions', decisionHeader),
    orders = csv('orders', orderHeader)
  const periods = cuts.map((d) => csv('period-' + d, periodHeader))
  const ledger = cuts.map(money)
  const overall = stage(),
    byStage = new Map<string, ReturnType<typeof stage>>()
  const weekly = Array<number>(13).fill(0)
  let members = 0,
    orderCount = 0,
    refundCount = 0,
    delivered = 0,
    sends = 0,
    withdrawals = 0,
    gifts = 0
  let order = await orders.next()
  for await (const [experiment, revision, key, group, t0, entry, prior, ...initial] of roster) {
    const arm = arms[assigned[members++]]
    assert.equal(key, 'CB90-' + String(members).padStart(6, '0'))
    assert.equal(group, arm, key)
    assert.equal(experiment, meta.id)
    assert.equal(revision, String(meta.revision))
    assert.equal(prior, '1')
    assert.ok(initial.every((x) => x === '0' || x === '1'))
    if (!byStage.has(entry)) byStage.set(entry, stage())
    const parts = cuts.map(piece)
    const recent = weekly.map(() => ({ paid: 0, refund: 0, gift: 0, response: false }))
    const ids = new Set<string>()
    let previous = -1
    while (!order.done && order.value[1] === key) {
      const [id, , , date, paid, refundId, refund, gift, origin] = order.value
      const day = integer(date),
        amount = integer(paid),
        reversal = integer(refund),
        subsidy = integer(gift)
      assert.equal(order.value[2], arm, id)
      assert.ok(day > previous && day < 90, id)
      previous = day
      // Uniqueness of the member-specific IDs plus the exact RF_ prefix also
      // establishes global uniqueness of the refund IDs.
      assert.ok(id.startsWith(key + '_') && !ids.has(id), id)
      ids.add(id)
      assert.equal(refundId, reversal ? 'RF_' + id : '', id)
      assert.ok(amount > 0 && (!reversal || reversal === amount), id)
      assert.ok(!subsidy || (!reversal && subsidy === 900 && day % 7 < 3), id)
      orderCount++
      if (reversal) refundCount++
      if (subsidy) gifts++
      const part = parts[segment(day)]
      part.gross += amount
      part.refund += reversal
      part.subsidy += subsidy
      if (amount > reversal) {
        part.orders++
        if (!subsidy) part.organic++
      }
      const reward = recent[Math.floor(day / 7)]
      if (day % 7 < 3) {
        reward.paid += amount
        reward.refund += reversal
        reward.gift += subsidy
        if (origin !== 'natural') reward.response = true
      } else assert.equal(origin, 'natural', id)
      order = await orders.next()
    }
    const allowed = initial.slice()
    for (let w = 0; w < weekly.length; w++) {
      const d = (await decisions.next()).value
      const id = key + '_' + w,
        day = 7 * w
      assert.ok(d, id)
      assert.equal(d[0], id)
      assert.equal(d[1], key, id)
      assert.equal(d[2], arm, id)
      assert.equal(d[3], String(day), id)
      assert.equal(d[4], arm === 'ai' ? snapshots.models[w].id : arm, id)
      if (!w) assert.equal(d[5], entry, id)
      for (let i = 0; i < 3; i++) assert.equal(d[6 + i], allowed[i], id)
      const action = d[12],
        c = route[action],
        sent = integer(d[13]),
        arrived = integer(d[14]),
        bill = integer(d[15]),
        out = d[16]
      assert.ok(Object.hasOwn(route, action), id)
      if (arm === 'none') assert.equal(action, 'no_action', id)
      if (arm === 'rules') assert.equal(action, d[21], id)
      if (action === 'cart') assert.equal(d[9], '1', id)
      assert.equal(sent, Number(c >= 0), id)
      assert.ok(arrived <= sent, id)
      assert.equal(bill, sent ? price[c] : 0, id)
      const part = parts[segment(day)]
      if (sent) {
        assert.equal(allowed[c], '1', id)
        part.sent[c]++
        part.delivered[c] += arrived
        part.channel += bill
        sends++
        delivered += arrived
      }
      if (out) {
        assert.equal(arrived, 1, id)
        assert.equal(out, channels[c], id)
        allowed[c] = '0'
        // Synthetic withdrawals occur at 19:12 UTC on the dispatch day.
        part.out[c] = new Date(Date.parse(t0) + day * 86400000 + 69120000).toISOString()
        withdrawals++
      }
      const reward = recent[w]
      assert.equal(integer(d[17]), reward.paid, id)
      assert.equal(integer(d[18]), reward.refund, id)
      assert.equal(integer(d[19]), reward.gift, id)
      if (reward.gift) assert.ok(arrived && action === 'gift' && reward.gift === 900, id)
      if (reward.response) assert.equal(arrived, 1, id)
      if (arm === 'ai') weekly[w] += reward.paid - reward.refund - reward.gift - bill
    }
    const total = piece()
    for (const [i, cut] of cuts.entries()) {
      const p = parts[i]
      const want = [
        experiment,
        revision,
        key,
        cut,
        p.gross,
        p.refund,
        p.channel,
        p.subsidy,
        p.orders,
        p.organic,
        ...p.sent,
        ...p.delivered,
        ...p.out,
        1,
      ]
      assert.equal((await periods[i].next()).value?.join(','), want.join(','), key + ' D' + cut)
      for (const k of fields) {
        ledger[i][k] += p[k]
        total[k] += p[k]
      }
      for (let c = 0; c < 3; c++) {
        total.sent[c] += p.sent[c]
        total.delivered[c] += p.delivered[c]
        total.out[c] ||= p.out[c]
      }
      const net = total.gross - total.refund - total.subsidy - total.channel
      const n = total.delivered.reduce((a, b) => a + b, 0)
      for (const { row: r, frequencies } of [overall[i][arm], byStage.get(entry)![i][arm]]) {
        for (const k of fields) r[k] += total[k]
        for (const [j, c] of channels.entries()) {
          r.allowed[c] += Number(initial[j])
          r.sent[c] += total.sent[j]
          r.delivered[c] += total.delivered[j]
          if (total.out[j]) r.out[c]++
        }
        r.n++
        r.due++
        r.enrolled++
        r.prior++
        if (total.orders) {
          r.payers++
          r.repeat++
        }
        if (total.organic) r.organicRepeat++
        if (cut === 90 && p.orders) r.late++
        if (n) r.reached++
        frequencies.push(n)
        r.net += net
        r.sumSquares += net * net
      }
    }
  }
  assert.equal(members, meta.n)
  assert.ok(order.done, 'Unmatched orders')
  for (const it of [decisions, ...periods]) assert.ok((await it.next()).done, 'Extra rows')
  assert.deepEqual(weekly, snapshots.audit)
  assert.equal(orderCount, audit.orderCount)
  assert.equal(refundCount, audit.refundCount)
  cuts.forEach((d, i) => assert.deepEqual(ledger[i], meta.ledger[d]))
  assert.deepEqual(report.stages.map((v) => v.stage).sort(), [...byStage.keys()].sort())
  for (const v of [report.overall, ...report.stages]) {
    const data = v === report.overall ? overall : byStage.get(v.stage)!
    assert.deepEqual(
      v.points.map((p) => p.day),
      cuts,
    )
    v.points.forEach((p, i) => {
      assert.equal(p.status, '完整')
      for (const a of arms) {
        const { row, frequencies } = data[i][a]
        row.p90 = frequencies.sort((x, y) => x - y)[Math.ceil(0.9 * row.n) - 1]
        assert.deepEqual(p.groups[a], row, v.stage + ' ' + a + ' D' + p.day)
      }
      const ai = data[i].ai.row
      for (const a of ['rules', 'none'] as const) {
        const ref = data[i][a].row
        assert.equal(p.vs[a]!.delta, ai.net / ai.n - ref.net / ref.n)
      }
    })
    const {
      ai: { row: a },
      rules: { row: b },
    } = data[4]
    for (const g of v.guards) {
      const c = g.id
      const delta =
        c === 'late' ? a.late / a.n - b.late / b.n : a.out[c] / a.allowed[c] - b.out[c] / b.allowed[c]
      assert.equal(g.interval!.delta, delta)
    }
  }
  console.log('Reconciled all assigned-arm records and cumulative readings', {
    members,
    decisions: members * weekly.length,
    orders: orderCount,
    refunds: refundCount,
    gifts,
    sends,
    delivered,
    withdrawals,
    periodRows: members * cuts.length,
    readings: (1 + byStage.size) * cuts.length * arms.length,
  })
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
