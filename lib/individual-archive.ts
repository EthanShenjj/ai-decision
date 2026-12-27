// Precomputed results for the assessment center and the offline report.
// Keep this module out of the simulator, which generates these very files.
import main from '../docs/coffeebar-individual-validation.json'
import historical from '../docs/coffeebar-individual-historical.json'
import weak from '../docs/coffeebar-individual-weak.json'
import placebo from '../docs/coffeebar-individual-placebo.json'
import original from '../docs/coffeebar-individual-original.json'
import type { EvaluationRun } from './evaluation'
import { pairedReplay } from './evaluation-report'

type Study = Extract<EvaluationRun, { kind: 'coffee' }>
export const validation = main as Study
export const individualStudies = new Map<Study, string>([
  [validation, '个体验证'],
  [historical as Study, '原场景复测'],
  [weak as Study, '弱差异复测'],
  [placebo as Study, '无差异复测'],
  [original as Study, '早期样本复测'],
])

export function comparisons(confidence: number) {
  const results = []
  for (const [run, label] of individualStudies) {
    const sim = run.simulation
    // All five studies retain the same six arms in the same order.
    for (const [i, j] of [
      [0, 1],
      [0, 3],
      [0, 2],
      [4, 1],
      [4, 3],
      [4, 5],
    ]) {
      results.push({
        label,
        seed: run.seed,
        strategy: sim.replay[i].name,
        baseline: sim.replay[j].name,
        comparison: pairedReplay(sim, i, j, confidence),
        primary: i === 0 && j === 1,
        secondary: run === validation && i === 0 && j === 3,
      })
    }
  }
  return results
}
