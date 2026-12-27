import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arms, cuts, type Arm, type Cut, type TrackerInput } from '../lib/member-contract'
import { trackingExample, trackMembers } from '../lib/member-tracking'

type Row = Record<string, string>
function edit(text: string, update: (r: Row, i: number) => void) {
  const [header, ...data] = text.split('\n')
  const names = header.split(',')
  return [
    header,
    ...data.map((line, i) => {
      const cells = line.split(',')
      const row: Row = Object.fromEntries(names.map((k, j) => [k, cells[j]]))
      update(row, i)
      return names.map((k) => row[k]).join(',')
    }),
  ].join('\n')
}

// Matched distributions, independently randomized people. The same payment
// moves from day eight into day two in A. Derive ledger totals from each file.
function fixture(
  row: (r: Row, arm: Arm, within: number, cut: Cut) => void = () => {},
  profile: (r: Row, arm: Arm, within: number) => void = () => {},
): TrackerInput {
  const input = trackingExample()
  const counter = { ai: 0, rules: 0, none: 0 }
  const members: { arm: Arm; within: number }[] = []
  input.roster = edit(input.roster, (r) => {
    const arm = r.arm as Arm,
      within = counter[arm]++
    members.push({ arm, within })
    profile(r, arm, within)
  })
  input.periods = input.periods.map((file, j) => {
    const cut = cuts[j]
    const bill = { gross: 0, refund: 0, subsidy: 0, channel: 0, orders: 0, organic: 0 }
    input.meta.ledger[cut] = bill
    return edit(file, (r, i) => {
      const { arm, within } = members[i]
      r.channel = r.push_sent = r.push_delivered = '0'
      const order = (arm === 'ai' ? 3 : 30) === cut
      r.gross = order ? String(2000 + 100 * within) : '0'
      r.organic = r.orders = order ? '1' : '0'
      row(r, arm, within, cut)
      for (const key of Object.keys(bill) as (keyof typeof bill)[]) bill[key] += Number(r[key])
    })
  })
  return input
}

test('reordered five-file and member imports reproduce all curves without exporting IDs', () => {
  const input = trackingExample()
  const original = trackMembers(input)
  assert.deepEqual(
    original.overall.points.map((p) => p.day),
    cuts,
  )
  assert.equal(original.stages.length, 2)
  assert.equal(original.verified, true)
  assert.equal(original.readyAt, '2026-04-08T00:00:00.000Z')
  assert.doesNotMatch(JSON.stringify(original), /DEMO\d/)
  const permute = (s: string) => {
    const [header, ...rest] = s.split('\n')
    return (
      '\uFEFF' +
      [header, ...rest.reverse()].map((line) => line.split(',').reverse().join(',')).join('\r\n') +
      '\r\n\r\n'
    )
  }
  input.roster = permute(input.roster)
  input.periods = input.periods.reverse().map(permute)
  assert.deepEqual(trackMembers(input), original)
  for (const [i, point] of original.overall.points.entries()) {
    assert.equal(point.status, '完整')
    for (const arm of arms) {
      assert.equal(point.groups[arm].n, 10)
      for (const k of [
        'enrolled',
        'n',
        'orders',
        'repeat',
        'organicRepeat',
        'net',
        'sumSquares',
        'reached',
      ] as const) {
        const sum = original.stages.reduce((s, v) => s + v.points[i].groups[arm][k], 0)
        assert.equal(sum, point.groups[arm][k])
      }
    }
  }
  assert.ok(original.overall.points[4].vs.rules)
  assert.ok(original.overall.points[4].vs.none)
})

test('a purchase merely brought forward washes out by day 30; a redeemed gift makes it a day-90 loss', () => {
  const moved = trackMembers(fixture())
  const [d3, , d30, , d90] = moved.overall.points
  assert.equal(d3.groups.ai.net / 10, 2450)
  assert.equal(d3.groups.rules.net, 0)
  assert.equal(d3.vs.rules, null) // constant control group
  assert.equal(d30.vs.rules!.delta, 0)
  assert.equal(d90.vs.rules!.delta, 0)
  assert.equal(moved.verdict, '暂不扩大')
  const gift = trackMembers(
    fixture((r, arm, _, d) => {
      if (arm === 'ai' && d === 3) {
        r.subsidy = '900'
        r.organic = '0'
      }
    }),
  )
  const end = gift.overall.points[4]
  assert.equal(end.groups.ai.organicRepeat, 0)
  assert.equal(end.groups.ai.repeat, 10)
  assert.equal(end.vs.rules!.delta, -900)
  assert.ok(end.vs.rules!.high < 0)
  assert.equal(gift.verdict, '建议回退')
})

