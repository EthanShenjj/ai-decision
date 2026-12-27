// Read-only presets. The worker and the CLI simulator never import these results.
import mixed from '../docs/coffeebar-auto-mixed.json'
import base from '../docs/coffeebar-auto-base.json'
import weak from '../docs/coffeebar-auto-weak.json'
import strong from '../docs/coffeebar-auto-strong.json'
import higher from '../docs/coffeebar-auto-higher.json'
import lower from '../docs/coffeebar-auto-lower.json'
import type { EvaluationRun } from './evaluation'
import { analyze, pairedReplay } from './evaluation-report'

type Run = Extract<EvaluationRun, { kind: 'coffee' }>
export const autoMain = mixed as Run
export const autoArchive = new Map<Run, string>([
  [autoMain, '自动选择 · 混合差异'],
  [base as Run, '自动选择 · 原始场景'],
  [weak as Run, '自动选择 · 弱差异'],
  [strong as Run, '自动选择 · 明显差异'],
  [higher as Run, '自动选择 · 短信授权者自然购买率偏高'],
  [lower as Run, '自动选择 · 短信授权者自然购买率偏低'],
])

export function autoComparisons(primary: number, reference: number, confidence: number) {
  return Array.from(autoArchive, ([run, label]) => {
    const s = run.simulation
    const [live, , old, , off, oldOff] = s.replay
    return {
      run,
      name: label.replace('自动选择 · ', ''),
      paired: pairedReplay(s, primary, reference, confidence),
      trial: analyze(run, primary, reference, confidence).main,
      gateDelta: (off.sum - oldOff.sum) / s.rounds,
      priorLoss: (oldOff.sum - old.sum) / s.rounds,
      loss: (off.sum - live.sum) / s.rounds,
      priorCost: old.explorationCost! / s.rounds,
      cost: live.explorationCost! / s.rounds,
    }
  })
}
