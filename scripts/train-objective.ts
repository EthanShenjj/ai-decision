import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { deepStrictEqual } from 'node:assert'
import { study, weeklyModels } from '../lib/coffee-lifetime'
import { fitRetention, retentionPolicy } from '../lib/coffee-objective'
import { retentionDefaults } from '../lib/retention-objective'
import { randomGroups } from '../lib/evaluation'
const root = '.data/coffeebar/'
const dir = root + 'objective/'
mkdirSync(dir, { recursive: true })
const split = randomGroups(study.n, 3, study.split)
const ids = split.flatMap((k, i) => (k === 0 ? [i] : []))
const frozen = root + 'lifetime/snapshots.json'
const old = weeklyModels(study.seed, study.warm, ids)
if (existsSync(frozen))
  deepStrictEqual(JSON.parse(JSON.stringify(old)), JSON.parse(readFileSync(frozen, 'utf8')))
console.log('Reconstructed original policy', old.models.length, old.models[0].trained)
const head = fitRetention()
console.log('Independent calibration', head.risk)
const current = weeklyModels(study.seed, study.warm, ids, retentionPolicy(head))
deepStrictEqual(current.models[0].params, old.models[0].params)
console.log(
  'New weekly sample sizes',
  current.models.map((m) => m.trained),
)
writeFileSync(
  dir + 'snapshots.json',
  JSON.stringify({ study, weights: retentionDefaults, head, old, current }, null, 2) + '\n',
)
