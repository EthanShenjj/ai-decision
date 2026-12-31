import { existsSync, readdirSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DomainError } from '../lib/domain'
import { Store } from '../lib/store'
import { cli } from '../lib/ta'
import { loginReader } from '../lib/login-query'
import { monitor, recordFailure, syncLogins } from '../lib/login-feedback'
import { pool } from '../lib/login-model'
import { syncCoffeebar } from '../lib/coffeebar-sync'
import { isCoffeebarExperiment } from '../lib/coffeebar-v310'

async function main() {
  process.umask(0o077)
  const root = resolve(process.env.DECISION_DIR || '.data')
  const db = join(root, 'test.sqlite')
  if (!existsSync(db)) throw new DomainError('MISSING_TEST_DATABASE')
  const workbench = new Store('test', db)
  const copies: Store[] = []
  const lease = pool + '_lease'
  const start = Date.now()
  let claimed = false
  try {
    if (process.argv.includes('--status')) {
      console.log(JSON.stringify(monitor(workbench) ?? { status: 'not_started' }, null, 2))
      return
    }
    claimed = workbench.tx(() => {
      const prior = workbench.get('clock', lease)
      if (prior && start - prior < 15 * 60_000) return false
      workbench.put('clock', lease, start)
      return true
    })
    if (!claimed) {
      console.log('LOGIN_ALREADY_RUNNING')
      return
    }
    // The existing LaunchAgent does not load Next.js environment files.
    if (workbench.all('binding').some((b) => isCoffeebarExperiment(b.config))) {
      if (existsSync('.env.local')) process.loadEnvFile('.env.local')
      const experiment = await syncCoffeebar(workbench).catch((e) => ({
        error: e instanceof DomainError ? e.code : 'TA_SYNC_FAILED',
      }))
      console.log(JSON.stringify({ experiment }))
    }
    // The isolated verification workbench must continue polling after its receiver stops.
    for (const dir of ['v330-1772', 'v340-1772']) {
      const isolated = join(root, dir, 'test.sqlite')
      if (existsSync(isolated) && lstatSync(isolated).isFile()) {
        if (existsSync('.env.local')) process.loadEnvFile('.env.local')
        const verification = new Store('test', isolated)
        try {
          const result = await syncCoffeebar(verification).catch((e) => ({
            error: e instanceof DomainError ? e.code : 'TA_SYNC_FAILED',
          }))
          console.log(JSON.stringify({ dir, verification: result }))
        } finally {
          verification.db.close()
        }
      }
    }
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^CB0682_LIVE_[0-9]{10}$/.test(dir.name)) continue
      const file = join(root, dir.name, 'test.sqlite')
      if (!existsSync(file) || !lstatSync(file).isFile()) continue
      copies.push(new Store('test', file))
    }
    const report = await syncLogins(
      workbench,
      copies,
      loginReader((args) => cli(args, 145_000)),
    )
    console.log(
      JSON.stringify({
        checked: new Date(report.checked).toISOString(),
        decisions: report.rows.length,
        hits: report.rows.filter((r) => r.first != null).length,
        samples: report.samples,
        model: report.model,
        skipped: report.skipped,
      }),
    )
  } catch (error) {
    const code = error instanceof DomainError ? error.code : 'LOGIN_WORKER_FAILED'
    if (claimed) recordFailure(workbench, code)
    throw new DomainError(code)
  } finally {
    if (claimed)
      workbench.db
        .prepare('DELETE FROM clock WHERE id=? AND scope=? AND data=?')
        .run(lease, '', String(start))
    for (const s of copies) s.db.close()
    workbench.db.close()
  }
}
main().catch((error) => {
  console.error(
    new Date().toISOString(),
    error instanceof DomainError ? error.code : 'LOGIN_START_FAILED',
  )
  process.exitCode = 1
})
