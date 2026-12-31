import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { POST } from '../app/api/v1/[...path]/route'
import { Store } from '../lib/store'
import { z } from 'zod'
import { payload } from '../lib/service'
import { coffeebarRelease, isCoffeebarExperiment } from '../lib/coffeebar-v310'
import { syncCoffeebar } from '../lib/coffeebar-sync'
import { flowMap } from '../lib/hermes-reconciliation'
import { player } from '../lib/domain'

process.loadEnvFile('.env.local')
// Live verification is isolated from the normal workbench, its allowlist and its prior decisions.
const live = process.argv[2] === '--verified-one'
const uplift = process.argv[2] === '--v34-demo-write'
const verified = uplift || process.argv[2] === '--v33-demo-write'
const adaptive = verified || process.argv[2] === '--v32-demo-write'
const projectExperiment = process.argv[2] === '--v31-demo-write' || adaptive
if (!live && !projectExperiment && process.argv[2] !== '--demo-write')
  throw Error('Pass --demo-write only for the verified demo accounts')
if (projectExperiment) {
  const release = coffeebarRelease({ uplift, verified, adaptive })
  process.env.DECISION_DIR = resolve('.data', release.version.toLowerCase() + '-1772')
  process.env.TA_PROFILE_RUN = release.create().run
}
if (live) {
  const round = z
    .string()
    .regex(/^CB0682_LIVE_[0-9]{10}$/)
    .parse(process.argv[3])
  const dir = resolve('.data', round)
  const account = player.parse(readFileSync(resolve(dir, 'account'), 'utf8').trim())
  process.env.TA_1772_MODEL_DATABASE = resolve('.data', 'test.sqlite')
  process.env.DECISION_DIR = dir
  process.env.TA_PROFILE_RUN = round
  process.env.TA_PROFILE_ACCOUNTS = account
}
const secret = readFileSync('.data/0682-path', 'utf8').trim()
const allow = new Set(process.env.TA_PROFILE_ACCOUNTS?.split(',').map((id) => id.trim()))
const token = process.env.HERMES_TOKEN
if (
  !/^[a-f0-9]{48}$/.test(secret) ||
  !token ||
  allow.size === 0 ||
  (live ? allow.size !== 1 : [...allow].some((id) => !id.startsWith('demo-')))
)
  throw Error('Check local demo credentials')
const store = new Store('test')
const binding = store
  .all('binding')
  .find((b) => b.config.id === 'coffeebar_0682' && b.config.run === process.env.TA_PROFILE_RUN)
if (
  !binding ||
  binding.config.algorithm !== 'contextual' ||
  binding.config.property !== 'ai_cb0682_route' ||
  binding.config.identity !== 'player_key' ||
  (projectExperiment &&
    (!isCoffeebarExperiment(binding.config) ||
      !!binding.config.experiment?.uplift !== uplift ||
      !!binding.config.experiment?.verification !== verified ||
      !!binding.config.experiment?.coldStart?.adaptive !== adaptive)) ||
  (live && binding.config.experiment) ||
  (live && (binding.config.validHours > 1 || binding.config.mode !== 'realtime')) ||
  binding.end <= Date.now() ||
  binding.paused
)
  throw Error('No active 0682 binding')
if (isCoffeebarExperiment(binding.config)) {
  if (verified) store.tx(() => flowMap(store, binding))
  const sync = async () => {
    try {
      const res = await syncCoffeebar(store)
      console.log('1772 experiment refresh', res)
    } catch {
      console.warn('1772 experiment refresh unavailable')
    }
  }
  void sync()
  setInterval(sync, 15 * 60_000).unref()
} else store.db.close()
const path = ['webhooks', 'hermes', binding.id]
const run = binding.config.run
// Only this isolated process can enable the profile receiver. Never expose the Next development server.
process.env.TA_PROFILE_ENABLED = 'yes'
process.env.TA_TEST_ENABLED = 'no'
const enabled = (v: unknown) => v === true || v === 'true' || v === '1' || v === 1
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  const stop = (code: number) => {
    res.writeHead(code).end('{}')
  }
  if (req.method !== 'POST' || req.url !== '/hermes/0682/' + secret) return stop(404)
  try {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 65536) return stop(413)
    }
    const data = JSON.parse(raw)
    const rows = payload.max(live ? 1 : 10).parse(data)
    const failures: { index: number; message: string }[] = []
    const indexes: number[] = []
    const input = rows.flatMap(({ params = {}, custom_params: custom = {} }, i) => {
      const player = custom.player_key
      if (
        typeof player !== 'string' ||
        !allow.has(player) ||
        params.run_id !== run ||
        (!live && !enabled(custom.is_demo_user))
      ) {
        failures.push({ index: i + 1, message: live ? 'ACCOUNT_SCOPE_DENIED' : 'DEMO_SCOPE_DENIED' })
        return []
      }
      indexes.push(i + 1)
      const values: Record<string, unknown> = { player_key: player }
      for (const k of ['order_count', 'member_progress', 'total_paid_cents']) {
        if (custom[k] != null && custom[k] !== '-' && custom[k] !== '') values[k] = custom[k]
      }
      for (const k of ['menu_allowed', 'member_allowed', 'cart_allowed']) values[k] = enabled(params[k])
      return [{ params: { run_id: run }, custom_params: values }]
    })
    if (input.length) {
      const request = new Request('http://localhost/api/v1/' + path.join('/') + '?env=test', {
        method: 'POST',
        headers: {
          host: 'localhost',
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      })
      const response = await POST(request, { params: Promise.resolve({ path }) })
      if (!response.ok) return stop(502)
      for (const item of (await response.json()).data.fail_list)
        failures.push({ ...item, index: indexes[item.index - 1] })
    }
    console.log(new Date().toISOString(), {
      count: rows.length,
      allowed: input.length,
      errors: failures.map((f) => f.message),
    })
    res.end(
      JSON.stringify({
        return_code: 0,
        return_message: '',
        data: { fail_list: failures.sort((a, b) => a.index - b.index) },
      }),
    )
  } catch (e) {
    console.warn(
      'Request failed',
      e instanceof z.ZodError ? 'schema' : e instanceof SyntaxError ? 'json' : 'handler',
    )
    stop(e instanceof z.ZodError || e instanceof SyntaxError ? 400 : 502)
  }
})
server.requestTimeout = 10000
server.listen(3211, '127.0.0.1', () => console.log('Hermes 0682 ready', binding.id, run, allow.size))
