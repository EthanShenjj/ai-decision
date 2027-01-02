import { resolve } from 'node:path'
import { Store } from '../lib/store'
import { check, DomainError } from '../lib/domain'
import { operate43 } from '../lib/ops43'
async function main() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  process.env.DECISION_DIR = resolve(process.env.DECISION_DIR || '.data/v430-1772')
  const s = new Store('test')
  try {
    const [op = 'inspect', approval] = process.argv.slice(2)
    const matches = s
      .all('binding')
      .filter((x) => x.config.run === (process.env.V430_RUN || 'CB0682_V43_R01'))
    check(matches.length === 1, 'V430_BINDING')
    return await operate43(s, matches[0], { op, approval })
  } finally {
    s.db.close()
  }
}
main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    console.error(e instanceof DomainError ? e.code : 'V430_OPERATION_FAILED')
    process.exitCode = 1
  })
