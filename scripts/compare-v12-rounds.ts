// Replay matched logged actions with genuine publication, feedback and reset boundaries.
// The global scenario uses the same inputs and random stream as compare-v11.ts.
import assert from 'node:assert/strict'
import { day, example, hour, type Policy } from '../lib/domain'
import { choose, random } from '../lib/engine'
import { ingest, settle } from '../lib/feedback'
import { previewLearning } from '../lib/learning'
import { journeyPolicy, routeValue } from '../lib/paths'
import { publish, save } from '../lib/service'
import { Store } from '../lib/store'

const seeds = [20261225, 20271225].flatMap((s) => Array.from({ length: 10 }, (_, i) => s + i))
const testSize = 5000
type Mode = 'v11' | 'recent' | 'reset'

function run(seed: number, mode: Mode, personal: boolean, reversal: boolean) {
  const s = new Store('simulation', ':memory:')
  const rng = random(seed)
  const draw = () => Math.floor(rng() * 2 ** 32)
  const p: Policy = {
    ...journeyPolicy(personal ? 'contextual' : 'thompson'),
    learning: mode === 'v11' ? undefined : 'recent',
  }
  const row = example(p)
  function subject(i: number, second: boolean) {
    const groupB = personal && i % 2 === 1
    const swapped = groupB !== (reversal && second)
    return {
      features: personal ? { ...row, segment: groupB ? 'B' : 'A' } : row,
      rates: swapped ? [0.1, 0.12, 0.22, 0.06] : [0.1, 0.22, 0.12, 0.06],
    }
  }
  function batch(run: string, size: number) {
    const config = { ...p, run }
    const second = run === 'R02'
    const draft = save(s, config, second ? 1 : 0)
    const change =
      mode === 'reset' && second
        ? { action: 'reset', reason: '模拟改版', token: previewLearning(s, config).token }
        : undefined
    const b = publish(s, p.id, draft.revision, row, change)
    const at = s.now(),
      end = at + p.hours * hour
    const events = []
    for (let i = 0; i < size; i++) {
      const player = run + 'p' + i
      const { features, rates } = subject(i, second)
      const ev = choose(config, features, { id: 'M000', params: {} }, draw())
      s.put(
        'decision',
        player,
        {
          id: 'D' + player,
          player,
          binding: b.id,
          at,
          end,
          eval: ev,
          write: 'accepted',
          attempts: 1,
          accepted: at,
          route: routeValue(config, ev.action),
          gaps: [[at, end]],
          rewards: [],
        },
        b.id,
      )
      if (rng() < rates[p.actions.findIndex((a) => a.id === ev.action)])
        events.push({
          event_id: 'E' + player,
          player_key: player,
          event_name: p.event,
          occurred_at: new Date(at + hour).toISOString(),
        })
    }
    s.put('clock', 'time', end)
    const receipt = ingest(s, {
      batch_id: run,
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      coverage_start: new Date(at).toISOString(),
      coverage_end: new Date(end).toISOString(),
      is_complete: true,
      events,
    })
    assert.deepEqual(receipt.errors, [])
    assert.equal(settle(s), size)
    return s.model(b.id)
  }
  try {
    const start = Date.UTC(2026, 0, 1)
    s.put('clock', 'time', start)
    s.tx(() => batch('R01', 4000))
    if (personal) s.put('clock', 'time', start + 56 * day)
    const n = personal ? 1600 : 40
    const model = s.tx(() => batch('R02', n))
    assert.equal(model.n, n + (mode === 'reset' ? 0 : 4000))
    let expected = 0
    for (let i = 0; i < testSize; i++) {
      const { features, rates } = subject(i, true)
      const ev = choose(p, features, model, draw())
      expected += rates[p.actions.findIndex((a) => a.id === ev.action)]
    }
    return Number(((expected * 100) / testSize).toFixed(5))
  } finally {
    s.db.close()
  }
}
const results = []
for (const personal of [false, true])
  for (const reversal of [false, true])
    for (const mode of ['v11', 'recent', 'reset'] as const) {
      const values = seeds.map((seed) => run(seed, mode, personal, reversal))
      results.push({
        personal,
        reversal,
        mode,
        meanPct: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(5)),
        values,
      })
    }
console.log(JSON.stringify({ source: 'synthetic-only', seeds, testSize, results }, null, 2))
