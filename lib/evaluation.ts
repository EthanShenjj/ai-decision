import { random } from './engine'
import type { CoffeeArm } from './evaluation-coffee'
import type { CoffeeScenario } from './coffeebar-simulation'

export const coffeeNames: Record<CoffeeArm, string> = {
  uplift: '因果 AI（关闭探索）',
  stage: '分群最优',
  rules: '固定运营规则',
  none: '全部不触达',
  explore10: '因果 AI（10% 探索）',
  personal: '原个性化策略',
  protected: '优化 AI（关闭探索）',
  adaptive: '优化 AI（自适应探索）',
  fine: '细分策略（阶段×行为）',
  individual: '个体 AI（自适应探索）',
  individualOff: '个体 AI（关闭探索）',
  auto: '自动 AI（自适应探索）',
  autoOff: '自动 AI（关闭探索）',
}
export const scenarioNames: Record<CoffeeScenario, string> = {
  base: '原始场景',
  higher: '短信授权者自然购买率较高',
  lower: '短信授权者自然购买率较低',
  heterogeneous: '同阶段响应差异',
  weak: '弱差异',
  placebo: '同阶段无差异（安慰剂）',
  mixed: '混合差异（各阶段不同）',
}
export type CoffeeConfig = { seed: number; scenario: CoffeeScenario; rounds: number; ids: CoffeeArm[] }
export const defaultConfig: CoffeeConfig = {
  seed: 20261226,
  scenario: 'base',
  rounds: 20,
  ids: ['uplift', 'stage', 'rules', 'none', 'explore10'],
}
export const adaptiveConfig: CoffeeConfig = {
  seed: 31000000,
  scenario: 'base',
  rounds: 100,
  ids: ['adaptive', 'stage', 'protected', 'explore10', 'uplift'],
}

// All monetary totals are in cents. sumSquares stores the second raw moment
// numerator of individual net outcomes, never the square of the group total.
export type ArmResult = {
  id: string
  name: string
  n: number
  sum: number
  sumSquares: number
  paid: number
  gross: number
  cost: number
}
export type ReplayArm = ArmResult & {
  eligible: number
  hits: number
  regret: number
  expected: number
  contacts?: number
  explorations?: number
  explorationCost?: number
}
export type Simulation = {
  differences?: import('./decision-differences').DifferenceArchive
  auto?: import('./auto-study').AutoStudy
  individual?: import('./individual-study').IndividualStudy
  scenario: CoffeeScenario
  rounds: number
  trained: number
  usable: number
  replay: ReplayArm[]
  segments: Record<string, ReplayArm[]>
  // Symmetric matrix, indexed in the same order as arms.
  sameAction: number[][]
  // One vector per independent training/test seed, in arm order, in cents.
  roundNet?: number[][]
}
export type EvaluationRun = { name: string; seed: number; arms: ArmResult[] } & (
  { kind: 'import'; simulation?: never } | { kind: 'coffee'; simulation: Simulation }
)

export function emptyArm(id: string, name: string): ArmResult {
  return { id, name, n: 0, sum: 0, sumSquares: 0, paid: 0, gross: 0, cost: 0 }
}
export function recordOutcome(arm: ArmResult, grossCents: number, costCents: number) {
  const net = grossCents - costCents
  arm.n++
  arm.sum += net
  arm.sumSquares += net * net
  arm.gross += grossCents
  arm.cost += costCents
  arm.paid += Number(grossCents > 0)
}

export function validSeed(seed: number) {
  return Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
}

// A random permutation of balanced labels assigns each sorted member exactly
// once. Randomize who gets the remainder, even when the list is smaller than
// two full blocks. Keep the assignment RNG separate from outcome generation.
export function randomGroups(n: number, count: number, seed: number): number[] {
  if (
    !Number.isSafeInteger(n) ||
    !Number.isInteger(count) ||
    count < 2 ||
    count > 6 ||
    n < count ||
    !validSeed(seed)
  )
    throw new RangeError('请确认成员数量、组数和种子')
  const rng = random(seed)
  function shuffle(values: number[]) {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[values[i], values[j]] = [values[j], values[i]]
    }
    return values
  }
  const order = shuffle(Array.from({ length: count }, (_, i) => i))
  return shuffle(Array.from({ length: n }, (_, i) => order[i % count]))
}