test('one cumulative observation per member includes multiple orders, failed sends, nonbuyers and late first purchases', () => {
  const input = fixture(
    (r, arm, i, d) => {
      if (arm !== 'ai') return
      if (d === 3) {
        r.push_delivered = String(i)
        r.push_sent = String(i + 1)
        r.channel = '7'
        if (i < 2) {
          r.refund = r.gross
          r.orders = r.organic = '0'
        }
        if (i === 2) r.orders = '2'
      }
      if (d === 90 && (i === 0 || i === 2)) {
        r.gross = '500'
        r.orders = r.organic = '1'
      }
    },
    (r, arm, i) => {
      if (arm === 'ai' && i === 0) r.prior = '0'
    },
  )
  const report = trackMembers(input)
  const ai = report.overall.points[4].groups.ai
  assert.equal(ai.n, 10)
  assert.equal(ai.reached, 9)
  assert.equal(ai.p90, 8)
  assert.equal(ai.sent.push, 55)
  assert.equal(ai.delivered.push, 45)
  assert.equal(ai.payers, 9)
  assert.equal(ai.prior, 9)
  assert.equal(ai.repeat, 8)
  assert.equal(ai.organicRepeat, 8)
  assert.equal(ai.orders, 11)
  assert.equal(ai.late, 2)
  assert.equal(ai.refund, 4100)
  assert.equal(ai.net, 24500 - 4100 + 1000 - 70)
  const net = [500, 0, 2700, 2300, 2400, 2500, 2600, 2700, 2800, 2900]
  assert.equal(
    ai.sumSquares,
    net.reduce((s, x) => s + (x - 7) ** 2, 0),
  )
  assert.equal(report.overall.guards.find((g) => g.id === 'late')!.interval!.delta, 0.2)
})

test('each withdrawal uses only initially authorized members, falls on the correct side of T0+3d and never censors future orders', () => {
  const input = fixture(
    (r, arm, i, d) => {
      if (arm === 'rules' && i < 2 && d === 7) r.email_out = '2026-01-04T00:00:00Z'
    },
    (r, arm, i) => {
      if (arm === 'rules' && i > 3) r.email = '0'
    },
  )
  const result = trackMembers(input)
  const points = result.overall.points
  assert.equal(points[0].groups.rules.out.email, 0)
  assert.equal(points[1].groups.rules.out.email, 2)
  assert.equal(points[4].groups.rules.allowed.email, 4)
  assert.equal(points[4].groups.rules.repeat, 10)
  assert.equal(result.overall.guards.find((g) => g.id === 'email')!.interval!.delta, -0.5)
  const early = input.periods[1].replace('2026-01-04T00:00:00Z', '2026-01-03T23:59:59.999Z')
  assert.throws(() => trackMembers({ ...input, periods: [early] }), /首次撤权/)
  const duplicate = fixture((r, arm, i, d) => {
    if (arm === 'ai' && !i && d <= 7)
      r.sms_out = d === 3 ? '2026-01-01T00:00:00Z' : '2026-01-04T00:00:00Z'
  })
  assert.throws(() => trackMembers(duplicate), /撤权记录重复/)
})

test('missing permission differs from denied, sends to protected members block assessment', () => {
  const missing = trackMembers(
    fixture(undefined, (r, arm, i) => {
      if (arm === 'ai' && !i) r.email = ''
    }),
  )
  assert.equal(missing.overall.points[4].groups.ai.authMissing.email, 1)
  assert.equal(missing.overall.guards.find((g) => g.id === 'email')!.interval, null)
  assert.equal(missing.verdict, '数据待核对')
  const denied = trackMembers(
    fixture(undefined, (r) => {
      r.email = '0'
    }),
  )
  assert.equal(denied.overall.points[4].groups.ai.authMissing.email, 0)
  assert.equal(denied.overall.guards.find((g) => g.id === 'email')!.interval, null)
  assert.equal(denied.verdict, '暂不扩大')
  const unsafe = trackMembers(
    fixture((r, arm, i, d) => {
      if (!i && d === 3 && arm === 'ai') r.email_out = '2026-01-03T00:00:00Z'
      if (!i && d === 7) r.email_sent = '1'
    }),
  )
  assert.equal(unsafe.verdict, '数据待核对')
  assert.match(unsafe.issues.join(' '), /撤权后/)
  assert.match(unsafe.issues.join(' '), /跨组污染/)
})

