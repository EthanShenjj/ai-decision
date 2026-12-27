import { writeFileSync } from 'node:fs'
import { studies } from '../lib/individual-study'
import { runCoffee } from '../lib/evaluation-run'
import { analyze, pairedReplay } from '../lib/evaluation-report'

const selected = process.argv.slice(2)
if (selected.some((name) => !Object.hasOwn(studies, name))) throw Error('未知实验名')
for (const [name, config] of Object.entries(studies)) {
  if (selected.length && !selected.includes(name)) continue
  const run = runCoffee(config, (n) => {
    if (n === 1 || n % 10 === 0) console.log(name, n, config.rounds)
  })
  const sim = run.simulation!
  writeFileSync('docs/coffeebar-individual-' + name + '.json', JSON.stringify(run, null, 2) + '\n')
  for (const [i, j] of [
    [0, 1],
    [0, 2],
    [0, 3],
    [4, 1],
    [4, 5],
  ]) {
    const { wins, ties, losses, test, mean, verdict } = pairedReplay(sim, i, j, 0.95)
    const rct = analyze(run, i, j, 0.95).main
    console.log(
      name,
      config.ids[i],
      config.ids[j],
      wins,
      ties,
      losses,
      verdict,
      [mean, test?.low, test?.high, rct.delta, rct.test?.low, rct.test?.high]
        .map((x) => (x == null ? '—' : (x / 100).toFixed(4)))
        .join(' '),
    )
  }
}
