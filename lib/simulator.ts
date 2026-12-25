import { day, hour, template, type Algorithm, type EventRow, type Policy } from './domain'
import { journeyPolicy } from './paths'
import { choose, random, train, type Sample } from './engine'

export const defaults = {
  seed: 17,
  size: 500,
  share: 50,
  delay: 0,
  rates: [
    [30, 10, 5],
    [10, 40, 5],
  ],
}
export const journeyScenario = {
  ...defaults,
  rates: [
    [15, 32, 8, 5],
    [15, 9, 48, 5],
  ],
  channels: true,
}
export type Scenario = typeof defaults & { channels?: boolean }
export const simActions = template.actions
  .filter((a) => a.id !== 'sms')
  .map((a) => ({ ...a, condition: '' }))
const policy: Policy = {
  ...template,
  actions: simActions,
  hours: 24,
  features: [{ name: 'segment', type: 'enum', values: ['A', 'B'], required: true, max: 1 }],
}
export const methods = ['contextual', 'thompson', 'random'] as const
type Observation = Omit<Sample, 'value'> & { event?: EventRow; player: string; group: number }
type Round = { at: number; due: number; rows: Observation[]; value: number | null; counts: number[][] }
export type Summary = {
  algorithm: Algorithm
  rewards: (number | null)[]
  counts: number[][]
  n: number
  mean: number | null
}

export class Simulator {
  now = Date.UTC(2026, 0, 1)
  private history = new Map<Algorithm, Round[]>(methods.map((a) => [a, []]))
  readonly actions: Policy['actions']
  constructor(readonly config: Scenario) {
    this.actions = config.channels
      ? journeyPolicy('contextual').actions.map((a) => ({ ...a, condition: '' }))
      : simActions
  }
  private emptyCounts() {
    return [this.actions.map(() => 0), this.actions.map(() => 0)]
  }
  advance(hours: number) {
    this.now += hours * hour
    for (const rounds of this.history.values())
      for (const r of rounds) {
        if (r.value === null && r.due <= this.now)
          r.value = r.rows.filter((o) => this.hit(o, r.at)).length / r.rows.length
      }
  }
  private hit(o: Observation, at: number) {
    const e = o.event
    return (
      !!e &&
      e.event_name === policy.event &&
      e.player_key === o.player &&
      e.occurred_at >= at &&
      e.occurred_at < at + day
    )
  }
  step() {
    const c = this.config,
      index = this.history.get('random')!.length
    const stream = random(c.seed + index * 100003)
    // Common potential outcomes are never passed to choose().
    const players = Array.from({ length: c.size }, (_, i) => ({
      player: 'S' + index + '_' + i,
      group: stream() * 100 < c.share ? 0 : 1,
      rolls: this.actions.map(() => stream()),
      offset: Math.floor(stream() * day),
      seed: Math.floor(stream() * 2 ** 32),
    }))
    for (const algorithm of methods) {
      const rounds = this.history.get(algorithm)!
      const samples = rounds
        .filter((r) => r.value !== null)
        .flatMap((r) => r.rows.map((o) => ({ action: o.action, x: o.x, value: +this.hit(o, r.at) })))
      const model = { id: 'M' + samples.length, params: train(algorithm, samples) }
      const counts = this.emptyCounts()
      const rows = players.map(({ player, group, rolls, offset, seed }) => {
        const { x, action } = choose(
          { ...policy, actions: this.actions, algorithm },
          { segment: group ? 'B' : 'A' },
          model,
          seed,
        )
        const j = this.actions.findIndex((a) => a.id === action)
        counts[group][j]++
        const event =
          rolls[j] * 100 < c.rates[group][j]
            ? {
                event_id: 'e' + player,
                player_key: player,
                event_name: policy.event,
                occurred_at: this.now + offset,
              }
            : undefined
        return { player, group, action, x, event }
      })
      rounds.push({ at: this.now, due: this.now + day + c.delay * hour, rows, counts, value: null })
    }
    this.advance(24)
  }
  report(last = Infinity): Summary[] {
    return methods.map((algorithm) => {
      const rounds = this.history.get(algorithm)!.slice(-last),
        counts = this.emptyCounts()
      for (const r of rounds) r.counts.forEach((a, i) => a.forEach((v, j) => (counts[i][j] += v)))
      const rewards = rounds.map((r) => r.value),
        done = rewards.filter((r) => r !== null)
      return {
        algorithm,
        rewards,
        counts,
        n: done.length * this.config.size,
        mean: done.length ? done.reduce((a, b) => a + b, 0) / done.length : null,
      }
    })
  }
}