test('unknown, pending, not yet due and verified zero results stay distinct; grace counts from last T0', () => {
  const input = fixture()
  input.periods = input.periods.slice(0, 1)
  input.meta.ledger = { 3: input.meta.ledger[3] }
  const short = trackMembers(input)
  assert.equal(short.overall.points[0].groups.none.net, 0)
  assert.deepEqual(
    short.overall.points.map((p) => p.status),
    ['完整', '未采集', '未采集', '未采集', '未采集'],
  )
  const pending = fixture((r, arm, i, d) => {
    if (arm === 'ai' && !i && d === 30) {
      r.complete = '0'
      r.gross = r.orders = r.push_delivered = ''
    }
  })
  const result = trackMembers(pending)
  assert.equal(result.overall.points[2].status, '待补数据')
  assert.equal(result.overall.points[4].groups.ai.n, 9)
  assert.equal(result.overall.points[4].groups.ai.enrolled, 10)
  assert.equal(result.overall.points[4].vs.rules, null)
  const early = fixture(undefined, (r, arm, i) => {
    if (arm === 'ai' && !i) r.t0 = '2026-01-02T00:00:00Z'
  })
  early.meta.asOf = '2026-04-01T23:59:59.999Z'
  const report = trackMembers(early)
  assert.equal(report.overall.points[4].status, '观察中')
  assert.equal(report.overall.points[4].groups.ai.due, 9)
  assert.equal(report.readyAt, '2026-04-09T00:00:00.000Z')
  early.meta.asOf = '2026-04-02T00:00:00.000Z'
  const grace = trackMembers(early)
  assert.equal(grace.overall.points[4].status, '完整')
  assert.equal(grace.verdict, '数据待核对')
  assert.match(grace.issues.join(' '), /宽限期/)
  early.meta.asOf = report.readyAt
  assert.equal(trackMembers(early).verdict, '暂不扩大')
})

test('a late refund revises all affected windows once and unmatched versions and ledger discrepancies cannot settle', () => {
  const input = fixture()
  const before = trackMembers(input)
  const next = fixture((r, arm, i, d) => {
    if (arm === 'rules' && !i && d === 30) r.refund = '100'
  })
  next.meta.revision++
  next.roster = next.roster.replaceAll('demo,1,', 'demo,2,')
  assert.throws(() => trackMembers(next), /修订号/)
  next.periods = next.periods.map((p) => p.replaceAll('demo,1,', 'demo,2,'))
  const after = trackMembers(next)
  assert.deepEqual(trackMembers(next), after)
  for (const [i, p] of before.overall.points.entries())
    assert.equal(after.overall.points[i].groups.rules.net - p.groups.rules.net, p.day < 30 ? 0 : -100)
  next.meta.ledger[30]!.refund = 0
  const bad = trackMembers(next)
  assert.equal(bad.verdict, '数据待核对')
  assert.equal(bad.overall.points[4].vs.rules, null)
  assert.match(bad.issues.join(' '), /对账单不符/)
  delete next.meta.ledger[30]
  assert.match(trackMembers(next).issues.join(' '), /缺少对账单/)
  input.periods.pop()
  assert.equal(trackMembers(input).overall.points[4].status, '待补数据')
})

test('workbench groups must be reproducible; unverified external assignment supports descriptive results only', () => {
  const input = fixture()
  input.meta.source = 'workbench'
  assert.equal(trackMembers(input).verified, true)
  input.meta.seed++
  assert.throws(() => trackMembers(input), /原始名单/)
  input.meta.source = 'external'
  const report = trackMembers(input)
  assert.equal(report.verified, false)
  assert.equal(report.verdict, '仅描述')
  for (const v of [report.overall, ...report.stages]) {
    assert.ok(v.points.every((p) => p.status === '完整' && !p.vs.rules && !p.vs.none))
    assert.ok(v.guards.every((g) => g.interval === null))
  }
})

