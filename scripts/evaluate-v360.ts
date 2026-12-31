// Synthetic model stress test only. No project queries, model promotion or
// channel writes. The last batch is never used to fit or calibrate a head.
import assert from 'node:assert/strict'
import { learningCoffeebarExperiment } from '../lib/coffeebar-v310'
import { random } from '../lib/engine'
import { fitValueModel, scoreValue, type ValueSample } from '../lib/value-model'

const trials = Number(process.argv[2] ?? 100)
assert(Number.isInteger(trials) && trials >= 1 && trials <= 10000, '请输入 1 到 10000 之间的模拟轮次')
const seed = 3601772
const candidates = ['normal', 'member', 'cart', 'no_action']
const batches = [
  { n: 360, rate: 0.3 },
  { n: 320, rate: 0.2 },
  { n: 280, rate: 0.15 },
  { n: 240, rate: 0.1 },
]
const scenes = [
  'preference',
  'no_effect',
  'sparse',
  'refund_reversal',
  'single_large_order',
  'high_fee',
] as const
type Scene = (typeof scenes)[number]
type Pair = { vsManual: number; vsHoldout: number }
const last = batches.length - 1
const ticket = 300
const features = (loyal: boolean) => ({ member_progress: loyal ? 75 : 25 })

function probability(scene: Scene, action: string, loyal: boolean) {
  if (scene === 'no_effect') return 0.3
  if (scene === 'sparse') return 0.0025
  if (action === 'normal') return 0.3
  if (action === 'no_action') return 0.25
  return action === (loyal ? 'member' : 'cart') ? 0.78 : 0.15
}

// In the reversal scene all personalized sales are fully refunded in the
// evaluation period. The outlier is contamination in its final ledger only.
const returned = (scene: Scene, batch: number, action: string) =>
  scene === 'refund_reversal' && batch === last && (action === 'member' || action === 'cart')
const avg = (values: Pair[]) => {
  const mean = (name: keyof Pair) =>
    Number((values.reduce((sum, r) => sum + r[name], 0) / values.length).toFixed(3))
  return values.length
    ? { n: values.length, vsManual: mean('vsManual'), vsHoldout: mean('vsHoldout') }
    : null
}

function evaluate(scene: Scene) {
  const p = learningCoffeebarExperiment()
  const sendCostCents = scene === 'no_effect' ? 0 : 5
  const aiCostCents = scene === 'high_fee' ? 250 : scene === 'no_effect' ? 0 : 3
  p.experiment!.economics = { sendCostCents, aiCostCents }
  const cost = (action: string) => (action === 'no_action' ? 0 : sendCostCents)
  const value = (action: string, loyal: boolean) =>
    (returned(scene, last, action) ? 0 : ticket * probability(scene, action, loyal)) - cost(action)

  const validation: Pair[] = [],
    truth: Pair[] = [],
    accepted: Pair[] = []
  let ready = 0,
    passed = 0
  for (let trial = 0; trial < trials; trial++) {
    // Paired scenarios share preferences, assignment and latent uniforms.
    const draw = random(seed + trial)
    const rows: ValueSample[] = []
    for (const [batch, { n, rate }] of batches.entries()) {
      for (let i = 0; i < n; i++) {
        const loyal = draw() < 0.5
        const action = candidates[Math.floor(draw() * candidates.length)]
        let grossCents = draw() < probability(scene, action, loyal) ? ticket : 0
        if (scene === 'single_large_order' && batch === last && i === 0) grossCents = 10_000_000
        rows.push({
          batch,
          candidates,
          action,
          baseline: 'normal',
          features: features(loyal),
          probeRate: rate,
          converted: false,
          grossCents,
          netCents: (returned(scene, batch, action) ? 0 : grossCents) - cost(action),
        })
      }
    }
    const layer = fitValueModel(p, rows).strata[JSON.stringify(candidates)]
    if (!layer.ready) continue
    ready++
    // Integrate the actual learned policy over the two equiprobable
    // contexts using the known, clean evaluation-period response surface.
    const actual = { vsManual: 0, vsHoldout: 0 }
    for (const loyal of [true, false]) {
      const rec = scoreValue(p, layer, features(loyal), 'normal')
      const expected = value(rec.recommended, loyal) - aiCostCents
      actual.vsManual += 0.5 * (expected - value('normal', loyal))
      actual.vsHoldout += 0.5 * (expected - value('no_action', loyal))
    }
    const { vsManual, vsHoldout } = layer.validation
    if (vsManual != null && vsHoldout != null) {
      validation.push({ vsManual, vsHoldout })
      truth.push(actual)
    }
    if (layer.passed) {
      passed++
      accepted.push(actual)
    }
  }
  return {
    scene,
    sendCostCents,
    aiCostCents,
    ready,
    shadowRate: ready / trials,
    passed,
    offlinePassRate: passed / trials,
    heldOutEstimate: avg(validation),
    pairedGroundTruth: avg(truth),
    acceptedGroundTruth: avg(accepted),
  }
}
console.log(
  JSON.stringify({
    source: 'synthetic',
    scope: '合成压力测试，结果为每人增量净收益（分），不代表 1772 项目效果或上线授权',
    seed,
    trials,
    ticketCents: ticket,
    batches,
    probeSamplesPerTrial: batches.reduce((s, b) => s + b.n, 0),
    fitBatches: [0, 1],
    calibrationBatch: 2,
    validationBatch: 3,
    notes: '通过率分母为全部模拟。真实合成值按相同可评估轮次的候选策略解析计算，证据不足时留空。',
  }),
)
for (const scene of scenes) console.log(JSON.stringify(evaluate(scene)))
