import { writeFileSync } from 'node:fs'
import { autoStudies } from '../lib/auto-study'
import { runCoffeePaced } from '../lib/evaluation-run'
import { analyze, pairedReplay } from '../lib/evaluation-report'

async function main() {
  const selected = process.argv.slice(2)
  if (selected.some((name) => !Object.hasOwn(autoStudies, name))) throw Error('未知实验名')
  for (const [name, config] of Object.entries(autoStudies)) {
    if (selected.length && !selected.includes(name)) continue
    const run = await runCoffeePaced(config, (n) => {
      if (n === 1 || n % 10 === 0) console.log(name, n, config.rounds)
    })
    const s = run.simulation!
    writeFileSync('docs/coffeebar-auto-' + name + '.json', JSON.stringify(run, null, 2) + '\n')
    for (const [i, j] of [
      [0, 1],
      [0, 2],
      [0, 3],
      [4, 1],
      [4, 5],
    ]) {
      const a = pairedReplay(s, i, j, 0.95),
        b = analyze(run, i, j, 0.95).main
      console.log(
        name,
        config.ids[i],
        config.ids[j],
        a.wins,
        a.ties,
        a.losses,
        a.verdict,
        [a.mean, a.test?.low, a.test?.high, b.delta, b.test?.low, b.test?.high]
          .map((x) => (x == null ? '—' : (x / 100).toFixed(4)))
          .join(' '),
      )
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
