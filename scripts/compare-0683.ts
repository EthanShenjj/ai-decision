// Offline, synthetic counterfactuals only. No access to TA, the workbench database or Hermes.
import assert from 'node:assert/strict'
import { choose, random, train, type Sample } from '../lib/engine'
import { flowPolicy, routes } from '../lib/flow-0683'
import { writeFileSync, readFileSync } from 'node:fs'

const policy = flowPolicy('Compare')
const rates = [
  [12, 20, 12, 10],
  [12, 12, 24, 10],
]
const steps = [0, 100, 500, 2000]
const repeats = 10,
  size = 1000
const actionIndex = (id: string) => routes.findIndex((x) => x.id === id)
function row(g: number, hidden: boolean) {
  return {
    webhook_allowed: true,
    email_allowed: true,
    logins_30d: 0,
    member_progress: hidden ? null : g ? 90 : 10,
  }
}
const results = []
for (const hidden of [false, true]) {
  const histories: Sample[][] = []
  for (let run = 0; run < repeats; run++) {
    const rng = random(683 + run)
    const samples: Sample[] = []
    for (let i = 0; i < steps.at(-1)!; i++) {
      const g = i % 2
      const { action, x } = choose(
        { ...policy, algorithm: 'random' },
        row(g, hidden),
        { id: 'log', params: {} },
        Math.floor(rng() * 2 ** 32),
      )
      samples.push({ action, x, value: Number(rng() * 100 < rates[g][actionIndex(action)]) })
    }
    histories.push(samples)
  }
  for (const n of steps) {
    const counts = () => [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]
    const personal = counts(),
      global = counts()
    for (let run = 0; run < repeats; run++) {
      const samples = histories[run].slice(0, n)
      for (const algorithm of ['contextual', 'thompson'] as const) {
        const model = { id: 'demo', params: train(algorithm, samples) }
        const bucket = algorithm === 'contextual' ? personal : global
        for (let i = 0; i < size; i++) {
          const group = i % 2
          // Match seeds across groups, so differences require a visible feature.
          const { action } = choose(
            { ...policy, algorithm },
            row(group, hidden),
            model,
            500000 + run * size + Math.floor(i / 2),
          )
          bucket[group][actionIndex(action)]++
        }
      }
    }
    const pooled = (m: number[][]) => m[0].map((x, j) => (x + m[1][j]) / 2)
    const sameMix = [pooled(personal), pooled(personal)]
    const bestFixed = rates[0].map((_, j) => (j === 2 ? (size * repeats) / 2 : 0))
    const equal = [0, 1].map(() => routes.map(() => (size * repeats) / 8))
    const scenarios = { equal, global, sameMix, personal, best: [bestFixed, bestFixed] }
    const metrics = Object.entries(scenarios).map(([id, m]) => {
      const mix = pooled(m).map((v) => v * 2)
      assert.equal(
        mix.reduce((a, b) => a + b),
        size * repeats,
      )
      const score =
        m.reduce((total, v, g) => total + v.reduce((s, c, j) => s + c * rates[g][j], 0), 0) /
        (size * repeats)
      return { id, score, mix, contacts: size * repeats - mix[3] }
    })
    if (hidden) assert.equal(metrics[2].score, metrics[3].score)
    assert.equal(metrics[2].contacts, metrics[3].contacts)
    results.push({ hidden, n, metrics, personal })
    console.log(
      hidden ? 'hidden' : 'visible',
      n,
      metrics.map((x) => x.score.toFixed(3)),
      metrics[3].mix,
    )
  }
}
const html = readFileSync('scripts/compare-0683.html', 'utf8')
writeFileSync('docs/compare-0683.html', html.replace('/*RESULTS*/null', JSON.stringify(results)))
