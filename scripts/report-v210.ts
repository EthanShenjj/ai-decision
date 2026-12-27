import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import type { Study } from './compare-v210'

// Reject incomplete exports or a change of denominator before publishing the
// data to the offline report. One row is a whole independent policy trajectory.
export function saveStudy(study: Study, holdout = false) {
  const file = 'docs/learning-v210'
  assert.equal(study.runs, holdout ? 6 : 12)
  assert.equal(study.budget, 0.1)
  assert.ok(study.usage.cpuCores <= study.budget + 0.001)
  const seeds = new Set<number>()
  for (const name of ['stable', 'drop', 'base', 'higher'] as const) {
    const scene = study.results[name]!
    assert.equal(scene.rows.length, study.runs)
    const arms = ['v209', 'segment', 'v210'] as const
    for (const r of scene.rows) {
      assert.equal(r.trace.length, r.days)
      assert.equal(seeds.has(r.seed), false)
      seeds.add(r.seed)
      assert.ok(r.usable > 0 && r.usable <= study.uniformN)
      assert.equal(
        r.trace.reduce((n, d) => n + d[0], 0),
        r.eligible,
      )
      for (const [i, arm] of arms.entries()) {
        const t = r[arm]
        assert.ok(Math.abs(t.net - r.organic - t.incremental) < 1e-7)
        assert.ok(r.trace.every((day) => day[0] <= r.daily && day[i + 1] >= 0 && day[i + 1] <= day[0]))
        assert.equal(t.pay, r.trace.reduce((n, d) => n + d[i + 1], 0) / r.eligible)
        assert.equal(t.pass, Number(t.pay >= r.floor))
        assert.equal(t.dailyPass, r.trace.filter((d) => d[i + 1] / d[0] >= r.floor).length / r.days)
      }
    }
    for (const arm of arms)
      for (const key of Object.keys(scene[arm]) as (keyof (typeof scene.rows)[number]['v210'])[]) {
        const expected = scene.rows.reduce((sum, r) => sum + r[arm][key], 0) / study.runs
        assert.ok(Math.abs(scene[arm][key] - expected) < 1e-7)
      }
  }
  const json = JSON.stringify(study, null, 2) + '\n'
  if (holdout) {
    const main: Study = JSON.parse(readFileSync(file + '.json', 'utf8'))
    for (const scene of Object.values(main.results)) {
      for (const row of scene.rows) assert.ok(!seeds.has(row.seed))
    }
    writeFileSync(file + '-holdout.json', json)
    return
  }
  const html = readFileSync(file + '.html', 'utf8')
  const slot = /(<script id="experiment" type="application\/json">)[^<]*(<\/script>)/
  assert.ok(slot.test(html))
  const packed = JSON.stringify(study)
  assert.ok(!packed.includes('<'))
  writeFileSync(file + '.json', json)
  writeFileSync(
    file + '.html',
    html.replace(slot, (_, open, close) => open + packed + close),
  )
}
