import type { CoffeeConfig } from './evaluation'
import type { CoffeeRow } from './evaluation-coffee'

// Shared seeds within each family keep profiles and outcome draws matched.
// Each scenario is analyzed separately, never as extra independent trials.
export const autoConfig: CoffeeConfig = {
  ids: ['auto', 'stage', 'individual', 'fine', 'autoOff', 'individualOff'],
  seed: 121000000,
  rounds: 100,
  scenario: 'mixed',
}
export const autoStudies = {
  mixed: autoConfig,
  base: { ...autoConfig, scenario: 'base' },
  weak: { ...autoConfig, scenario: 'weak' },
  strong: { ...autoConfig, scenario: 'heterogeneous' },
  higher: { ...autoConfig, scenario: 'higher', seed: 131000000, rounds: 30 },
  lower: { ...autoConfig, scenario: 'lower', seed: 131000000, rounds: 30 },
} satisfies Record<string, CoffeeConfig>

type Summary = {
  eligible: number
  active: number
  enabledRounds: number
  replicatedRounds: number
  insufficientRounds: number
  changed: number
  gateNet: number
  gateExpected: number
  stageNet: number
  exploreLoss: number
  priorLoss: number
}
export type AutoStudy = { segments: Record<string, Summary>; enabledByRound: string[][] }
export function trackAuto() {
  const result: AutoStudy = { segments: {}, enabledByRound: [] }
  const seen = new Set<string>()
  const net = (o: CoffeeRow['byArm']['stage']) => o.grossCents - o.costCents
  function visit({ segment, byArm, eligible, gate }: CoffeeRow) {
    if (!eligible) return
    const { auto, autoOff, individual, individualOff, stage, protected: baseline } = byArm
    if (!gate || !auto || !autoOff || !individual || !individualOff) throw Error('自动分群缺少回放数据')
    const r = (result.segments[segment] ??= {
      eligible: 0,
      active: 0,
      enabledRounds: 0,
      replicatedRounds: 0,
      insufficientRounds: 0,
      changed: 0,
      gateNet: 0,
      gateExpected: 0,
      stageNet: 0,
      exploreLoss: 0,
      priorLoss: 0,
    })
    if (!seen.has(segment)) {
      seen.add(segment)
      if (gate.enabled) {
        r.enabledRounds++
        if (gate.replicated) r.replicatedRounds++
        result.enabledByRound.at(-1)!.push(segment)
      }
      if (gate.reason === 'insufficient') r.insufficientRounds++
    }
    r.eligible++
    r.active += Number(gate.enabled)
    r.changed += Number(autoOff.action !== baseline.action)
    r.gateNet += net(autoOff) - net(individualOff)
    r.gateExpected += autoOff.expectedCents - individualOff.expectedCents
    r.stageNet += net(auto) - net(stage)
    r.exploreLoss += net(autoOff) - net(auto)
    r.priorLoss += net(individualOff) - net(individual)
  }
  return {
    result,
    visit,
    nextRound() {
      seen.clear()
      result.enabledByRound.push([])
    },
  }
}
