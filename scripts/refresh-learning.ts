// Run after the daily feedback import, or on idle days with no new labels.
// Update active snapshots and weekly checks. Never reassign, re-settle or send.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { check, halfLifeDays, modelWindow, monitorWindow, usesReceipts } from '../lib/domain'
import { report } from '../lib/monitoring'
import { matureCutoff, refreshLearning } from '../lib/learning'
import { Store } from '../lib/store'

const file = resolve(process.env.DECISION_DIR || '.data', 'test.sqlite')
check(existsSync(file), 'MISSING_TEST_DATABASE')
const s = new Store('test', file)
try {
  const refreshed = s.tx(() => {
    const now = s.now()
    let count = 0,
      monitored = 0
    for (const b of s.all('binding')) {
      if (now < b.start) continue
      const cutoff = matureCutoff(now, modelWindow(b.config))
      const checkDue =
        b.config.monitor &&
        report(s, b.id)?.cutoff !==
          Math.min(matureCutoff(now, monitorWindow(b.config)), matureCutoff(b.end, 0))
      // Pure cumulative net strategies can receive all labels before the
      // decision day closes. Refresh their guard and expire donor priors
      // even on idle days.
      const evidenceDue =
        (usesReceipts(b.config) ||
          b.config.revenue?.payGuard?.autoCorrect ||
          b.config.revenue?.uplift?.v250?.donorId) &&
        b.end > now
      if (
        !checkDue &&
        !evidenceDue &&
        ((!b.warmStart && b.config.learning !== 'recent') || b.end <= now)
      )
        continue
      const previous = s.model(b.id)
      const warmDue = previous.warm && previous.warm.stage !== 'local' && previous.warm.cutoff !== cutoff
      if (!checkDue && !evidenceDue && !warmDue && (!previous.n || b.config.learning !== 'recent'))
        continue
      if (
        !checkDue &&
        !evidenceDue &&
        !warmDue &&
        previous.decay?.cutoff === cutoff &&
        previous.decay.halfLifeDays === halfLifeDays
      )
        continue
      refreshLearning(s, b)
      if (checkDue) monitored++
      if (s.model(b.id).id !== previous.id) count++
    }
    return { refreshed: count, monitored }
  })
  console.log(JSON.stringify(refreshed))
} finally {
  s.db.close()
}