test('expansion requires a strict primary gain and four simultaneous safety intervals; red lines take priority', () => {
  const gain = fixture((r, arm, _, d) => {
    if (arm === 'ai' && d === 3) r.gross = String(Number(r.gross) + 1400)
    if (arm === 'none' && d === 30) r.gross = String(Number(r.gross) + 2000)
  })
  const uncertain = trackMembers(gain)
  assert.equal(uncertain.verdict, '暂不扩大')
  const guard = uncertain.overall.guards.find((g) => g.id === 'sms')!
  assert.equal(guard.state, '证据不足')
  // Zero events in each arm of ten. Wilson endpoint at 98.75%, never zero.
  const z = 2.497705474412374
  assert.ok(Math.abs(guard.interval!.high - (z * z) / (10 + z * z)) < 1e-10)
  gain.meta.minLate = -1
  gain.meta.maxOptout = 1
  const approved = trackMembers(gain)
  assert.equal(approved.verdict, '可分批扩大')
  const end = approved.overall.points[4]
  assert.equal(end.vs.none!.delta, -600)
  gain.meta.minGain = end.vs.rules!.low
  assert.equal(trackMembers(gain).verdict, '暂不扩大')
  gain.meta.safe = false
  gain.periods = []
  assert.equal(trackMembers(gain).verdict, '建议回退')
  const harm = trackMembers(
    fixture((r, arm, _, d) => {
      if (arm === 'ai' && d === 3) {
        r.gross = '8000'
        r.sms_out = '2026-01-02T00:00:00Z'
      }
    }),
  )
  assert.equal(harm.overall.guards.find((g) => g.id === 'sms')!.state, '越界')
  assert.equal(harm.verdict, '建议回退')
})

test('strict row validation rejects missing and duplicate members, illegal financial values, malformed dates and mixed segments', () => {
  const input = trackingExample()
  const [file] = input.periods
  const [header, first, ...rest] = file.split('\n')
  for (const invalid of [
    '',
    header,
    [header, ...rest].join('\n'),
    [file, first].join('\n'),
    file.replace('DEMO001', 'UNKNOWN'),
    file.replace('demo,1,', 'wrong,1,'),
    file.replace('end_day', 'day'),
    file.replace('DEMO002,3,', 'DEMO002,7,'),
  ])
    assert.throws(() => trackMembers({ ...input, periods: [invalid] }))
  for (const value of ['', '-1', '0.4', '1e2', '9007199254740992']) {
    const invalid = edit(file, (r, i) => {
      if (!i) r.subsidy = value
    })
    assert.throws(() => trackMembers({ ...input, periods: [invalid] }), /整数/)
  }
  for (const patch of [
    { organic: '5' },
    { refund: '9999' },
    { sms_delivered: '1' },
    { complete: 'false' },
    { orders: '0' },
  ]) {
    const invalid = edit(file, (r, i) => {
      if (!i) Object.assign(r, patch)
    })
    assert.throws(() => trackMembers({ ...input, periods: [invalid] }))
  }
  for (const roster of [
    input.roster.replace('DEMO002', 'DEMO001'),
    input.roster.replace('2026-01-01', '2026-02-29'),
    input.roster.replace('2026-01-01T00:00:00Z', ''),
    input.roster.replace('首单新客', '=SUM(1)'),
  ])
    assert.throws(() => trackMembers({ ...input, roster }))
  assert.throws(() => trackMembers({ ...input, periods: [file, file] }), /分段文件重复/)
  assert.throws(() => trackMembers({ ...input, meta: { ...input.meta, n: 200001 } }), /实验定义/)
  assert.throws(() => trackMembers({ ...input, meta: { ...input.meta, minLate: -5 } }), /实验定义/)
  const quoted = input.roster.replaceAll('首单新客', '"新客, ""A"""')
  assert.ok(trackMembers({ ...input, roster: quoted }).stages.some((v) => v.stage === '新客, "A"'))
})
