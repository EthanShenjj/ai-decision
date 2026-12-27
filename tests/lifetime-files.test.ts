import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csv } from '../app/ui'
import {
  prepareTrackingBatch,
  readTrackingBatch,
  readTrackingFiles,
  registerRevision,
  restoreTemplate,
  type TrackingRevision,
} from '../app/lifetime-files'
import { diff, gains, guardDelta, lifetimeRows } from '../app/lifetime-results'
import { assignRoster, assignmentRows } from '../lib/evaluation-import'
import { trackingExample, trackMembers } from '../lib/member-tracking'
import { parseCSV } from '../lib/csv'

function revision(number: number, id = 'demo') {
  const input = trackingExample()
  input.meta.revision = number
  input.meta.id = id
  const revise = (s: string) => s.replaceAll('demo,1,', id + ',' + number + ',')
  input.roster = revise(input.roster)
  input.periods = input.periods.map(revise)
  return input
}

test('local registrations survive experiment switches and lock the original design and latest cutoff', async () => {
  const history = new Map<string, TrackingRevision>()
  const first = await prepareTrackingBatch(revision(1))
  registerRevision(history, first)
  registerRevision(history, await prepareTrackingBatch(revision(1, 'another')))
  const next = await prepareTrackingBatch(revision(2))
  const changes = {
    minGain: 0,
    minLate: -1,
    maxOptout: 1,
    graceDays: 0,
    source: 'external',
    seed: 45,
    n: 31,
    version: 'v2',
    scope: 'new',
    asOf: '2026-04-30T23:59:59.999Z',
  }
  for (const [field, value] of Object.entries(changes)) {
    const changed = structuredClone(next)
    Object.assign(changed.report.meta, { [field]: value })
    assert.throws(() => registerRevision(history, changed), new RegExp(field))
  }
  assert.equal(history.get('demo')!.meta.revision, 1)
  assert.equal(registerRevision(history, next).meta.revision, 2)
  assert.throws(() => registerRevision(history, first), /早于/)
  const newer = revision(3)
  newer.meta.asOf = '2026-05-02T00:00:00Z'
  newer.meta.safe = false
  assert.equal(registerRevision(history, await prepareTrackingBatch(newer)).verdict, '建议回退')
})

test('roster check normalizes quoted, reordered CSV and UTC stamps but rejects replacement keys, moved T0 and reassignment', async () => {
  const history = new Map<string, TrackingRevision>()
  const input = revision(1)
  input.meta.source = 'external'
  const first = await prepareTrackingBatch(input)
  registerRevision(history, first)
  const unchanged = revision(2)
  unchanged.meta.source = 'external'
  const [header, ...rows] = unchanged.roster.replaceAll('00:00:00Z', '00:00:00.000Z').split('\n')
  const roster = [header, ...rows.reverse()]
    .map((r) =>
      r
        .split(',')
        .reverse()
        .map((c) => '"' + c + '"')
        .join(','),
    )
    .join('\r\n')
  const batch = await readTrackingBatch([
    new File([JSON.stringify(unchanged.meta)], 'meta.json'),
    new File(['\ufeff' + roster], 'roster.csv'),
    ...unchanged.periods.map((s, i) => new File([s], i + '.csv')),
  ])
  assert.equal(first.rosterDigest, batch.rosterDigest)
  const report = registerRevision(history, structuredClone(batch))
  assert.doesNotMatch(JSON.stringify(report), /Digest|DEMO001/)
  assert.ok(!csv(lifetimeRows(report, report.overall)).includes(batch.rosterDigest))
  for (const edit of [
    (s: string) => s.replace('DEMO001', 'DEMO001z'),
    (s: string) => s.replace('00:00:00Z', '00:00:01Z'),
    (s: string) => s.replace(',ai,', ',rules,'),
  ]) {
    const changed = revision(3)
    changed.meta.source = 'external'
    changed.roster = edit(changed.roster)
    changed.periods = changed.periods.map(edit)
    const different = await prepareTrackingBatch(changed)
    assert.throws(() => registerRevision(history, different), /名单.*T0.*分组/)
  }
})

