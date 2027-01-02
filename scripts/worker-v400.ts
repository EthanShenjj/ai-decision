import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Store } from '../lib/store'
import { cycleState } from '../lib/commercial-center'
import { tick } from '../lib/commercial-worker'
import { DomainError } from '../lib/domain'
async function main() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  const v44 = process.argv.includes('--v440')
  const v43 = v44 || process.argv.includes('--v430')
  const v42 = v43 || process.argv.includes('--v420')
  const v41 = v42 || process.argv.includes('--v410')
  process.env.DECISION_DIR = resolve(
    process.env.DECISION_DIR ||
      (v44
        ? '.data/v440-1772'
        : v43
          ? '.data/v430-1772'
          : v42
            ? '.data/v420-1772'
            : v41
              ? '.data/v410-1772'
              : '.data/v400-1772'),
  )
  // Only an explicitly enabled V4.4 watcher may validate the same receiver
  // settings as the server. The worker itself never invokes writeProfile.
  if (!v44 || !process.argv.includes('--watch') || process.env.V440_OPERATIONS !== 'yes')
    process.env.TA_PROFILE_ENABLED = 'no'
  process.env.TA_TEST_ENABLED = 'no'
  const s = new Store('test')
  const watch = process.argv.includes('--watch')
  try {
    if (v41 && process.argv.includes('--status')) {
      console.log(
        JSON.stringify(
          s
            .all('binding')
            .filter((b) =>
              v44
                ? b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey?.sequence
                : v43
                  ? b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
                  : v42
                    ? b.config.experiment?.optimization?.intelligence?.program?.autopilot
                    : b.config.experiment?.optimization?.intelligence?.program?.adaptive,
            )
            .map((b) => {
              const last = cycleState(s, b)
              return {
                binding: b.id,
                run: b.config.run,
                last,
                ...(v42 && {
                  heartbeat:
                    s.get('clock', 'watch', v44 ? 'worker44' : v43 ? 'worker43' : 'worker42') ?? null,
                  alert: s.get('meta', b.id, 'alert42') || null,
                  sequence: s.get('clock', b.id, 'cursor42') ?? 0,
                }),
                stale: !last || last.next + 60000 <= s.now(),
                due: !!s.get('clock', b.id, 'wake41') || !last || last.next <= s.now(),
              }
            }),
        ),
      )
      return
    }
    do {
      try {
        if (v42 && watch)
          s.tx(() => s.put('clock', 'watch', s.now(), v44 ? 'worker44' : v43 ? 'worker43' : 'worker42'))
        const raw = v44
          ? process.env.V440_RELEASE_APPROVAL
          : v43
            ? process.env.V430_RELEASE_APPROVAL
            : v42
              ? process.env.V420_RELEASE_APPROVAL
              : v41
                ? process.env.V410_RELEASE_APPROVAL
                : process.env.V400_RELEASE_APPROVAL
        const result = await tick(s, {
          force: !watch,
          only41: v41,
          only42: v42,
          only43: v43,
          only44: v44,
          approval: raw ? JSON.parse(raw) : undefined,
        })
        if (result.length || !watch) console.log(JSON.stringify(result))
        if (!watch && result.some((r) => r.cycle.error || r.cycle.pending || r.releaseError))
          process.exitCode = 1
      } catch (e) {
        console.error(e instanceof DomainError ? e.code : 'WORKER_FAILED')
        if (!watch) process.exitCode = 1
      }
      if (watch) await sleep(v41 ? 10000 : 60000)
    } while (watch)
  } finally {
    s.db.close()
  }
}
main().catch(() => {
  console.error('WORKER_START_FAILED')
  process.exitCode = 1
})
