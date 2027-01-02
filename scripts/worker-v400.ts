import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Store } from '../lib/store'
import { tick } from '../lib/commercial-worker'
import { DomainError } from '../lib/domain'
async function main() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  process.env.DECISION_DIR = resolve(process.env.DECISION_DIR || '.data/v400-1772')
  process.env.TA_PROFILE_ENABLED = 'no'
  process.env.TA_TEST_ENABLED = 'no'
  const s = new Store('test')
  const watch = process.argv.includes('--watch')
  try {
    do {
      try {
        const raw = process.env.V400_RELEASE_APPROVAL
        const result = await tick(s, { force: !watch, approval: raw ? JSON.parse(raw) : undefined })
        if (result.length || !watch) console.log(JSON.stringify(result))
        if (!watch && result.some((r) => r.cycle.error || r.cycle.pending || r.releaseError))
          process.exitCode = 1
      } catch (e) {
        console.error(e instanceof DomainError ? e.code : 'WORKER_FAILED')
        if (!watch) process.exitCode = 1
      }
      if (watch) await sleep(60000)
    } while (watch)
  } finally {
    s.db.close()
  }
}
main().catch(() => {
  console.error('WORKER_START_FAILED')
  process.exitCode = 1
})
