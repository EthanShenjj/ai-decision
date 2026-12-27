import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csv } from '../app/ui'
import { randomGroups } from '../lib/evaluation'
import {
  assignRoster,
  assignmentRows,
  evaluateSettlement,
  readRoster,
  readSeed,
  restoreAllocation,
  settlementTemplate,
} from '../lib/evaluation-import'

const names = ['因果增量', '分群最优', '不触达']
const members = Array.from({ length: 53 }, (_, i) => 'PRIVATE_' + String(i).padStart(4, '0'))

test('the same anonymous roster is randomized once, independent of CSV order', () => {
  const file = '\ufeffplayer_key\r\n' + members.slice().reverse().join('\r\n')
  for (let n = 2; n <= 6; n++) {
    const labels = Array.from({ length: n }, (_, i) => '策略 ' + (i + 1))
    const result = assignRoster(readRoster(file), labels, 42)
    assert.deepEqual(result, assignRoster(members, labels, 42))
    assert.deepEqual([...result.groups.values()], randomGroups(members.length, n, 42))
    const counts = labels.map((_, i) => [...result.groups.values()].filter((k) => k === i).length)
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1)
    assert.notDeepEqual(result, assignRoster(members, labels, 43))
  }
})

test('assignment CSV round trips with names, rejects missing and reassigned members', () => {
  const a = assignRoster(members, ['策略 "A", 1', ...names], 0)
  const [header, ...rows] = assignmentRows(a)
  assert.deepEqual(restoreAllocation(csv([header, ...rows.reverse()])), a)
  assert.throws(() => restoreAllocation(csv([header, ...rows.slice(1)])), /分组文件/)
  const first = rows[0]
  const next = rows.find((r) => r[1] !== first[1])!
  ;[first[0], next[0]] = [next[0], first[0]]
  assert.throws(() => restoreAllocation(csv([header, ...rows])), /不匹配/)
  next[3] = 17
  assert.throws(() => restoreAllocation(csv([header, ...rows])), /分组文件/)
})

test('no invalid IDs, duplicate labels, formula cells, or fractional seeds enter a split', () => {
  for (const text of [
    'player_key\n',
    'other\nP1',
    'player_key,email\nP2,a',
    'player_key\nA\nA',
    'player_key\n=1',
    'player_key\n-2+5',
    'player_key\n@x',
    'player_key\n"A"B"',
  ])
    assert.throws(() => readRoster(text))
  for (const label of ['@formula', '\t=1+2', '－1+1', '+1', '  ', 'A\nB', ' A '])
    assert.throws(() => assignRoster(members, ['A', label], 1))
  assert.throws(() => assignRoster(members, ['A'], 1))
  assert.throws(() => assignRoster(members, 'ABCDEFG'.split(''), 1))
  assert.throws(() => assignRoster(['P1', 'P2'], names, 1))
  for (const seed of ['1.1', '1e2', '0x2', '', ' ', '-1', '4294967296'])
    assert.throws(() => readSeed(seed))
  assert.equal(readSeed('4294967295'), 4294967295)
})

test('all randomized members contribute to the outcome and only arm statistics leave the importer', () => {
  const a = assignRoster(members, names, 123)
  const [headers, ...rows] = settlementTemplate(a)
  assert.throws(() => evaluateSettlement(a, csv([headers, ...rows])), /整数/)
  const file = csv([
    headers,
    ...rows.reverse().map(([key]) => {
      // Only one payer. Everyone assigned to the first strategy incurs a fee.
      return [key, key === members[0] ? 2300 : 0, a.groups.get(key) === 0 ? 7 : 0]
    }),
  ])
  const result = evaluateSettlement(a, file)
  assert.equal(result.kind, 'import')
  assert.equal(result.seed, 123)
  assert.equal(JSON.stringify(result).includes('PRIVATE_'), false)
  assert.deepEqual(
    result.arms.map((g) => g.name),
    names,
  )
  assert.equal(
    result.arms.reduce((n, g) => n + g.n, 0),
    members.length,
  )
  for (const [i, g] of result.arms.entries()) {
    const paid = Number(a.groups.get(members[0]) === i)
    const fee = i === 0 ? 7 : 0
    assert.equal(g.paid, paid)
    assert.equal(g.sum, 2300 * paid - fee * g.n)
    assert.equal(g.sumSquares, (2300 - fee) ** 2 * paid + fee ** 2 * (g.n - paid))
  }
})

test('incomplete, duplicate, out-of-roster, noninteger, unsafe, and overflowing settlement rows fail closed', () => {
  const a = assignRoster(['P1', 'P2'], names.slice(0, 2), 4)
  const read = (data: string) => evaluateSettlement(a, 'player_key,gross_cents,cost_cents\n' + data)
  assert.throws(() => read('P1,0,0'), /缺少 1/)
  assert.throws(() => read('P1,0,0\nP1,10,1'), /重复/)
  assert.throws(() => read('P1,0,0\nP3,10,1'), /不在/)
  for (const value of ['', 'NaN', 'Infinity', '-1', '0.5', '1e4', '0x20', '9007199254740992']) {
    assert.throws(() => read('P1,' + value + ',0\nP2,0,0'), /gross_cents/)
    assert.throws(() => read('P1,0,' + value + '\nP2,0,0'), /cost_cents/)
  }
  assert.throws(() => read('P1,9007199254740991,0\nP2,1,0'), /合计/)
})