test('reconciled late refunds replace results once, with the same registration, only after a revision bump', async () => {
  const history = new Map<string, TrackingRevision>()
  const first = registerRevision(history, await prepareTrackingBatch(revision(1)))
  function refunded(rev: number) {
    const input = revision(rev)
    input.periods[0] = input.periods[0].replace(',3,2800,0,', ',3,2800,100,')
    input.meta.ledger[3]!.refund = 100
    return prepareTrackingBatch(input)
  }
  const conflict = await refunded(1)
  assert.throws(() => registerRevision(history, conflict), /同一修订号/)
  const corrected = await refunded(2)
  const after = registerRevision(history, corrected)
  assert.deepEqual(after.issues, [])
  assert.deepEqual(registerRevision(history, corrected), after)
  const net = (r: typeof first) =>
    Object.values(r.overall.points[4].groups).reduce((s, g) => s + g.net, 0)
  assert.equal(net(first) - net(after), 100)
})

test('long-term upload accepts BOM and shuffled files, rejects duplicate sources and bad UTF-8', async () => {
  const input = trackingExample()
  const meta = new File([JSON.stringify(input.meta)], 'meta.json')
  const roster = new File(['\ufeff' + input.roster], 'roster.csv')
  const periods = input.periods.map((text, i) => new File([text], i + '.csv'))
  const files = [...periods.reverse(), meta, roster]
  const report = await readTrackingFiles(files)
  assert.deepEqual(report, trackMembers(input))
  assert.deepEqual(await readTrackingFiles(files), report)
  await assert.rejects(readTrackingFiles([roster, roster, meta]), /一份入组名单/)
  await assert.rejects(readTrackingFiles([meta, new File([Uint8Array.of(255)], 'roster.csv')]), /UTF-8/)
  await assert.rejects(
    readTrackingFiles([
      meta,
      roster,
      new File([input.roster.split('\n')[0].replace('arm', 'group')], 'wrong.csv'),
    ]),
    /表头/,
  )
})

test('exports use verified denominators and retain missing values rather than substituting zero', () => {
  const input = trackingExample()
  const report = trackMembers(input)
  const { overall: v } = report
  const entries = gains(v)
  const end = v.points.at(-1)!
  assert.equal(diff(end), end.vs.rules?.delta)
  assert.equal(guardDelta(end, 'late'), v.guards.find((g) => g.id === 'late')?.interval?.delta)
  assert.ok(Math.abs(entries.reduce((n, x) => n + x.step!, 0) - diff(end)!) < 1e-8)
  const rows = lifetimeRows(report, v)
  assert.ok(rows.every((r) => r.length === rows[0].length))
  const text = csv(rows)
  assert.doesNotMatch(text, /player_key|DEMO00|undefined|NaN|Infinity/)
  assert.match(text, /实际触达率/)
  assert.match(text, /授权缺失率/)
  const partial = trackMembers({
    ...input,
    meta: { ...input.meta, ledger: { 3: input.meta.ledger[3] } },
    periods: input.periods.slice(0, 1),
  })
  assert.equal(diff(partial.overall.points.at(-1)!), null)
  assert.deepEqual(
    gains(partial.overall)
      .slice(1)
      .map((x) => x.step),
    [null, null, null, null],
  )
  const missing = parseCSV(csv(lifetimeRows(partial, partial.overall))).find(
    (r) => r['累计天数'] === '90' && r['指标'] === '人均累计净差',
  )
  assert.equal(missing?.['值'], '')
  assert.equal(missing?.['完整性'], '未采集')
})

test('workbench template keeps the original three-way allocation and leaves enrollment facts blank', () => {
  const ids = ['C', 'A', 'B', 'D', 'E', 'F']
  const allocation = assignRoster(ids, ['AI', '人工规则', '不触达'], 42)
  const original = csv(assignmentRows(allocation))
  const template = restoreTemplate(original)
  const records = parseCSV(template.roster)
  assert.equal(records.length, ids.length)
  for (const r of records) {
    assert.equal(r.arm, ['ai', 'rules', 'none'][allocation.groups.get(String(r.player_key))!])
    for (const k of ['t0', 'stage', 'prior', 'push', 'email', 'sms']) assert.equal(r[k], '')
  }
  assert.throws(
    () => restoreTemplate(csv(assignmentRows(assignRoster(ids, ['A', 'B'], 42)))),
    /三个原始组/,
  )
})
