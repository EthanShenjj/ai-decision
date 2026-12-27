import { personal } from './coffeebar-simulation'
import {
  begin,
  profile,
  available,
  baseline,
  simulateWeek,
  weeklyInput,
  study,
  type Journey,
  type Profile,
  type WeeklyPolicy,
} from './coffee-lifetime'
import {
  keys,
  rankRetention,
  retentionDefaults,
  type Weights,
  type RetentionHead,
} from './retention-objective'
import { random } from './engine'

// Only the separate pre-period synthetic roster may be forked to generate
// paired labels. Neither the evaluation roster nor its latent shocks are used.
// A single intervention at t, then 27 more days with no new campaigns.
function intervention(p: Profile, j: Journey, w: number, action: string) {
  const state = { ...j, allowed: { ...j.allowed }, demand: j.demand.slice() }
  let cumulative = 0
  const collect = (r: { gross: number; refund: number; gift: number }) => {
    cumulative += r.gross - r.refund - r.gift
  }
  const first = simulateWeek(p, state, w, weeklyInput(p, state, w), action, baseline, undefined, collect)
  const short = first.gross - first.refund - first.bill - first.gift
  for (let k = w + 1; k < w + 4; k++)
    simulateWeek(p, state, k, weeklyInput(p, state, k), 'no_action', baseline, undefined, collect)
  return {
    short,
    repeat: +(cumulative > 0),
    future: cumulative - first.bill - short,
    out: +!!first.withdrawal,
  }
}
export function fitRetention(seed = study.seed, n = study.warm): RetentionHead {
  const head: RetentionHead = { effects: {}, risk: {}, cap: personal.revenue!.capCents }
  const draw = random(seed ^ 0x55a176cd)
  for (let i = 0; i < n; i++) {
    const p = profile(10_000_000 + i, seed),
      state = begin(p)
    // 0..8 all have four full weeks of outcomes before the 90d boundary.
    for (let week = 0; week <= 8; week++) {
      const input = weeklyInput(p, state, week)
      const options = available(input)
      if (options.length === 1) break
      const control = intervention(p, state, week, 'no_action')
      const ctx = { entry: p.group.name, stage: input.s.name, burden: state.fatigue }
      for (const action of options) {
        if (action === 'no_action') continue
        const treated = intervention(p, state, week, action)
        const key = keys(ctx, action)
        for (const k of [key.path, key.entry, key.band]) {
          const cell = (head.effects[k] ??= { n: 0, short: 0, future: 0, repeat: 0 })
          cell.n++
          cell.repeat += treated.repeat - control.repeat
          cell.short += treated.short - control.short
          cell.future += treated.future - control.future
        }
        const r = (head.risk[key.risk] ??= { sent: 0, out: 0 })
        r.sent++
        r.out += treated.out
      }
      // Advance the independent calibration history with a randomized feasible action.
      simulateWeek(p, state, week, input, options[Math.floor(draw() * options.length)])
    }
  }
  return head
}
export function retentionPolicy(
  head: RetentionHead,
  weights: Weights = retentionDefaults,
): WeeklyPolicy {
  return (base, ctx) => rankRetention(head, base, ctx, weights)[0].action
}
