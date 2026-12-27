import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { trackMembers } from '../lib/member-tracking'
import { arms, cuts } from '../lib/member-contract'
import { lifetimeRows } from '../app/lifetime-results'
import { csv } from '../app/ui'
const dir = '.data/coffeebar/lifetime/'
const read = (file: string) => readFileSync(dir + file, 'utf8')
const report = trackMembers({
  meta: JSON.parse(read('meta.json')),
  roster: read('roster.csv'),
  periods: cuts.map((d) => read('period-' + d + '.csv')),
})
assert.equal(report.verified, true)
assert.deepEqual(report.issues, [])
const last = report.overall.points.at(-1)!
assert.equal(last.status, '完整')
assert.equal(
  arms.reduce((s, a) => s + last.groups[a].n, 0),
  100000,
)
console.log('90 天 · 100,000 人', last.vs, report.verdict)
writeFileSync('docs/coffeebar-lifetime.json', JSON.stringify(report, null, 2) + '\n')
writeFileSync(
  'docs/coffeebar-lifetime.csv',
  '\ufeff' +
    csv([report.overall, ...report.stages].flatMap((v, i) => lifetimeRows(report, v).slice(i ? 1 : 0))),
)
