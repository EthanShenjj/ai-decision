import { existsSync, readdirSync, lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DomainError } from '../lib/domain'
import { Store } from '../lib/store'
import { cli } from '../lib/ta'
import { loginReader } from '../lib/login-query'
import { monitor, recordFailure, syncLogins } from '../lib/login-feedback'
import { pool } from '../lib/login-model'
import { syncCoffeebar } from '../lib/coffeebar-sync'
import { isCoffeebarExperiment } from '../lib/coffeebar-v310'
import { feedbackHealth, trackFeedback } from '../lib/feedback-monitor'

// A versioned setup registers an isolated workspace by creating its database.
// Never follow links or scan unversioned snapshots / historical backups.
function workspaces(root: string) {
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (d) => d.isDirectory() && /^v[0-9]{3}-1772$/.test(d.name) && Number(d.name.slice(1, 4)) >= 330,
    )
    .map((d) => d.name)
    .filter((dir) => {
      const file = join(root, dir, 'test.sqlite')
      return existsSync(file) && lstatSync(file).isFile()
    })
    .sort()
}

async function main() {
  process.umask(0o077)
  if (process.argv.includes('--launch-agent')) {
    try {
      process.chdir(resolve(dirname(process.argv[1]), '..'))
    } catch {
      throw new DomainError('LOGIN_PROJECT_UNREADABLE')
    }
  }
  const root = resolve(process.env.DECISION_DIR || '.data')
  const db = join(root, 'test.sqlite')
  if (!existsSync(db)) throw new DomainError('MISSING_TEST_DATABASE')
  const workbench = new Store('test', db)
  const copies: Store[] = []
  const lease = pool + '_lease'
  const start = Date.now()
  let claimed = false
  try {
    const jobs = workspaces(root)
    if (workbench.all('binding').some((b) => isCoffeebarExperiment(b.config))) jobs.unshift('workbench')
    if (process.argv.includes('--status')) {
      const tasks = [...jobs, 'shared-logins'].map((task) => feedbackHealth(workbench, task))
      console.log(
        JSON.stringify({ ...(monitor(workbench) ?? { status: 'not_started' }), tasks }, null, 2),
      )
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
    if (jobs.length && existsSync('.env.local')) process.loadEnvFile('.env.local')
    let partial = false
    // Paused and completed rounds still need late payment and login corrections.
    for (const dir of jobs) {
      try {
        const verification = await trackFeedback(workbench, dir, 'TA_SYNC_FAILED', async () => {
          const db = dir === 'workbench' ? workbench : new Store('test', join(root, dir, 'test.sqlite'))
          try {
            const result = await syncCoffeebar(db)
            // Each individual source already retried transient reads. Do not
            // repeat other successful reads when just one of them failed.
            if (!result || result.error) {
              console.error(JSON.stringify({ dir, error: result?.error || 'MISSING_EXPERIMENT' }))
              throw new DomainError('EXPERIMENT_FEEDBACK_FAILED')
            }
            return result
          } finally {
            if (db !== workbench) db.db.close()
          }
        })
        console.log(JSON.stringify({ dir, verification }))
      } catch (e) {
        partial = true
        console.error(
          JSON.stringify({ dir, error: e instanceof DomainError ? e.code : 'TA_SYNC_FAILED' }),
        )
      }
    }
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^CB0682_LIVE_[0-9]{10}$/.test(dir.name)) continue
      const file = join(root, dir.name, 'test.sqlite')
      if (!existsSync(file) || !lstatSync(file).isFile()) continue
      copies.push(new Store('test', file))
    }
    const report = await trackFeedback(workbench, 'shared-logins', 'LOGIN_WORKER_FAILED', () =>
      syncLogins(
        workbench,
        copies,
        loginReader((args) => cli(args, 145_000)),
      ),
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
    if (partial) throw new DomainError('PARTIAL_FEEDBACK_FAILURE')
  } catch (error) {
    const code = error instanceof DomainError ? error.code : 'LOGIN_WORKER_FAILED'
    if (claimed && code !== 'PARTIAL_FEEDBACK_FAILURE') recordFailure(workbench, code)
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
