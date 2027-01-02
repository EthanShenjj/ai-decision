import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { config43 } from './journey43'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { check, type Binding } from './domain'
import { buildExperimentReport } from './experiment-report'
import { discoverFlow, syncFlow } from './commercial-flow'
import { flowMap } from './hermes-reconciliation'
import { permit42, recordPermit42 } from './permit42'
import { activate42, buildGraph42, provision42 } from './hermes42'
import { inventory43, target43, verifyChannels43 } from './channels43'
import { cli, type Command } from './ta'
import { digest, type Store } from './store'
const operation = z.strictObject({
  op: z.enum(['inspect', 'plan', 'create', 'pin', 'start', 'schedule', 'pause', 'stop']),
  approval: z.string().min(1).optional(),
})
export async function operate43(
  s: Store,
  b: Binding,
  raw: unknown,
  call: Command = cli,
  automated = false,
) {
  check(s.env === 'test' && config43(b.config) && isCoffeebarExperiment(b.config), 'V430_SCOPE')
  const { op, approval } = operation.parse(raw)
  const seq = config43(b.config)?.sequence
  const state = () => control44(s, b)
  const live = () => s.get('binding', b.id)!
  const status = () => {
    const binding = live()
    const checkList = buildExperimentReport(s, binding).autonomy!.checks
    const permit = permit42(s, binding)
    return {
      run: b.config.run,
      ...(seq && { automation: state().state, authorization: digest(['schedule', b.id, permit.hash]) }),
      enabled:
        (config43(b.config)?.sequence ? process.env.V440_OPERATIONS : process.env.V430_OPERATIONS) ===
        'yes',
      ...permit,
      pinned: !!s.get('meta', b.id, 'flow-seal41'),
      blocked: checkList.filter((v) => v.stage === '入组' && !v.ok).map((v) => v.name),
    }
  }
  const revoke = (detail: 'cancelled' | 'paused') =>
    s.tx(() => {
      recordPermit42(s, live(), '', 'off')
      if (seq) setControl44(s, b, { state: detail })
    })
  if (op === 'stop') {
    revoke('cancelled')
    return s.tx(status)
  }
  if (op !== 'inspect' && op !== 'plan')
    check(
      (config43(b.config)?.sequence ? process.env.V440_OPERATIONS : process.env.V430_OPERATIONS) ===
        'yes' && approval,
      'V430_WRITE_DISABLED',
    )
  if (op === 'pause') {
    // A failed platform call must never re-open local admission.
    const seal = s.get('meta', b.id, 'flow-seal41')
    check(seal && approval === digest(['pause', b.id, seal]), 'V430_PAUSE_REVIEW')
    revoke('paused')
    const uuid = flowMap(s, b, false).flowUuid
    const read = async () =>
      z
        .object({
          flow: z.object({
            project_id: z.literal(1772),
            flow_uuid: z.literal(uuid),
            flow_id: z.string().regex(/^\d+$/),
            mapping_status: z.number().int(),
          }),
        })
        .parse(
          await call([
            'engage-flow',
            'flow',
            'get',
            ...target43,
            '--flow-uuid',
            uuid,
            '--jq',
            '{flow:(.flow|{project_id,flow_uuid,flow_id,mapping_status})}',
          ]),
        ).flow
    const original = await read()
    if ([5, 6].includes(original.mapping_status)) {
      await call([
        'engage-flow',
        'flow',
        'manage',
        ...target43,
        '--action',
        'pause',
        '--pause-flow-list',
        JSON.stringify([{ flowId: original.flow_id, flowInstanceProcessType: 1 }]),
      ])
    }
    const after = await read()
    check(
      after.flow_id === original.flow_id && [7, 8].includes(after.mapping_status),
      'V430_PAUSE_UNVERIFIED',
    )
    s.tx(() => {
      recordPermit42(s, live(), '', 'off')
      s.log((seq ? 'V4.4' : 'V4.3') + ' · 已核验 Hermes 停止', b.id)
    })
    return { ...s.tx(status), platformStopped: true, status: after.mapping_status }
  }
  if (op === 'plan' || op === 'create') {
    const contents = await readFile(join(s.root, 'materials', b.id + '.json'), 'utf8').catch(() => null)
    check(contents, 'V430_MATERIAL_REQUIRED')
    const material = JSON.parse(contents)
    const catalog = await inventory43(call)
    const graph = buildGraph42(b, material)
    verifyChannels43(graph.nodes, catalog)
    check(!(await discoverFlow(b, call)).matched, 'V430_ALREADY_EXISTS')
    const result = await provision42(s, b, material, op === 'create' ? approval : undefined, call)
    return { ...s.tx(status), channels: catalog.summary, plan: result.hash, created: 'uuid' in result }
  }
  const f = await syncFlow(s, b, call, op === 'pin' ? approval : undefined)
  const review = s.tx(status)
  if (op === 'pin') check(review.pinned && review.fingerprint === approval, 'V430_PIN_REVIEW')
  if (op === 'schedule') {
    check(
      seq &&
        review.bound &&
        review.online &&
        approval === review.authorization &&
        review.state === 'off' &&
        !b.paused &&
        s.now() < b.end,
      'V440_SCHEDULE',
    )
    s.tx(() => {
      check(permit42(s, live()).hash === review.hash && state().state !== 'starting', 'V440_SCHEDULE')
      setControl44(s, b, {
        state: 'queued',
        hash: review.hash,
        until: Math.min(b.end, s.now() + 3600000),
      })
      s.put('clock', b.id, 1, 'wake41')
    })
    return s.tx(status)
  }
  if (op !== 'start') {
    const cap = await inventory43(call)
    const seal = s.get('meta', b.id, 'flow-seal41')
    return { ...review, channels: cap.summary, pause: seal ? digest(['pause', b.id, seal]) : undefined }
  }
  check(
    'remote' in f &&
      f.remote &&
      review.bound &&
      review.online &&
      approval === review.hash &&
      review.fingerprint === f.fingerprint,
    'V430_START_REVIEW',
  )
  const startable = (r: typeof review) => r.online && !r.blocked.some((c) => c !== '执行授权')
  check(startable(review), 'V430_INTAKE_BLOCKED')
  const uuid = flowMap(s, b, false).flowUuid
  s.tx(() => {
    if (seq) check(!['cancelled', 'paused'].includes(state().state) || !automated, 'V440_CANCELLED')
    recordPermit42(s, live(), review.hash, 'starting')
  })
  await activate42(uuid, f.remote, call)
  await syncFlow(s, b, call)
  return s.tx(() => {
    check(startable(status()), 'V430_INTAKE_BLOCKED')
    if (seq && automated)
      check(state().state === 'starting' && (state().until ?? 0) > s.now(), 'V440_CANCELLED')
    recordPermit42(s, live(), review.hash, 'armed')
    if (seq) setControl44(s, b, { state: automated ? 'running' : 'manual', hash: review.hash })
    return status()
  })
}

