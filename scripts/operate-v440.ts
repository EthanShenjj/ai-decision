import { resolve } from 'node:path'
import { Store } from '../lib/store'
import { check, DomainError } from '../lib/domain'
import { operate43 } from '../lib/ops43'
async function main() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  process.env.DECISION_DIR = resolve(process.env.DECISION_DIR || '.data/v440-1772')
  const s = new Store('test')
  try {
    const [op = 'inspect', approval] = process.argv.slice(2)
    const matches = s
      .all('binding')
      .filter((x) => x.config.run === (process.env.V440_RUN || 'CB0682_V44_R01'))
    check(matches.length === 1, 'V440_BINDING')
    return await operate43(s, matches[0], { op, approval })
  } finally {
    s.db.close()
  }
}
main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    console.error(e instanceof DomainError ? e.code : 'V440_OPERATION_FAILED')
    process.exitCode = 1
  })
