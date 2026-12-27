import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { creditFilter } from '../lib/credit-v265'
import { hour, schema, v295Defaults, v298Defaults } from '../lib/domain'
import { trainable } from '../lib/history'
import { summarizeTouches } from '../lib/multitouch'
import { financials } from '../lib/profit'
import { payment, policy, setup, start } from './payment-fixture'

// Six independent natural payment intervals and a small but well-identified
// long tail. There are 100 linked responses and 40 organic purchases.
const spikes = [0.85, 1.5, 2.1, 2.75, 3.4, 4.1]
function calibrate(t: TestContext, late = 4) {
  const env = setup(t)
  const { s, time, launch, decide, read, send, feedback } = env
  const p = policy('contextual')
  p.multiTouch = { lookbackHours: 168 }
  for (const a of p.actions) if (a.id !== 'no_action') a.attributionFrom = 'delivered'
  p.revenue = {
    capCents: 10000,
    costs: [{ action: 'email', channelCents: 5 }],
    payGuard: { referenceBps: 1600, maxDropBps: 100, autoCorrect: true },
    uplift: { exploreBps: 10000, minSamples: 1, v250: v298Defaults },
  }
  const b = launch(schema.parse(p))
  decide(b, 'e', 'email')
  decide(b, 'c', 'no_action')
  send(b, 'e', 0)
  const organic = [10, 8, 7, 6, 5, 4].flatMap((n, i) => Array<number>(n).fill(spikes[i]))
  const orders = []
  for (const group of ['e', 'c']) {
    const template = read(b, group)
    for (let i = 0; i < 128; i++) {
      const player = group + i
      const id = 'history_' + player
      s.put('decision', player, { ...template, id, player }, b.id)
      if (group === 'e' && i < 100)
        orders.push(payment(player, player, 920, i < 100 - late ? 0.25 : 5.25, id))
      if (group === 'c' && i < organic.length) orders.push(payment(player, player, 920, organic[i]))
    }
  }
  time(8)
  assert.deepEqual(feedback(b, 'history', orders).errors, [])
  return { ...env, b }
}

for (const late of [4, 8])
  test(
    'V2.9.8 distinguishes tail evidence from in-window screening at ' + late + '% late orders',
    (t) => {
      const { s, b, read } = calibrate(t, late)
      const at = start + 48 * hour
      const rows = s.all('decision', b.id)
      const events = s.all('event', b.config.source)
      function screen(
        lag: number,
        options: {
          old?: boolean
          age?: number
          channel?: string
          incomplete?: boolean
          responded?: boolean
        } = {},
      ) {
        const p = structuredClone(b.config)
        if (options.old) p.revenue!.uplift!.v250 = v295Defaults
        const history = options.incomplete
          ? events.map((e) =>
              !e.decision_id && Number(e.player_key.slice(1)) >= 19 ? { ...e, received: at + hour } : e,
            )
          : events
        const touch = summarizeTouches(
          at,
          168,
          options.age
            ? [
                {
                  at: at - options.age * hour,
                  channel: options.channel ?? 'email',
                  responded: !!options.responded,
                },
              ]
            : [],
        )
        const template = read(b, 'e')
        const d = {
          ...template,
          at,
          end: at + 6 * hour,
          rewards: [],
          executions: [{ at, received: at, delivery: 'delivered' as const }],
          eval: { ...template.eval, touch },
        }
        const order = {
          ...events[0],
          event_id: 'current',
          decision_id: undefined,
          player_key: d.player,
          occurred_at: at + lag * hour,
        }
        return creditFilter([{ b, rows }], () => history)!(d, p, [order])
      }
      if (late === 4) assert.equal(screen(5.25, { old: true })?.withheld[0].reason, 'late')
      assert.deepEqual(screen(5.25)?.withheld, [])
      assert.equal(screen(3.4)?.withheld[0]?.reason, 'organic')
      assert.equal(screen(5.25)?.windowHours, 6)
      if (late === 4) assert.equal(screen(5.25, { incomplete: true })?.withheld[0].reason, 'late')
      assert.deepEqual(
        spikes.map((lag) => screen(lag)?.ambiguousTiming ?? 0),
        // At 4%, these are beyond the learned cutoff and have no linked support.
        // At 8%, they are inside the window and share the 5% screening budget.
        late === 4 ? [1, 1, 1, 1, 1, 1] : [1, 1, 1, 1, 1, 0],
      )
      assert.deepEqual(screen(0.25)?.withheld, [])
      assert.equal(screen(0.25, { age: 0.25 })?.ambiguousTiming, 1)
      assert.deepEqual(screen(0.25, { age: 0.25, responded: true })?.withheld, [])
      assert.deepEqual(screen(0.25, { age: 0.25, channel: 'other' })?.withheld, [])
    },
  )

test('V2.9.8 respects delivery, reference and horizon and never changes the original invoice', (t) => {
  const { time, b, decide, send, feedback, read } = calibrate(t)
  time(48)
  for (const player of ['organic', 'tail', 'linked', 'delayed', 'outside']) decide(b, player)
  for (const player of ['organic', 'tail', 'linked', 'outside']) send(b, player, 48)
  time(49.25)
  send(b, 'delayed', 49.25)
  time(56)
  const orders = [
    payment('organic', 'a', 920, 49.5),
    payment('linked', 'b', 920, 49.5, read(b, 'linked').id),
    payment('delayed', 'c', 920, 49.5),
    payment('tail', 'd', 920, 53.25),
    payment('outside', 'e', 920, 54),
  ]
  assert.deepEqual(feedback(b, 'next', orders).errors, [])
  const withheld = read(b, 'organic')
  assert.equal(withheld.event, undefined)
  assert.equal(withheld.creditAudit?.ambiguousTiming, 1)
  assert.equal(financials(b.config, withheld).netCents, 915)
  assert.ok(trainable(withheld))
  assert.equal(read(b, 'linked').event, 'b')
  assert.equal(read(b, 'delayed').event, 'c')
  assert.equal(read(b, 'tail').event, 'd')
  assert.equal(read(b, 'outside').event, undefined)
  assert.equal(feedback(b, 'retry', orders).duplicate, orders.length)
  assert.deepEqual(read(b, 'organic'), withheld)
})
