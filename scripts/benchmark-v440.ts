import { demoProgram } from '../lib/commercial-demo'
import { autopilotDefaults, journeyDefaults, sequenceDefaults } from '../lib/domain'
import { fitValueModel, scoreValue, type ValueSample } from '../lib/value-model'

// Paired synthetic worlds. The fit never sees the final evaluator's expected
// rewards. Only the choice of first action is benchmarked, not release volume.
const scenes = [
  '偏好可预测',
  '无偏好',
  '低付费',
  '冷启动',
  '校准期反转',
  '上线后反转',
  '高补贴',
  '高退款',
  '高自然率',
  '客单价差异',
]
function world(scene: string, id: string, high: boolean, phase: number) {
  const reversed = (scene === '校准期反转' && phase >= 2) || (scene === '上线后反转' && phase >= 4)
  const good = id === (high !== reversed ? 'member' : 'cart')
  const contact = id !== 'no_action'
  const chance =
    scene === '无偏好'
      ? 0.25
      : scene === '高自然率'
        ? 0.65 + (good ? 0.03 : 0)
        : scene === '客单价差异'
          ? 0.35
          : 0.15 + (contact ? 0.06 : 0) + (good ? 0.42 : 0)
  const pay = scene === '低付费' ? chance / 130 : chance
  const amount = scene === '客单价差异' && good ? 900 : 400
  const refund = scene === '高退款' && good ? 0.86 : 0
  const cost = (contact ? 5 : 0) + (scene === '高补贴' && good ? 240 : 0)
  return { pay, amount, refund, cost, net: pay * amount * (1 - refund) - cost }
}
function trial(scene: string, seed: number) {
  let state = seed
  const rand = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32
  const p = demoProgram(),
    cfg = p.experiment!.optimization!.intelligence!.program!
  cfg.adaptive = true
  cfg.autopilot = { ...autopilotDefaults, journey: { ...journeyDefaults } }
  const candidates = p.actions.map((a) => a.id)
  const profile = (high: boolean) => ({
    member_progress: high ? 85 : 15,
    login_count_30d: 1,
    menu_allowed: true,
    cart_allowed: true,
    member_allowed: true,
  })
  const rows: ValueSample[] = Array.from({ length: scene === '冷启动' ? 100 : 1600 }, (_, i) => {
    const batch = i % 4,
      action = candidates[Math.floor(rand() * candidates.length)],
      high = rand() < 0.5
    const x = world(scene, action, high, batch)
    const grossCents = rand() < x.pay ? x.amount : 0,
      revenueCents = rand() < x.refund ? 0 : grossCents
    return {
      batch,
      features: profile(high),
      candidates,
      action,
      baseline: 'normal',
      probeRate: 0.3,
      inclusion: 0.3 / candidates.length,
      converted: grossCents > 0,
      grossCents,
      revenueCents,
      netCents: revenueCents - x.cost,
    }
  })
  const mean = (fn: (h: boolean) => number) => (fn(true) + fn(false)) / 2
  function score(v44: boolean) {
    if (v44) cfg.autopilot!.journey!.sequence = { ...sequenceDefaults, maxSteps: 1 }
    const layer = fitValueModel(p, rows).strata[JSON.stringify(candidates)]
    const value = mean((high) => {
      const chosen = layer.passed ? scoreValue(p, layer, profile(high), 'normal').recommended : 'normal'
      return world(scene, chosen, high, 4).net - p.experiment!.economics!.aiCostCents!
    })
    return { value, passed: layer.passed }
  }
  const old = score(false),
    now = score(true)
  return {
    v43: old.value,
    v44: now.value,
    passed43: Number(old.passed),
    passed44: Number(now.passed),
    manual: mean((high) => world(scene, 'normal', high, 4).net),
    uniform: mean(
      (high) =>
        candidates.reduce((sum, id) => sum + world(scene, id, high, 4).net / candidates.length, 0) -
        p.experiment!.economics!.aiCostCents!,
    ),
    holdout: mean((high) => world(scene, 'no_action', high, 4).net),
  }
}
const seeds = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010]
const result = scenes.map((scene) => {
  const xs = seeds.map((i) => trial(scene, i))
  const avg = (key: keyof (typeof xs)[number]) =>
    Number((xs.reduce((a, x) => a + x[key], 0) / xs.length).toFixed(3))
  return {
    scene,
    v43: avg('v43'),
    v44: avg('v44'),
    manual: avg('manual'),
    uniform: avg('uniform'),
    holdout: avg('holdout'),
    passed43: avg('passed43'),
    passed44: avg('passed44'),
    wins: xs.filter((x) => x.v44 > x.v43).length,
    losses: xs.filter((x) => x.v44 < x.v43).length,
  }
})
console.log(JSON.stringify({ source: 'synthetic', unit: 'cents per user', seeds, result }))
