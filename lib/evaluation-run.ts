import { test, train } from './coffeebar-simulation'
import { createDifferences } from './decision-differences'
import { simulateCoffeeRound, type CoffeeRow } from './evaluation-coffee'
import { trackIndividual } from './individual-study'
import { trackAuto } from './auto-study'
import {
  coffeeNames,
  emptyArm,
  randomGroups,
  recordOutcome,
  scenarioNames,
  validSeed,
  type CoffeeConfig,
  type EvaluationRun,
  type ReplayArm,
} from './evaluation'

function collectReplay(arm: ReplayArm, row: CoffeeRow, outcome: CoffeeRow['byArm']['stage']) {
  recordOutcome(arm, outcome.grossCents, outcome.costCents)
  if (arm.contacts != null && outcome.action !== 'no_action') arm.contacts++
  if (outcome.exploring) {
    arm.explorations = (arm.explorations ?? 0) + 1
    arm.explorationCost = (arm.explorationCost ?? 0) + outcome.costCents
  }
  arm.expected += outcome.expectedCents
  if (!row.eligible) return
  const gap = row.oracleCents - outcome.expectedCents
  arm.eligible++
  if (gap < 1e-7) arm.hits++
  else arm.regret += gap
}

function* coffeeRounds(config: CoffeeConfig): Generator<number, EvaluationRun> {
  const { seed, scenario, rounds, ids } = config
  if (
    !validSeed(seed) ||
    !Object.hasOwn(scenarioNames, scenario) ||
    !Number.isInteger(rounds) ||
    rounds < 1 ||
    rounds > 100 ||
    ids.length < 2 ||
    ids.length > 6 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Object.hasOwn(coffeeNames, id))
  )
    throw new RangeError('请确认场景、策略、轮数和种子')
  const makeArms = () => ids.map((id) => emptyArm(id, coffeeNames[id]))
  const replayArms = () =>
    makeArms().map((arm) => ({
      ...arm,
      eligible: 0,
      hits: 0,
      regret: 0,
      expected: 0,
      contacts: 0,
      ...((arm.id === 'explore10' ||
        arm.id === 'adaptive' ||
        arm.id === 'individual' ||
        arm.id === 'auto') && {
        explorations: 0,
        explorationCost: 0,
      }),
    }))
  const arms = makeArms()
  const differences = createDifferences(arms, seed, rounds)
  const auto = ids.some((id) => id === 'auto' || id === 'autoOff') ? trackAuto() : undefined
  const individual =
    !auto && ids.some((id) => id === 'individual' || id === 'individualOff')
      ? trackIndividual()
      : undefined
  const simulation = {
    scenario,
    rounds,
    differences: differences.result,
    trained: rounds * train,
    usable: 0,
    replay: replayArms(),
    segments: {} as Record<string, ReplayArm[]>,
    sameAction: ids.map(() => ids.map(() => 0)),
    roundNet: [] as number[][],
    ...(individual && { individual: individual.result }),
    ...(auto && { auto: auto.result }),
  }
  for (let r = 1; r <= rounds; r++) {
    const trial = (seed + 10007 * r) >>> 0
    const assignment = randomGroups(test, ids.length, (trial ^ 0x91e10da5) >>> 0)
    const previous = simulation.replay.map((a) => a.sum)
    individual?.nextRound()
    auto?.nextRound()
    let index = 0
    simulation.usable += simulateCoffeeRound(
      trial,
      scenario,
      (row) => {
        // This is the only outcome visible to the randomized experiment.
        const group = assignment[index++]
        const outcomes = ids.map((id) => {
          const outcome = row.byArm[id]
          if (!outcome) throw Error('模拟缺少所选策略的决策')
          return outcome
        })
        const observed = outcomes[group]
        recordOutcome(arms[group], observed.grossCents, observed.costCents)
        individual?.visit(row)
        auto?.visit(row)
        // Counterfactual diagnostics are restricted to synthetic data. These
        // paired observations never contribute to independent-sample tests.
        differences.visit({
          segment: row.segment,
          candidates: row.candidates,
          outcomes,
          sample: () => ({
            id: 'R' + r + '-' + String(index).padStart(5, '0'),
            trialSeed: trial,
            ...(ids.some((id) => id === 'uplift' || id === 'explore10') && {
              uplift: row.upliftScores
                .filter((s) => s.uplift && s.id !== 'no_action')
                .map((s) => ({
                  id: s.id,
                  treatedN: s.uplift!.treatedN,
                  controlN: s.uplift!.controlN,
                  effectCents: s.uplift!.effectCents,
                })),
            }),
            ...(row.behavior && {
              profile: {
                views: row.behavior.views,
                coupon: row.behavior.coupon,
                engagement: row.behavior.engagement,
              },
            }),
          }),
        })
        const segment = (simulation.segments[row.segment] ??= replayArms())
        for (let i = 0; i < ids.length; i++) {
          const outcome = outcomes[i]
          collectReplay(simulation.replay[i], row, outcome)
          collectReplay(segment[i], row, outcome)
          for (let j = 0; j < ids.length; j++) {
            if (outcome.action === outcomes[j].action) simulation.sameAction[i][j]++
          }
        }
      },
      !!individual,
      !!auto,
    )
    if (index !== test) throw Error('模拟评估人数不完整')
    simulation.roundNet.push(simulation.replay.map((a, i) => a.sum - previous[i]))
    yield r
  }
  return { kind: 'coffee', name: 'CoffeeBar · ' + scenarioNames[scenario], seed, arms, simulation }
}

export function runCoffee(config: CoffeeConfig, progress?: (completed: number) => void): EvaluationRun {
  const rounds = coffeeRounds(config)
  for (;;) {
    const step = rounds.next()
    if (step.done) return step.value
    progress?.(step.value)
  }
}

// Keep repeated, CPU-bound training off the main thread in the browser.
// Rest for slightly longer than each round took. No rows or draws are skipped.
export async function runCoffeePaced(config: CoffeeConfig, progress?: (completed: number) => void) {
  const rounds = coffeeRounds(config)
  for (;;) {
    const start = performance.now()
    const step = rounds.next()
    if (step.done) return step.value
    progress?.(step.value)
    if (step.value < config.rounds) {
      const delay = Math.ceil((performance.now() - start) * 1.125)
      await new Promise<void>((resolve) => setTimeout(resolve, delay))
    }
  }
}
