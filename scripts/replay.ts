import { defaults, Simulator, methods } from '../lib/simulator'
import { writeFileSync } from 'node:fs'
const runs = Array.from({ length: 10 }, (_, i) => {
  const simulation = new Simulator({ ...defaults, seed: i + 1 })
  for (let r = 0; r < 20; r++) simulation.step()
  return { seed: i + 1, rounds: simulation.report(), lastFive: simulation.report(5) }
})
const summary = methods.map((algorithm, i) => {
  const scores = runs.map((r) => r.lastFive[i].mean!)
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length
  const sd = Math.sqrt(scores.reduce((sum, x) => sum + (x - mean) ** 2, 0) / scores.length)
  const groups = [0, 1].map((g) => {
    const counts = [0, 1, 2].map((j) => runs.reduce((n, r) => n + r.lastFive[i].counts[g][j], 0))
    return counts.map((n) => n / counts.reduce((a, b) => a + b))
  })
  return { algorithm, mean, sd, groups }
})
console.log(summary)
writeFileSync('docs/replay.json', JSON.stringify({ summary, runs }, null, 2) + '\n')
