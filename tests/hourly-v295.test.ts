import assert from 'node:assert/strict'
import { test } from 'node:test'
import { day, hour, v280Defaults, v295Defaults, type Decision } from '../lib/domain'
import { hourlyProtection } from '../lib/hourly-signal-v270'
import { policy, setup, start } from './payment-fixture'

test('V2.9.5 chooses 1/3/6-hour monitors by volume and never bridges a gap', (t) => {
  const { launch, decide, read } = setup(t)
  const p = policy('contextual')
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 5 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: v295Defaults },
  }
  const b = launch(p)
  decide(b, 'sample')
  const sample = read(b, 'sample')
  const batch = (at: number, n: number, paid = 0): Decision[] =>
    Array.from({ length: n }, (_, i) => {
      const id = at + '_' + i
      return {
        ...sample,
        id,
        player: id,
        at,
        accepted: at,
        end: at + 6 * hour,
        gaps: [[at + hour, at + 6 * hour]],
        revenue: { amountCents: i < paid ? 100 : 0, eventIds: i < paid ? [id] : [] },
        ...(i < paid && { eventAt: at + hour / 2, eventReceived: at + hour }),
      }
    })
  const warm = batch(start - 3 * day, 300, 90)
  const detect = (rows: Decision[], h: number) =>
    hourlyProtection(p, [{ rows: warm }, { rows }], start + h * hour)?.email
  for (const [duration, volume] of [
    [1, 90],
    [3, 30],
    [6, 15],
  ] as const) {
    const rows = Array.from({ length: duration }, (_, i) => batch(start + i * hour, volume)).flat()
    assert.equal(detect(rows, duration - 1), undefined)
    assert.equal(detect(rows, duration)?.hours, duration)
    assert.equal(detect(rows, duration)?.n, 90)
    assert.equal(detect(rows, duration)?.reason, 'payment')
    assert.equal(detect(rows, duration + 24), undefined)
    const gap = rows.slice(1)
    assert.equal(
      detect([{ ...rows[0], gaps: [[start, start + 6 * hour]] }, ...gap], duration),
      undefined,
    )
    assert.equal(detect([...rows, ...batch(start + duration * hour, 16, 6)], duration + 1), undefined)
    if (duration > 1) {
      assert.equal(
        detect(
          rows.filter((d) => d.at !== start + hour),
          duration,
        ),
        undefined,
      )
      p.revenue!.uplift!.v250 = v280Defaults
      assert.equal(detect(rows, duration), undefined)
      p.revenue!.uplift!.v250 = v295Defaults
    }
    for (const d of rows) {
      d.delivery = 'failed'
      d.executions = [{ at: d.at, received: d.at + hour, delivery: 'failed' }]
    }
    assert.equal(detect(rows, duration)?.reason, 'execution')
    assert.equal(detect(rows, duration)?.hours, duration)
    assert.ok(rows.every((d) => !d.rewards.length))
  }
  const tooSmall = Array.from({ length: 10 }, (_, i) => batch(start + i * hour, 9)).flat()
  assert.equal(detect(tooSmall, 10), undefined)
})
