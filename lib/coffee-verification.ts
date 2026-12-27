import { day } from './domain'
import { random } from './engine'
import { simulator, segments, expectedNet } from './coffeebar-simulation'
import { compareVersions } from './strategy-memory'
import type { Sample } from './continual'

// Isolate the verification rule from discovery, segmentation and serving.
// These are fixed disagreements, never extra evidence for the annual trial.
// Only users eligible for both actions enter this synthetic experiment.
export const verificationDesign = { seed: 1617000000, paths: 120, batches: 12, perBatch: 100 }
const first = segments[0]
const ticket = (100 * first.tickets.reduce((s, x) => s + x, 0)) / first.tickets.length
const equalMenu =
  (expectedNet(ticket, 'member', 0.15) - expectedNet(ticket, 'menu', 0)) /
  (expectedNet(ticket, 'menu', 1) - expectedNet(ticket, 'menu', 0))
const cases = [
  ['新模型占优', 0.175, 0.115, 0.175, 0.115],
  ['净收益持平', equalMenu, 0.15, equalMenu, 0.15],
  ['新模型劣于历史', 0.115, 0.175, 0.115, 0.175],
  ['最近 45 天反转', 0.28, 0.115, 0.03, 0.2],
] as const
const currentP = 0.095,
  historyP = 0.9025
const contest = {
  version: 'Q2',
  saved: 'Q1',
  current: 'menu',
  history: 'member',
  currentP,
  historyP,
  // Same pre-draw predictions for all four conditions.
  currentNet: expectedNet(ticket, 'menu', 0.17),
  historyNet: expectedNet(ticket, 'member', 0.13),
}

export function coffeeVerification() {
  const { paths, perBatch, batches, seed } = verificationDesign
  return cases.flatMap(([label, earlyA, earlyB, lateA, lateB]) =>
    Array.from({ length: paths }, (_, i) => {
      const stream = seed + 10007 * (i + 1)
      const coin = random(stream + 2)
      const { outcome } = simulator(stream, 'base')
      const samples: Sample[] = []
      for (let batch = 1; batch <= batches; batch++) {
        const late = batch > batches - 3
        for (let j = 0; j < perBatch; j++) {
          const u = coin()
          const action = u < currentP ? 'menu' : u < 1 - historyP ? 'no_action' : 'member'
          const probability =
            action === 'menu' ? currentP : action === 'member' ? historyP : 1 - currentP - historyP
          const settle = outcome(first, (id) =>
            id === 'menu'
              ? late
                ? lateA
                : earlyA
              : id === 'member'
                ? late
                  ? lateB
                  : earlyB
                : first.rates[4],
          )
          samples.push({
            count: 1,
            at: batch * 15 * day,
            net: settle(action).net,
            log: {
              candidates: ['menu', 'member', 'no_action'],
              action,
              probability,
              exploring: u < 0.1,
              tracking: { state: 'active' },
              contest,
            },
          })
        }
      }
      const compare = (swift: boolean) =>
        compareVersions(samples, 'Q2', 'Q1', batches * 15 * day, 100, true, swift)
      const old = compare(false),
        next = compare(true)
      return {
        label,
        seed: stream,
        lateGap: expectedNet(ticket, 'menu', lateA) - expectedNet(ticket, 'member', lateB),
        previous: (old.lowerCents ?? 0) > 0,
        current: (next.lowerCents ?? 0) > 0,
        oldLower: old.lowerCents,
        newLower: next.lowerCents,
        reversed: 'recentReversal' in next && !!next.recentReversal,
      }
    }),
  )
}
