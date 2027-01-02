import { usageReader } from '@/lib/quota'
import { touchReader } from '@/lib/multitouch'
import { z } from 'zod'
import { check, DomainError, hour, player, schema } from '@/lib/domain'
import { Store, uid } from '@/lib/store'
import { configure, updateKey, testConnection, decideLLM } from '@/lib/llm'
import { decisionModel } from '@/lib/login-model'
import { routeExperiment } from '@/lib/experiment'
import { loadSnapshot } from '@/lib/confirmation-report'
import { buildExperimentReport } from '@/lib/experiment-report'
import { servingModel } from '@/lib/competition'
import { importSafety } from '@/lib/live-risk'
import { discoverFlow } from '@/lib/commercial-flow'
import { operate43 } from '@/lib/ops43'
import { importManual } from '@/lib/baseline41'
import { importClicks, candidateDraft } from '@/lib/commercial-cycle'
import { nextPolicy } from '@/lib/parallel-learning'
import { releaseCommand } from '@/lib/rollout'
import { learningDemo } from '@/lib/learning-demo'
import { confirmationDemo } from '@/lib/confirmation-demo'
import { demoExperiment } from '@/lib/experiment-demo'
import { ingest, settle } from '@/lib/feedback'
import { importExecutions } from '@/lib/execution'
import { importFinance } from '@/lib/experiment-finance'
import { feedbackConfigured, importHermes, verifiedFlow41 } from '@/lib/hermes-reconciliation'
import { importReconciliations } from '@/lib/reconciliation-v295'
import { stopAdaptation } from '@/lib/monitoring'
import { previewWarmStart } from '@/lib/warm-start'
import { previewLearning, previewMonitor, refreshLearning } from '@/lib/learning'
import {
  binding,
  bindBatch,
  pause,
  computeBatch,
  publish,
  save,
  webhook,
  taSignals,
} from '@/lib/service'
import { projectStatus, syncCoffeebar } from '@/lib/coffeebar-sync'
import { isCoffeebarExperiment } from '@/lib/coffeebar-v310'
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
    const hosted = process.env.NEXT_PUBLIC_NETLIFY_SIMULATION === '1'
    check(!hosted || env === 'simulation', 'SIMULATION_ONLY', '', 403)
    const post = req.method === 'POST'
    const isHook = op === 'webhooks' && id === 'hermes' && !!sub && path.length === 3
    const isReceipt = post && op === 'experiments' && !!id && sub === 'hermes' && path.length === 3
    const clicks = post && op === 'experiments' && !!id && sub === 'clicks' && path.length === 3
    check(!clicks || (env === 'test' && !hosted), 'LOCAL_ONLY', '', 403)
    const safety = post && op === 'experiments' && !!id && sub === 'safety' && path.length === 3
    check(!safety || !hosted, 'LOCAL_ONLY', '', 403)
    const finance = post && op === 'experiments' && !!id && sub === 'finance' && path.length === 3
    check(!finance || (env === 'test' && !hosted), 'FINANCE_TEST_ONLY', '', 403)
    const reconcile = post && op === 'reconciliations' && path.length === 1
    check(!reconcile || !hosted, 'LOCAL_ONLY', '', 403)
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.get('host') ?? '')
    const origin = req.headers.get('origin')
    check(
      !origin || (URL.canParse(origin) && new URL(origin).host === req.headers.get('host')),
      'ORIGIN_DENIED',
      '',
      403,
    )
    if (env === 'test') {
      const secret = isHook
        ? process.env.HERMES_TOKEN
        : isReceipt ||
            clicks ||
            safety ||
            finance ||
            reconcile ||
            (post && (op === 'feedback' || op === 'executions') && path.length === 1)
          ? process.env.FEEDBACK_TOKEN
          : process.env.ADMIN_TOKEN
      check(secret && req.headers.get('authorization') === 'Bearer ' + secret, 'AUTH_REQUIRED', '', 401)
    } else check(local || hosted, 'LOCAL_ONLY', '', 403)
    check(!q.has('project_id') || q.get('project_id') === 'demo_game', 'PROJECT_MISMATCH')
    let data: unknown = {}
    if (post) {
      check(
        req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
        'JSON_REQUIRED',
      )
      check(Number(req.headers.get('content-length') ?? 0) <= 2_000_000, 'PAYLOAD_LIMIT')
      const raw = await req.text()
      check(Buffer.byteLength(raw) <= 2_000_000, 'PAYLOAD_LIMIT')
      data = JSON.parse(raw)
    }
    const run = async (s: Store) => {
      initialize(s)
      if (post && isHook) {
        if (env === 'test') check(Array.isArray(data) && data.length <= 10, 'TEST_BATCH_LIMIT')
        return Response.json(await webhook(s, sub, data))
      }
      // Finance uses the CLI's array format and owns its atomic import transaction.
      if (reconcile) return Response.json(importReconciliations(s, data))
      const x = row.parse(data)
      if (post && op === 'experiments' && id === 'rehearse' && path.length === 2) {
        check(!hosted && local && env === 'simulation', 'LOCAL_ONLY', '', 403)
        const { rehearse } = await import('@/lib/rehearsal-server')
        return Response.json(
          await rehearse(
            z
              .enum(['v370', 'v380', 'v390', 'v400', 'v410', 'v420', 'v430', 'v440'])
              .optional()
              .parse(x.version),
          ),
        )
      }
      if (post && op === 'agent' && id === 'simulate' && path.length === 2) {
        const { simulate } = await import('@/lib/agent/simulation')
        return Response.json(simulate(s, x))
      }
      if (post && op === 'agent' && id === 'plan' && path.length === 2) {
        const { planStrategy } = await import('@/lib/agent/agent')
        return Response.json(await planStrategy(s, x))
      }
      if (post && op === 'preflight' && path.length === 1)
        return Response.json(await webhook(s, player.parse(x.binding_id), x.rows, true))
      const selected = () => binding(s, player.parse(x.binding_id))
      if (
        env === 'test' &&
        (finance || isReceipt || safety || clicks) &&
        binding(s, id).config.experiment?.confirmation
      )
        check(feedbackConfigured(), 'FEEDBACK_TOKEN_REQUIRED', '', 403)
      if (clicks) return Response.json(s.tx(() => importClicks(s, binding(s, id), x)))
      if (safety) return Response.json(s.tx(() => importSafety(s, binding(s, id), x)))
      if (finance) {
        const receipt = s.tx(() => importFinance(s, binding(s, id), x))
        return Response.json(receipt, { status: receipt.status === 'blocked' ? 409 : 200 })
      }
      if (isReceipt) return Response.json(s.tx(() => importHermes(s, binding(s, id), x)))
      if (post && op === 'experiments' && id === '1772' && sub === 'history' && path.length === 3) {
        check(env === 'test', 'LOGIN_TEST_ONLY')
        const { checkHermesHistory } = await import('@/lib/hermes-history')
        return Response.json(await checkHermesHistory())
      }
      if (post && op === 'experiments' && id === '1772' && sub === 'replay' && path.length === 3) {
        check(env === 'test', 'LOGIN_TEST_ONLY')
        const source = z.enum(['demo', 'reference']).default('demo').parse(x.source)
        const v44 = z.boolean().default(false).parse(x.v44)
        const v43 = v44 || z.boolean().default(false).parse(x.v43)
        const v42 = v43 || z.boolean().default(false).parse(x.v42)
        const v41 = v42 || z.boolean().default(false).parse(x.v41)
        const commercial = v41 || z.boolean().default(false).parse(x.commercial)
        const intelligence = z.boolean().default(false).parse(x.intelligence) || commercial
        const autonomy = z.boolean().default(false).parse(x.autonomy) || intelligence
        const optimization = z.boolean().default(false).parse(x.optimization) || autonomy
        const learning = z.boolean().default(false).parse(x.learning) || optimization
        const confirmation = z.boolean().default(false).parse(x.confirmation) || learning
        const uplift = z.boolean().default(false).parse(x.uplift) || confirmation
        const verified = z.boolean().default(false).parse(x.verified) || uplift
        const { demoReplay1772, referenceReplay1772 } = await import('@/lib/coffeebar-replay')
        return Response.json(
          source === 'reference'
            ? await referenceReplay1772(
                undefined,
                true,
                true,
                verified,
                uplift,
                confirmation,
                learning,
                optimization,
                autonomy,
                intelligence,
                commercial,
                v41,
                v42,
                v43,
                v44,
              )
            : await demoReplay1772(
                undefined,
                true,
                verified,
                uplift,
                confirmation,
                learning,
                optimization,
                autonomy,
                intelligence,
                commercial,
                v41,
                v42,
                v43,
                v44,
              ),
        )
      }
      if (post && op === 'experiments' && id && sub === 'operate43' && path.length === 3) {
        check(env === 'test' && local && !hosted, 'LOCAL_ONLY', '', 403)
        return Response.json(await operate43(s, binding(s, id), data))
      }
      if (post && op === 'experiments' && id && sub === 'preflight' && path.length === 3) {
        const b = binding(s, id)
        check(
          !hosted && b.config.experiment?.optimization?.intelligence?.program?.adaptive,
          'V410_REQUIRED',
        )
        const scan =
          env === 'test' && isCoffeebarExperiment(b.config) ? await discoverFlow(b) : undefined
        const view = s.tx(() => buildExperimentReport(s, binding(s, id)).center!.operations!)
        const blocked = view.checks.filter((x) => !x.ok).map((x) => x.name)
        if (
          scan &&
          (!scan.matched || !verifiedFlow41(s, b, scan.fingerprint)) &&
          !blocked.includes('画布核验')
        )
          blocked.push('画布核验')
        return Response.json({
          blocked,
          intake: view.ready && !blocked.length,
          scanned: scan?.scanned,
          matched: scan?.matched,
          draft: view.draft,
        })
      }
      if (post && op === 'experiments' && id && sub === 'sync' && path.length === 3) {
        check(env === 'test' && isCoffeebarExperiment(binding(s, id).config), 'EXPERIMENT_PROFILE')
        return Response.json(await syncCoffeebar(s, undefined, id))
      }
      if (post && op === 'llm') {
        if (id === 'test' && path.length === 2) return Response.json(await testConnection(s, x))
        if (!id) return Response.json(s.tx(() => configure(s, x)))
        if (path.length === 3 && (sub === 'rotate' || sub === 'remove'))
          return Response.json(s.tx(() => updateKey(s, id, x.apiKey, sub === 'remove')))
      }
      if (post && op === 'batches' && sub === 'sync' && path.length === 3) {
        const b = selected()
        check(b.batch === id && b.sync, 'TA_NOT_BOUND')
        return Response.json(await syncBatch(s, b.id, id))
      }
      if (post && op === 'decide' && (path.length === 1 || (id === 'batch' && path.length === 2))) {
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
        const subject = player.parse(input[p.identity])
        const usage = usageReader(s, p).read(subject)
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
            : routeExperiment(
                b?.id ?? 'draft:' + p.id,
                subject,
                p,
                b ? taSignals(s, p, subject, input, s.now()) : input,
                b ? servingModel(s, b, subject, decisionModel(s, b)) : { id: 'M000', params: {} },
                z
                  .number()
                  .int()
                  .parse(x.seed ?? 42),
                usage,
                touchReader(s, p, s.now())(subject),
                s.now(),
              )
        return Response.json({ simulation: true, ...decision })
      }
      const result = s.tx(() => {
        if (!post) {
          const bid = q.get('binding_id') || undefined
          if (op === 'experiments' && id && sub === 'report' && path.length === 3) {
            const b = binding(s, id)
            if (q.has('snapshot')) return loadSnapshot(s, b, player.parse(q.get('snapshot')))
            return { ...buildExperimentReport(s, b), project: projectStatus(s, b) }
          }
          if (op === 'state' && path.length === 1) {
            if (env === 'test') settle(s)
            return state(s, bid)
          }
          if (op === 'batches' && id && path.length === 2) {
            const batch = s.all('batch').find((b) => b.id === id)
            check(batch, 'BATCH_NOT_FOUND', 'id', 404)
            return batch
          }
          if (op === 'decisions' && id && path.length === 2) {
            const d = s.all('decision', bid).find((v) => v.id === id)
            check(d, 'DECISION_NOT_FOUND', 'id', 404)
            return {
              ...d,
              binding: binding(s, d.binding),
              requests: s.all('request_item', d.binding).filter((i) => i.decision === id),
            }
          }
          if (op === 'requests' && path.length === 1) {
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
          if (op === 'models' && sub === 'metrics' && path.length === 3) {
            const current = state(s, id)
            return {
              ...metrics(current, q.get('from') || '', q.get('to') || '', q.get('action') || ''),
              models: current.models,
            }
          }
        } else {
          if (op === 'experiments' && id && sub === 'manual' && path.length === 3) {
            check(!hosted, 'LOCAL_ONLY', '', 403)
            return importManual(s, binding(s, id), x)
          }
          if (op === 'experiments' && id && sub === 'candidate' && path.length === 3)
            return candidateDraft(s, binding(s, id), player.parse(x.version))
          if (op === 'experiments' && id && sub === 'challenger' && path.length === 3)
            return nextPolicy(s, binding(s, id), player.parse(x.version))
          if (op === 'experiments' && id && sub === 'release' && path.length === 3)
            return releaseCommand(s, id, x)
          if (op === 'experiments' && id === 'demo' && path.length === 2 && x.learning === true)
            return { binding: learningDemo(s) }
          if (op === 'experiments' && id === 'demo' && path.length === 2 && x.confirmation === true)
            return { binding: confirmationDemo(s) }
          if (op === 'experiments' && id === 'demo' && path.length === 2)
            return { binding: demoExperiment(s) }
          if (op === 'policies' && (path.length === 1 || path.length === 3)) {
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
            if (sub === 'learning-preview' || sub === 'monitor-preview' || sub === 'warm-preview') {
              const p = schema.parse(x.config)
              check(p.id === id, 'POLICY_MISMATCH')
              if (sub === 'warm-preview') return previewWarmStart(s, p)
              return sub === 'monitor-preview' ? previewMonitor(s, p) : previewLearning(s, p)
            }
            if (sub === 'publish')
              return publish(s, id, revision.parse(x.revision), row.parse(x.sample), x.learningChange)
            if (sub === 'stop-adaptation') {
              const b = selected()
              check(b.config.id === id, 'POLICY_MISMATCH')
              stopAdaptation(s, b, z.string().trim().min(1).max(100).parse(x.reason))
              refreshLearning(s, b)
              return b
            }
            if (sub === 'pause' || sub === 'resume') {
              const b = selected()
              check(b.config.id === id, 'POLICY_MISMATCH')
              pause(s, b, sub === 'pause', z.string().min(1).max(100).parse(x.reason))
              return b
            }
          }
          if (op === 'batches' && sub === 'activate' && path.length === 3) {
            const b = selected()
            check(!b.config.audienceSync, 'TA_AUTO_BIND')
            return bindBatch(s, b, id, revision.parse(x.version))
          }
          if (
            op === 'feedback' &&
            (path.length === 1 || (path.length === 2 && (id === 'import' || id === 'correct')))
          ) {
            if (id === 'correct') return { settled: settle(s, player.parse(x.decision_id)) }
            const focus = x.binding_id === undefined ? undefined : selected().id
            const total = () => s.all('decision', focus).filter((d) => d.rewards.length).length
            const before = total()
            const receipt = ingest(s, x)
            const settled = settle(s)
            return { ...receipt, settled, current: total() - before }
          }
          if (op === 'advance' && path.length === 1) {
            check(env === 'simulation', 'SIMULATION_ONLY')
            s.put('clock', 'time', s.now() + z.number().int().positive().max(8760).parse(x.hours) * hour)
            return { now: s.now(), settled: settle(s) }
          }
          if (op === 'executions' && (path.length === 1 || (path.length === 2 && id === 'import')))
            return importExecutions(s, selected(), x.receipts)
          if (op === 'observations' && path.length === 1) return importExecutions(s, selected(), x, true)
        }
        throw new DomainError('NOT_FOUND', '', 404)
      })
      return Response.json(result)
    }
    if (hosted) {
      const { hostedSimulation } = await import('@/lib/hosted-simulation')
      return await hostedSimulation(req, run)
    }
    const s = stores.get(env) ?? new Store(env)
    stores.set(env, s)
    return await run(s)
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
      { status: error.http, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
export { handle as POST, handle as GET }
