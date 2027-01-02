import { z } from 'zod'
import { check, type Binding } from './domain'
import { routeValue } from './paths'
import { digest, type Store } from './store'
import { cli, type Command } from './ta'
import { isCoffeebarExperiment } from './coffeebar-v310'

const target = ['--project-id', '1772', '--host', 'https://web-ta-demo.thinkingdata.cn']
const object = z.record(z.string(), z.unknown())
const material = z.strictObject({
  run: z.string(),
  entry: object,
  webhook: object,
  split: object,
  emails: z.record(z.string(), object),
  wait: object.optional(),
})
const node = z.object({
  id: z.string(),
  type: z.string(),
  config: z.unknown(),
  name: z.string().nullish(),
})
const edge = z.object({ source: z.string(), target: z.string(), source_branch_id: z.string().nullish() })
export const remote42 = z.object({
  flow_id: z.string().regex(/^\d+$/),
  mapping_status: z.number().int(),
  node_list: z.array(node),
  edge_list: z.array(edge),
})
type Topology = z.infer<typeof remote42>
const config = (v: unknown) => object.parse(typeof v === 'string' ? JSON.parse(v) : v)
function only<T>(a: T[]) {
  check(a.length === 1, 'V420_TOPOLOGY')
  return a[0]
}
function contains(v: unknown, needle: string): boolean {
  return typeof v === 'object' && v != null
    ? Object.values(v).some((x) => contains(x, needle))
    : v === needle
}
// Native webhook bodies may contain JSON encoded as a string. A different
// run with the same prefix must not satisfy the binding check.
function referencesRun(v: unknown, run: string): boolean {
  if (typeof v === 'string') {
    if (v === run) return true
    if (!/^[\s]*[\[{]/.test(v)) return false
    try {
      return referencesRun(JSON.parse(v), run)
    } catch {
      return false
    }
  }
  return typeof v === 'object' && v != null && Object.values(v).some((x) => referencesRun(x, run))
}
function scope(b: Binding) {
  const bank = b.config.experiment?.optimization?.intelligence?.program
  check(isCoffeebarExperiment(b.config) && bank?.autopilot, 'V420_SCOPE')
  return bank
}
// Verify the actual graph, not merely the labels on the sending nodes.
// Secrets and creative never leave the server. Pin the full topology digest.
export function inspectGraph42(b: Binding, f: Topology) {
  const program = scope(b)
  const ns = f.node_list,
    es = f.edge_list
  check(new Set(ns.map((n) => n.id)).size === ns.length, 'V420_NODE_DUPLICATE')
  const byType = (type: string) => only(ns.filter((n) => n.type === type))
  const outs = (id: string) => es.filter((e) => e.source === id)
  const next = (e: (typeof es)[number]) => only(ns.filter((n) => n.id === e.target))
  const entry = byType('repeat_trigger'),
    hook = byType('webhook_push'),
    split = byType('feature_split_flow')
  const start = config(entry.config)
  check(
    start.crontab === cron42(b) &&
      object.parse(start.entryControlLimits).enableMultEntry === true &&
      object.parse(start.entryControlLimits).disableConcurrentEntry === true,
    'V420_TRIGGER',
  )
  check(next(only(outs(entry.id))) === hook, 'V420_ENTRY')
  const hc = config(hook.config)
  check(
    typeof hc.meetBranchId === 'string' &&
      typeof hc.notMeetBranchId === 'string' &&
      hc.meetBranchId !== hc.notMeetBranchId &&
      outs(hook.id).length === 2 &&
      referencesRun(hc.contentList, b.config.run),
    'V420_HOOK',
  )
  const branch = (id: string, v: unknown) => next(only(outs(id).filter((e) => e.source_branch_id === v)))
  check(branch(hook.id, hc.notMeetBranchId).type === 'exit_flow', 'V420_FAIL_OPEN')
  let pass = branch(hook.id, hc.meetBranchId)
  const allowed = [entry.id, hook.id, split.id]
  if (pass.type === 'time_control') {
    allowed.push(pass.id)
    pass = next(only(outs(pass.id)))
  }
  check(pass === split, 'V420_SPLIT')
  const branches = z
    .array(
      z.object({
        branchId: z.string(),
        branchType: z.number(),
        targetDefinitionRequest: z.unknown().optional(),
      }),
    )
    .parse(config(split.config).branchList)
  check(
    branches.length === program.bank.length + 1 &&
      outs(split.id).length === branches.length &&
      new Set(branches.map((x) => x.branchId)).size === branches.length,
    'V420_BRANCHES',
  )
  check(
    branch(split.id, only(branches.filter((x) => x.branchType === 2)).branchId).type === 'exit_flow',
    'V420_FALLBACK',
  )
  for (const { action } of program.bank) {
    const path = only(
      branches.filter(
        (v) =>
          v.branchType === 1 &&
          contains(v.targetDefinitionRequest, routeValue(b.config, action)) &&
          contains(v.targetDefinitionRequest, b.config.property) &&
          !b.config.actions.some(
            (a) => a.id !== action && contains(v.targetDefinitionRequest, routeValue(b.config, a.id)),
          ),
      ),
    )
    const send = branch(split.id, path.branchId)
    check(
      send.type === 'email_push' &&
        send.name === action &&
        outs(send.id).length === 1 &&
        next(only(outs(send.id))).type === 'exit_flow',
      'V420_ROUTE',
    )
    allowed.push(send.id)
  }
  check(
    ns.every((n) => (n.type === 'exit_flow' ? outs(n.id).length === 0 : allowed.includes(n.id))) &&
      es.every((e) => allowed.includes(e.source)),
    'V420_UNEXPECTED',
  )
  return { id: f.flow_id, status: f.mapping_status, seal: digest([f.flow_id, ns, es]) }
}
const cron42 = (b: Binding) =>
  '0 0 ' +
  scope(b)
    .autopilot!.hours.slice()
    .sort((a, b) => a - b)
    .join(',') +
  ' * * ?'
// Require an approved audience, real channel configs and semantic branch
// predicates from the project. No credentials or guessed audience fields.
export function buildGraph42(b: Binding, raw: unknown) {
  const m = material.parse(raw)
  const program = scope(b)
  check(m.run === b.config.run && Object.keys(m.emails).length === program.bank.length, 'V420_MATERIAL')
  const entry = {
    ...m.entry,
    crontab: cron42(b),
    entryControlLimits: {
      ...object.parse(m.entry.entryControlLimits),
      enableMultEntry: true,
      disableConcurrentEntry: true,
    },
  }
  const nodes = [
    { id: 'entry', type: 'repeat_trigger', name: 'entry', config: entry },
    { id: 'hook', name: 'hook', type: 'webhook_push', config: m.webhook },
    { id: 'split', type: 'feature_split_flow', name: 'split', config: m.split },
  ]
  const edges: { source: string; target: string; sourceBranchId?: string }[] = [
    { source: 'entry', target: 'hook' },
    {
      source: 'hook',
      target: m.wait ? 'wait' : 'split',
      sourceBranchId: z.string().parse(m.webhook.meetBranchId),
    },
  ]
  if (m.wait) {
    nodes.push({ id: 'wait', name: 'wait', type: 'time_control', config: m.wait })
    edges.push({ source: 'wait', target: 'split' })
  }
  const finish = (source: string, sourceBranchId?: string) => {
    const id = 'end_' + source
    nodes.push({ id, name: id, type: 'exit_flow', config: {} })
    edges.push({ source, target: id, ...(sourceBranchId && { sourceBranchId }) })
  }
  finish('hook', z.string().parse(m.webhook.notMeetBranchId))
  const branches = z
    .array(
      z.object({
        branchId: z.string(),
        branchType: z.number(),
        targetDefinitionRequest: z.unknown().optional(),
      }),
    )
    .parse(m.split.branchList)
  finish('split', only(branches.filter((x) => x.branchType === 2)).branchId)
  for (const { action } of program.bank) {
    const branch = only(
      branches.filter((x) => contains(x.targetDefinitionRequest, routeValue(b.config, action))),
    )
    nodes.push({
      id: 'mail_' + action,
      name: action,
      type: 'email_push',
      config: object.parse(m.emails[action]),
    })
    edges.push({ source: 'split', target: 'mail_' + action, sourceBranchId: branch.branchId })
    finish('mail_' + action)
  }
  inspectGraph42(b, {
    flow_id: '0',
    mapping_status: 0,
    node_list: nodes,
    edge_list: edges.map((x) => ({ ...x, source_branch_id: x.sourceBranchId })),
  })
  return { operation: 'build', flowName: b.config.run, tzOffset: 8, nodes, edges }
}
export async function provision42(
  s: Store,
  b: Binding,
  raw: unknown,
  authorization?: string,
  call: Command = cli,
) {
  const graph = buildGraph42(b, raw)
  const hash = digest([b.id, b.confirmationPlan!.version, graph])
  if (!authorization) return { hash, nodes: graph.nodes.length, run: b.config.run }
  check(authorization === hash, 'V420_DRAFT_APPROVAL')
  const prior = s.get('meta', b.id, 'native42')
  if (prior) {
    const saved = JSON.parse(prior)
    check(saved.hash === hash && saved.uuid, 'V420_VERIFY_DRAFT_BEFORE_RETRY')
    return { hash, uuid: saved.uuid }
  }
  const checked = new Set<string>()
  for (const n of graph.nodes) {
    if (!checked.has(n.type)) {
      const doc = await call(['engage-flow', 'node-config', 'schema', ...target, '--node-type', n.type])
      check(object.parse(doc).schema, 'V420_NODE_SCHEMA')
      checked.add(n.type)
    }
    const res = await call([
      'engage-flow',
      'node-config',
      'validate',
      ...target,
      '--node-type',
      n.type,
      '--operation-mode',
      'save_flow',
      '--config',
      JSON.stringify(n.config),
    ])
    check(object.parse(object.parse(res).validation).valid === true, 'V420_NODE_INVALID')
  }
  const save = async (req: unknown) =>
    object.parse(
      object.parse(await call(['engage-flow', 'flow', 'save', ...target, '--req', JSON.stringify(req)]))
        .result,
    )
  s.tx(() => {
    check(!s.get('meta', b.id, 'native42'), 'V420_DRAFT_BUSY')
    s.put('meta', b.id, JSON.stringify({ hash }), 'native42')
  })
  const built = await save(graph)
  check(built.status === 'ready_to_preview', 'V420_DRAFT_INCOMPLETE')
  const draftId = z.string().min(1).parse(built.draft_id)
  const preview = await save({
    operation: 'preview',
    draftId,
    expectedVersion: z.number().int().parse(built.draft_version),
  })
  check(preview.status === 'previewed' && preview.draft_id === draftId, 'V420_PREVIEW')
  const saved = await save({
    operation: 'commit',
    draftId,
    draftVersion: z.number().int().parse(preview.draft_version),
    confirmToken: z.string().min(1).parse(preview.confirm_token),
  })
  const uuid = z
    .string()
    .regex(/^\d+_\d+$/)
    .parse(typeof saved.result === 'string' ? saved.result : object.parse(saved.result).flow_uuid)
  const read = object.parse(
    object.parse(await call(['engage-flow', 'flow', 'get', ...target, '--flow-uuid', uuid])).flow,
  )
  check(
    read.flow_uuid === uuid && read.project_id === 1772 && read.flow_name === b.config.run,
    'V420_DRAFT_MISMATCH',
  )
  const remote = inspectGraph42(b, remote42.parse(read))
  s.tx(() => {
    s.put('meta', b.id, JSON.stringify({ hash, uuid }), 'native42')
    s.log('V4.2 · 已核验 Hermes 草稿 ' + uuid, b.id)
  })
  return { hash, uuid, remote }
}
export async function activate42(
  uuid: string,
  remote: { id: string; status: number },
  call: Command = cli,
) {
  if (remote.status === 6 || remote.status === 5) return
  check([1, 7].includes(remote.status), 'V420_HERMES_SUBMIT_REQUIRED')
  const request =
    remote.status === 1
      ? ['approve', '--flow-list', JSON.stringify([{ flowUuid: uuid }])]
      : ['recover', '--flow-id-list', JSON.stringify([remote.id])]
  await call(['engage-flow', 'flow', 'manage', ...target, '--action', ...request])
}
