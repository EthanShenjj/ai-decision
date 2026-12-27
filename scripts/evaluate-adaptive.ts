// No policy tuning in this script. Use the archived seeds as a regression
// check only, and always report every round of the separate validation set.
import { writeFileSync } from 'node:fs'
import { adaptiveConfig, defaultConfig, type CoffeeConfig } from '../lib/evaluation'
import { runCoffee } from '../lib/evaluation-run'

const configs: Record<string, CoffeeConfig> = {
  validation: adaptiveConfig,
  original: { ...adaptiveConfig, seed: defaultConfig.seed, rounds: defaultConfig.rounds },
  higher: { ...adaptiveConfig, seed: 60000000, rounds: 20, scenario: 'higher' },
  lower: { ...adaptiveConfig, seed: 60000000, rounds: 20, scenario: 'lower' },
}
for (const [name, config] of Object.entries(configs)) {
  const run = runCoffee(config, (n) => {
    if (n % 20 === 0) console.log(name, n, config.rounds)
  })
  writeFileSync('docs/coffeebar-adaptive-' + name + '.json', JSON.stringify(run, null, 2) + '\n')
}
