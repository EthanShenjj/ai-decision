import { z } from 'zod'
import { check, key, player, type Binding } from './domain'
import { applyBatch } from './commercial-cycle'
import type { CycleState } from './commercial-center'
import { digest, type Store } from './store'

const page = z.strictObject({
  binding: player,
  run: key,
  after: z.number().int().nonnegative().safe(),
  more: z.boolean(),
  items: z
    .array(z.strictObject({ sequence: z.number().int().positive().safe(), job: z.unknown() }))
    .max(100),
})
// Optional operator-owned upstream adapter. GET no sensitive data from
// browser parameters. Only accept a configured HTTPS origin, no redirects.
export async function pull42(
  s: Store,
  b: Binding,
  url: string,
  token: string,
  request: typeof fetch = fetch,
) {
  check(
    b.config.experiment?.optimization?.intelligence?.program?.autopilot &&
      url.startsWith('https://') &&
      token.length >= 16,
    'V420_FEED_CONFIGURATION',
  )
  const cursor = () => s.get('clock', b.id, 'cursor42') ?? 0
  let count = 0
  const raw = s.get('meta', b.id, 'backfill41')
  const backlog = raw ? JSON.parse(raw) : { hermes: [], finance: [] }
  const pos = s.get('clock', b.id, 'backlog42') ?? 0
  const max = Math.max(backlog.hermes.length, backlog.finance.length)
  const offset = pos >= max ? 0 : pos
  const recovery = {
    hermes: backlog.hermes.slice(offset, offset + 500),
    finance: backlog.finance.slice(offset, offset + 500),
  }
  for (let i = 0; i < 10; i++) {
    const after = cursor()
    const result = await request(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        binding: b.id,
        run: b.config.run,
        source: b.config.source,
        after,
        limit: 100,
        ...(i === 0 && { recovery, alert: s.get('meta', b.id, 'alert42') || undefined }),
      }),
    })
    check(result.ok && result.body, 'V420_FEED_FAILED')
    const reader = result.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        check(size <= 2097152, 'V420_PAGE_SIZE')
        chunks.push(Buffer.from(value))
      }
    } finally {
      await reader.cancel()
    }
    const data = page.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    check(
      data.binding === b.id &&
        data.run === b.config.run &&
        data.after === after &&
        (!data.more || data.items.length),
      'V420_FEED_SCOPE',
    )
    for (const item of data.items) {
      const status = s.tx(() => {
        check(item.sequence === cursor() + 1, 'V420_FEED_GAP')
        const accepted = applyBatch(s, s.get('binding', b.id)!, item.job)
        if (accepted !== 'blocked') s.put('clock', b.id, item.sequence, 'cursor42')
        return accepted
      })
      check(status !== 'blocked', 'V420_BATCH_BLOCKED')
      if (status === 'accepted') count++
    }
    if (!data.more) {
      s.tx(() => {
        s.put('clock', b.id, s.now(), 'pulled42')
        s.put('clock', b.id, offset + 500, 'backlog42')
      })
      return count
    }
  }
  check(false, 'V420_FEED_BEHIND')
}
export function recordHealth42(s: Store, b: Binding, state: CycleState) {
  const error =
    state.error ??
    (state.pending
      ? 'BACKLOG'
      : s.get('meta', b.id, 'risk-stop')
        ? 'RISK_STOP'
        : state.recovery
          ? 'MISSING_EVIDENCE'
          : '')
  const previous = s.get('meta', b.id, 'alert42') ?? ''
  if (previous !== error) {
    s.put('meta', b.id, error, 'alert42')
    s.log(
      (b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
        ? 'V4.3 · '
        : 'V4.2 · ') + (error ? '运行告警 ' + error : '运行告警已恢复'),
      b.id,
    )
  }
  const slot = 'health42:' + b.id
  s.put(
    'meta',
    digest([state.at, b.id, state.model]),
    JSON.stringify({
      at: state.at,
      model: state.model,
      n: state.trained,
      alert: error,
      waiting: state.recovery ?? 0,
      status: state.status,
      failures: state.failures ?? 0,
    }),
    slot,
  )
  s.db
    .prepare(
      'DELETE FROM meta WHERE scope=? AND rowid NOT IN (SELECT rowid FROM meta WHERE scope=? ORDER BY rowid DESC LIMIT 512)',
    )
    .run(slot, slot)
}
