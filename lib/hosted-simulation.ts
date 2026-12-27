import { getStore, type SetOptions } from '@netlify/blobs'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { check } from './domain'
import { digest, Store } from './store'
import { initialize } from './workspace'

type Snapshots = {
  getWithMetadata(
    key: string,
    options: { type: 'arrayBuffer' },
  ): Promise<{ data: ArrayBuffer; etag?: string } | null>
  set(key: string, data: ArrayBuffer, options: SetOptions): Promise<{ modified: boolean }>
}

function snapshot(file: string) {
  // The last SQLite connection must close first so the WAL has been checkpointed.
  return new Uint8Array(gzipSync(readFileSync(file))).buffer
}

function snapshots() {
  return getStore({
    name: 'looptavi-simulations',
    consistency: 'strong',
    async fetch(input, init) {
      // Next can clone GET streams for deduplication. Cancelling just one branch on
      // a missing object stalls the SDK. Use an independent fetch and drain misses.
      const res = await fetch(input, { ...init, cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      if (res.status === 404 && res.body) {
        await res.arrayBuffer()
        return new Response(null, { status: 404, headers: res.headers })
      }
      return res
    },
  })
}

// Visitors share only the pristine built-in examples. Keep their generated IDs stable
// across cold starts and create a separate file only when a visitor makes a change.
async function examples(blobs: Snapshots, dir: string) {
  const key = 'examples-v1.1.sqlite.gz'
  const current = await blobs.getWithMetadata(key, { type: 'arrayBuffer' })
  if (current) return current.data
  const file = join(dir, 'seed.sqlite')
  const seed = new Store('simulation', file)
  try {
    initialize(seed)
  } finally {
    seed.db.close()
  }
  const data = snapshot(file)
  if ((await blobs.set(key, data, { onlyIfNew: true })).modified) return data
  const winner = await blobs.getWithMetadata(key, { type: 'arrayBuffer' })
  check(winner, 'WORKSPACE_UNAVAILABLE', '', 503)
  return winner.data
}

export async function hostedSimulation(
  req: Request,
  run: (s: Store) => Promise<Response>,
  blobs: Snapshots = snapshots(),
) {
  const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-looptavi=([a-f0-9]{64})(?:;|$)/)?.[1]
  check(cookie || req.method === 'GET', 'SESSION_REQUIRED', '', 401)
  const session = cookie ?? randomBytes(32).toString('hex')
  const key = digest([new URL(req.url).host, session]) + '.sqlite.gz'
  const dir = mkdtempSync(join(tmpdir(), 'looptavi-'))
  try {
    const saved = cookie ? await blobs.getWithMetadata(key, { type: 'arrayBuffer' }) : null
    check(!saved || saved.etag, 'WORKSPACE_UNAVAILABLE', '', 503)
    const file = join(dir, 'simulation.sqlite')
    writeFileSync(file, gunzipSync(saved?.data ?? (await examples(blobs, dir))))
    // Reuse local credential encryption, keeping its key out of the stored file.
    writeFileSync(join(dir, '.llm-simulation.key'), Buffer.from(digest(['llm', session]), 'hex'), {
      mode: 0o600,
    })
    const s = new Store('simulation', file)
    s.root = dir
    let response: Response
    let changed: boolean
    try {
      response = await run(s)
      changed = Boolean(s.db.prepare('SELECT total_changes() AS n').get()?.n)
    } finally {
      s.db.close()
    }
    if (changed && response.ok) {
      const result = await blobs.set(
        key,
        snapshot(file),
        saved ? { onlyIfMatch: saved.etag } : { onlyIfNew: true },
      )
      check(result.modified, 'WORKSPACE_CONFLICT', '', 409)
    }
    response.headers.set('Cache-Control', 'private, no-store')
    if (!cookie)
      response.headers.set(
        'Set-Cookie',
        '__Host-looptavi=' + session + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000',
      )
    return response
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
