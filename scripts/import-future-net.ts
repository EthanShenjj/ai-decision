// node --import tsx scripts/import-future-net.ts simulation|test labels.json
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { check } from '../lib/domain'
import { importFutureNets } from '../lib/learning'
import { Store } from '../lib/store'

const [env, path] = process.argv.slice(2)
check((env === 'simulation' || env === 'test') && path, 'EXPECTED_ENV_AND_JSON_FILE')
const file = resolve(process.env.DECISION_DIR || '.data', env + '.sqlite')
check(existsSync(file), 'MISSING_DATABASE')
const labels: unknown = JSON.parse(readFileSync(path, 'utf8'))
const s = new Store(env, file)
try {
  console.log(JSON.stringify(importFutureNets(s, labels)))
} finally {
  s.db.close()
}
