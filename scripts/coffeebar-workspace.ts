// Re-run the held-out decisions through Looptavi's local request and settlement
// pipeline. All predictions must match before saving a new, standalone workspace.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { parseCSV } from '../lib/csv'
import { example, hour, schema, settledCents, type Model } from '../lib/domain'
import { ingest, settle } from '../lib/feedback'
import { metrics } from '../lib/metrics'
import { finish, prepare, publish, save } from '../lib/service'
import { digest, Store } from '../lib/store'
import { initialize, state } from '../lib/workspace'

const dir = '.data/coffeebar/synthetic/'
const read = (name: string) => readFileSync(dir + name, 'utf8')
const file = '.data/coffeebar/simulation.sqlite'
const p = schema.parse(JSON.parse(readFileSync('examples/coffeebar/policy.json', 'utf8')))
const inputs = parseCSV(read('profiles.csv')).filter((r) => r.split === 'test')
const output = parseCSV(read('evaluation.csv'))
const events = parseCSV(read('events.csv'))
const model: Model = JSON.parse(read('model.json'))
const report = JSON.parse(read('report.json'))
const expected = report.groups[0].metrics.personal
const start = report.decisionAt
const end = start + p.hours * hour
const iso = (ms: number) => new Date(ms).toISOString()
const db = new Store('simulation', ':memory:')
try {
  const id = db.tx(() => {
    db.put('clock', 'time', start)
    const binding = publish(db, p.id, save(db, p, 0).revision, example(p))
    db.put(
      'model',
      model.id,
      {
        ...model,
        at: start,
        manifest: ['history.csv@' + digest(read('history.csv'))],
      },
      binding.id,
    )
    db.log('导入合成训练集的 M001 快照 · ' + model.n + ' 条有效反馈', binding.id)
    assert.equal(inputs.length, expected.n)
    assert.equal(inputs.length, output.length)
    for (const [i, row] of inputs.entries()) {
      const expectedRow = output[i]
      assert.equal(row.player_key, expectedRow.player_key)
      const job = prepare(
        db,
        binding.id,
        { params: { run_id: p.run }, custom_params: row },
        1 + (i % 1000),
        'holdout_' + Math.floor(i / 1000),
        false,
        { simulationSeed: Number(expectedRow.seed) },
      )
      assert.equal(finish(db, job, 'accepted').error, undefined)
      assert.equal(job.d!.eval.model, model.id)
      assert.equal(job.d!.eval.action, expectedRow.personal_action)
    }
    db.put('clock', 'time', end)
    for (let i = 0; i < events.length; i += 5000) {
      const receipt = ingest(db, {
        binding_id: binding.id,
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        batch_id: 'cb_events_' + i,
        coverage_start: iso(start),
        coverage_end: iso(end),
        is_complete: i + 5000 >= events.length,
        events: events.slice(i, i + 5000),
      })
      // Only a complete receipt supplies coverage. All valid events are retained.
      assert.deepEqual(receipt.errors, [])
      assert.equal(receipt.accepted, Math.min(5000, events.length - i))
    }
    // M002 is local to this example, fitted only AFTER all M001 choices.
    assert.equal(settle(db), expected.n)
    db.log('M002 只用本轮可训练反馈更新，不参与本次评估。', binding.id)
    // This dedicated DB replaces the built-in demo fixtures at initialization.
    for (const key of ['init', 'audienceExamples', 'learning-v1.1']) db.put('meta', key, '1')
    return binding.id
  })
  initialize(db)
  const snapshot = state(db)
  assert.equal(snapshot.id, id)
  const m = metrics(snapshot)
  for (const [i, d] of m.rows.entries()) {
    assert.equal(d.player, output[i].player_key)
    assert.equal(settledCents(d), Number(output[i].personal_amount_cents))
    assert.equal(d.rewards[0].netCents, Number(output[i].personal_net_cents))
  }
  assert.equal(m.total, expected.n)
  assert.equal(m.success, expected.paid)
  assert.equal(m.profit?.netCents, expected.net)
  assert.equal(m.profit?.costs.totalCents, expected.cost)
  console.log({ decisions: m.total, settled: m.settled, paid: m.success, netCents: m.profit!.netCents })
  if (process.argv.includes('--save')) {
    assert.ok(!existsSync(file), '已有独立示例库，保留原库。')
    db.db.prepare('VACUUM INTO ?').run(file)
    console.log(file)
  }
} finally {
  db.db.close()
}
