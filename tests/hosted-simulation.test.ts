import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { SetOptions } from '@netlify/blobs'
import { hostedSimulation } from '../lib/hosted-simulation'
import type { Store } from '../lib/store'
import { GET } from '../app/api/v1/[...path]/route'

test(
  'a new session can load through the Blobs SDK when a missing response has a cloned stream',
  { timeout: 8000 },
  async (t) => {
    const previous = globalThis.netlifyBlobsContext
    t.after(() => {
      globalThis.netlifyBlobsContext = previous
    })
    globalThis.netlifyBlobsContext = Buffer.from(
      JSON.stringify({
        siteID: 'test',
        token: 'fixture',
        edgeURL: 'https://store.example',
        uncachedEdgeURL: 'https://store.example',
      }),
    ).toString('base64')
    const misses: Response[] = []
    let writes = 0
    t.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => {
      if (init.method?.toUpperCase() === 'PUT') {
        writes++
        return new Response(null, { status: 200, headers: { etag: 'seed' } })
      }
      const missing = new Response('not found', { status: 404 })
      misses.push(missing.clone())
      return missing
    })
    const request = new Request('https://demo.example/api/v1/state', {
      headers: { cookie: '__Host-looptavi=' + 'b'.repeat(64) },
    })
    const result = await hostedSimulation(request, async (s) => Response.json(s.all('binding').length))
    assert.ok((await result.json()) > 0)
    assert.equal(writes, 1)
    assert.equal(misses.length, 2)
    for (const copy of misses) assert.equal(await copy.text(), 'not found')
  },
)

test('hosted snapshots persist within a browser, reject stale writes, and isolate visitors', async () => {
  const files = new Map<string, { data: ArrayBuffer; etag: string }>()
  let version = 0
  const blobs = {
    async getWithMetadata(key: string) {
      return files.get(key) ?? null
    },
    async set(key: string, data: ArrayBuffer, options: SetOptions) {
      if (options.onlyIfNew ? files.has(key) : files.get(key)?.etag !== options.onlyIfMatch)
        return { modified: false }
      files.set(key, { data, etag: String(++version) })
      return { modified: true }
    },
  }
  const request = (cookie = '', method = 'GET', host = 'demo.example') =>
    new Request('https://' + host + '/api/v1/state', { method, headers: { cookie } })
  let root = ''
  const read = async (s: Store) => {
    root = s.root
    return Response.json({ time: s.now(), binding: s.all('binding')[0].id })
  }
  const write = async (s: Store) => {
    s.put('clock', 'time', s.now() + 1)
    return read(s)
  }
  const first = await hostedSimulation(request(), read, blobs)
  const original = await first.json()
  assert.equal(existsSync(root), false)
  assert.equal(first.headers.get('cache-control'), 'private, no-store')
  const header = first.headers.get('set-cookie')!
  assert.match(header, /^__Host-looptavi=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax/)
  const cookie = header.split(';')[0]
  assert.equal(version, 1)
  await assert.rejects(hostedSimulation(request('', 'POST'), write, blobs), /SESSION_REQUIRED/)
  const edit = request(cookie, 'POST')
  await hostedSimulation(edit, write, blobs)
  const current = async (req: Request) => (await hostedSimulation(req, read, blobs)).json()
  assert.deepEqual(await current(request(cookie)), { ...original, time: original.time + 1 })
  assert.deepEqual(await current(request()), original)
  assert.deepEqual(await current(request(cookie, 'GET', 'preview.example')), original)
  assert.equal(files.size, 2)
  assert.equal(version, 2)
  await assert.rejects(
    hostedSimulation(
      edit,
      async (stale) => {
        await hostedSimulation(edit, write, blobs)
        stale.put('clock', 'time', 0)
        return read(stale)
      },
      blobs,
    ),
    /WORKSPACE_CONFLICT/,
  )
  assert.equal(existsSync(root), false)
  assert.equal((await current(request(cookie))).time, original.time + 2)
})

test('hosted routes deny test credentials and cross-origin requests before opening storage', async () => {
  const before = process.env.NEXT_PUBLIC_NETLIFY_SIMULATION
  process.env.NEXT_PUBLIC_NETLIFY_SIMULATION = '1'
  try {
    for (const [env, origin, code] of [
      ['test', 'https://demo.example', 'SIMULATION_ONLY'],
      ['simulation', 'https://other.example', 'ORIGIN_DENIED'],
    ]) {
      const req = new Request('https://demo.example/api/v1/state?env=' + env, {
        headers: { host: 'demo.example', origin },
      })
      const result = await GET(req, { params: Promise.resolve({ path: ['state'] }) })
      assert.equal(result.status, 403)
      assert.equal((await result.json()).code, code)
    }
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_NETLIFY_SIMULATION
    else process.env.NEXT_PUBLIC_NETLIFY_SIMULATION = before
  }
})
