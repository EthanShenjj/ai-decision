import { usageReader } from '@/lib/quota'
import { z } from 'zod'
import { check, DomainError, hour, player, schema } from '@/lib/domain'
import { Store, uid } from '@/lib/store'
import { configure, updateKey, testConnection, decideLLM } from '@/lib/llm'
import { decisionModel } from '@/lib/login-model'
import { choose } from '@/lib/engine'
import { ingest, settle } from '@/lib/feedback'
import { binding, bindBatch, pause, computeBatch, publish, save, webhook } from '@/lib/service'
import { initialize, state } from '@/lib/workspace'
import { syncBatch } from '@/lib/audiences'
import { taTarget } from '@/lib/ta'
import { metrics } from '@/lib/metrics'

export const runtime = 'nodejs'
type Context = { params: Promise<{ path: string[] }> }
const row = z.record(z.string(), z.unknown())
const revision = z.number().int().positive()
const stores = new Map<string, Store>()
async function handle(req: Request, ctx: Context) {
  const request_id = uid('Q')
  try {
    const { path } = await ctx.params
    const [op, id, sub] = path,
      url = new URL(req.url),
      q = url.searchParams
    const env = z.enum(['test', 'simulation']).parse(q.get('env') ?? 'simulation')
    const post = req.method === 'POST'
    const isHook = op === 'webhooks' && id === 'hermes' && !!sub && path.length === 3
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.get('host') ?? '')
    const origin = req.headers.get('origin')
    check(!origin || new URL(origin).host === req.headers.get('host'), 'ORIGIN_DENIED', '', 403)
    if (env === 'test') {
      const secret = isHook
        ? process.env.HERMES_TOKEN
        : post && op === 'feedback' && !id
          ? process.env.FEEDBACK_TOKEN
          : process.env.ADMIN_TOKEN
      check(secret && req.headers.get('authorization') === 'Bearer ' + secret, 'AUTH_REQUIRED', '', 401)
    } else check(local, 'LOCAL_ONLY', '', 403)
    check(!q.has('project_id') || q.get('project_id') === 'demo_game', 'PROJECT_MISMATCH')
    let data: unknown = {}
    if (post) {
      check(req.headers.get('content-type')?.includes('application/json'), 'JSON_REQUIRED')
      check(Number(req.headers.get('content-length') ?? 0) <= 2_000_000, 'PAYLOAD_LIMIT')
      const raw = await req.text()
      check(Buffer.byteLength(raw) <= 2_000_000, 'PAYLOAD_LIMIT')
      data = JSON.parse(raw)
    }
    const s = stores.get(env) ?? new Store(env)
    stores.set(env, s)
    initialize(s)
    if (post && isHook) {
      if (env === 'test') check(Array.isArray(data) && data.length <= 10, 'TEST_BATCH_LIMIT')
      return Response.json(await webhook(s, sub, data))
    }
    const x = row.parse(data)
    if (post && op === 'agent' && id === 'simulate' && path.length === 2) {
      const { simulate } = await import('@/lib/agent/simulation')
      return Response.json(simulate(s, x))
    }
    if (post && op === 'agent' && id === 'plan' && path.length === 2) {
      const { planStrategy } = await import('@/lib/agent/agent')
      return Response.json(await planStrategy(s, x))
    }
    if (post && op === 'preflight')
      return Response.json(await webhook(s, player.parse(x.binding_id), x.rows, true))
    const selected = () => binding(s, player.parse(x.binding_id))
    if (post && op === 'llm') {
      if (id === 'test') return Response.json(await testConnection(s, x))
      if (!id) return Response.json(s.tx(() => configure(s, x)))
      if (sub === 'rotate' || sub === 'remove')
        return Response.json(s.tx(() => updateKey(s, id, x.apiKey, sub === 'remove')))
    }
    if (post && op === 'batches' && sub === 'sync' && path.length === 3) {
      const b = selected()
      check(b.batch === id && b.sync, 'TA_NOT_BOUND')
      return Response.json(await syncBatch(s, b.id, id))
    }
    if (post && op === 'decide') {
      if (id === 'batch') {
        const b = selected()
        const preview = z.boolean().optional().parse(x.preview) ?? false
        const rows = z.array(row).min(1).max(5000).parse(x.rows)
        if (b.config.audienceSync && env === 'test') {
          const target = taTarget()
          check(target, 'TA_NOT_CONFIGURED')
          check(
            rows.every((r) => target.accounts.has(player.parse(r[b.config.identity]))),
            'TA_ACCOUNT_DENIED',
          )
        }
        const batch = await computeBatch(s, b, rows, player.parse(x.idempotency_key), preview)
        if (!preview && b.config.audienceSync && batch.rows.every((r) => r.eval && !r.error)) {
          const sync = await syncBatch(s, b.id, batch.id)
          return Response.json({ ...batch, sync })
        }
        return Response.json(batch)
      }
      const b = x.binding_id ? selected() : null,
        p = b?.config ?? schema.parse(x.config)
      const input = row.parse(x.features)
      const usage = usageReader(s, p).read(player.parse(input[p.identity]))
      if (x.simulatedUsage !== undefined) {
        check(!b && s.env === 'simulation', 'SIMULATION_ONLY')
        const extra = z
          .strictObject({
            contacts: z.number().int().min(0).max(100000),
            spent: z.record(z.string(), z.number().int().min(0).max(1e9)),
          })
          .parse(x.simulatedUsage)
        usage.contacts += extra.contacts
        for (const { action } of p.rules?.budgets ?? [])
          usage.spent[action] = (usage.spent[action] ?? 0) + (extra.spent[action] ?? 0)
      }
      const decision =
        p.algorithm === 'llm'
          ? await decideLLM(s, p, input, usage)
          : choose(
              p,
              input,
              b ? decisionModel(s, b) : { id: 'M000', params: {} },
              z
                .number()
                .int()
                .parse(x.seed ?? 42),
              usage,
            )
      return Response.json({ simulation: true, ...decision })
    }
    const result = s.tx(() => {
      if (!post) {
        const bid = q.get('binding_id') || undefined
        if (op === 'state') {
          if (env === 'test') settle(s)
          return state(s, bid)
        }
        if (op === 'batches' && id) {
          const batch = s.all('batch').find((b) => b.id === id)
          check(batch, 'BATCH_NOT_FOUND', 'id', 404)
          return batch
        }
        if (op === 'decisions' && id) {
          const d = s.all('decision', bid).find((v) => v.id === id)
          check(d, 'DECISION_NOT_FOUND', 'id', 404)
          return {
            ...d,
            binding: binding(s, d.binding),
            requests: s.all('request_item', d.binding).filter((i) => i.decision === id),
          }
        }
        if (op === 'requests') {
          const items = s
            .all('request_item', bid)
            .filter(
              (r) =>
                (!q.has('run_id') || q.get('run_id') === r.run) &&
                (!q.has('player_key') || q.get('player_key') === r.player) &&
                (!q.has('error') || q.get('error') === r.error),
            )
          const offset = z.coerce
            .number()
            .int()
            .nonnegative()
            .parse(q.get('offset') ?? 0)
          return { count: items.length, items: items.slice(offset, offset + 100) }
        }
        if (op === 'models' && sub === 'metrics') {
          const current = state(s, id)
          return {
            ...metrics(current, q.get('from') || '', q.get('to') || '', q.get('action') || ''),
            models: current.models,
          }
        }
      } else {
        if (op === 'policies') {
          if (!id)
            return save(
              s,
              x.config ?? x,
              z
                .number()
                .int()
                .nonnegative()
                .parse(x.revision ?? 0),
            )
          if (sub === 'publish') return publish(s, id, revision.parse(x.revision), row.parse(x.sample))
          if (sub === 'pause' || sub === 'resume') {
            const b = selected()
            check(b.config.id === id, 'POLICY_MISMATCH')
            pause(s, b, sub === 'pause', z.string().min(1).max(100).parse(x.reason))
            return b
          }
        }
        if (op === 'batches' && sub === 'activate') {
          const b = selected()
          check(!b.config.audienceSync, 'TA_AUTO_BIND')
          return bindBatch(s, b, id, revision.parse(x.version))
        }
        if (op === 'feedback' && (!id || id === 'import' || id === 'correct')) {
          if (id === 'correct') return { settled: settle(s, player.parse(x.decision_id)) }
          const focus = x.binding_id === undefined ? undefined : selected().id
          const total = () => s.all('decision', focus).filter((d) => d.rewards.length).length
          const before = total()
          const receipt = ingest(s, x)
          const settled = settle(s)
          return { ...receipt, settled, current: total() - before }
        }
        if (op === 'advance') {
          check(env === 'simulation', 'SIMULATION_ONLY')
          s.put('clock', 'time', s.now() + z.number().int().positive().max(8760).parse(x.hours) * hour)
          return { now: s.now(), settled: settle(s) }
        }
        if (op === 'observations') {
          const b = selected(),
            d = s.get('decision', player.parse(x.player_key), b.id)
          check(d && d.write === 'accepted', 'NOT_ACCEPTED')
          if (x.route !== undefined) {
            check(x.route === d.route, 'ROUTE_MISMATCH')
            d.visible ??= s.now()
          }
          if (x.delivery !== undefined)
            d.delivery = z.enum(['sent', 'failed', 'blocked']).parse(x.delivery)
          s.put('decision', d.player, d, b.id)
          s.log('核对回执 ' + d.id, b.id)
          return d
        }
      }
      throw new DomainError('NOT_FOUND', '', 404)
    })
    return Response.json(result)
  } catch (e) {
    const error =
      e instanceof DomainError
        ? e
        : e instanceof z.ZodError
          ? new DomainError(e.issues[0].message, e.issues[0].path.join('.'))
          : e instanceof SyntaxError
            ? new DomainError('INVALID_JSON')
            : new DomainError('INTERNAL_ERROR', '', 500)
    if (error.http === 500) console.error(request_id, error.code)
    return Response.json(
      { code: error.code, field: error.field, request_id, retryable: error.http >= 500 },
      { status: error.http },
    )
  }
}
export { handle as POST, handle as GET }