type Control44 = {
  state:
    | 'idle'
    | 'queued'
    | 'starting'
    | 'running'
    | 'manual'
    | 'cancelled'
    | 'expired'
    | 'paused'
    | 'unverified'
  hash?: string
  until?: number
}
export function control44(s: Store, b: Binding): Control44 {
  return JSON.parse(s.get('meta', b.id, 'control44') ?? '{"state":"idle"}')
}
function setControl44(s: Store, b: Binding, state: Control44) {
  s.put('meta', b.id, JSON.stringify(state), 'control44')
  s.log('V4.4 · 自动执行 ' + state.state, b.id)
}
// Intent is leased, scoped to a pinned graph + roster + approved configuration,
// and consumed BEFORE network IO. Never retry a start with an uncertain response.
export async function supervise44(
  s: Store,
  b: Binding,
  cycle: { pending: number; error?: string; recovery?: number },
  call: Command = cli,
) {
  const current = control44(s, b),
    permit = permit42(s, b)
  const dangerous =
    cycle.error ||
    cycle.pending ||
    cycle.recovery ||
    b.paused ||
    s.get('meta', b.id, 'risk-stop') ||
    !permit.bound ||
    !permit.online ||
    current.hash !== permit.hash ||
    process.env.V440_OPERATIONS !== 'yes'
  if (current.state === 'queued') {
    if (dangerous || (current.until ?? 0) <= s.now()) {
      s.tx(() => setControl44(s, b, { state: 'expired' }))
      return 'expired'
    }
    if (
      s.now() < b.start ||
      buildExperimentReport(s, b).autonomy!.checks.some(
        (v) => v.stage === '入组' && !v.ok && v.name !== '执行授权',
      )
    )
      return 'queued'
    s.tx(() => setControl44(s, b, { ...current, state: 'starting' }))
    try {
      await operate43(s, b, { op: 'start', approval: permit.hash }, call, true)
      return 'running'
    } catch {
      // Uncertain activation is always followed by revocation and verification.
    }
  } else if (
    current.state !== 'starting' &&
    !(
      current.state === 'running' &&
      (dangerous ||
        !permit.until ||
        ![5, 6].includes(permit.status ?? 0) ||
        buildExperimentReport(s, b).autonomy!.checks.some(
          (v) => v.stage === '入组' && !v.ok && !['执行授权', '在途风险'].includes(v.name),
        ))
    )
  )
    return current.state
  s.tx(() => recordPermit42(s, b, '', 'off'))
  try {
    const seal = s.get('meta', b.id, 'flow-seal41')
    check(seal, 'V440_UNPINNED')
    await operate43(s, b, { op: 'pause', approval: digest(['pause', b.id, seal]) }, call, true)
    return 'paused'
  } catch {
    s.tx(() => setControl44(s, b, { state: 'unverified' }))
    return 'unverified'
  }
}
