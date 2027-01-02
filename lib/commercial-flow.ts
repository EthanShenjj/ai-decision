import { inventory43, verifyChannels43 } from './channels43'
import { remote42, inspectGraph42 } from './hermes42'
import { z } from 'zod'
import { check, DomainError, type Binding } from './domain'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { flowMap, flowStatus, type FlowMap } from './hermes-reconciliation'
import { type Command, cli } from './ta'
import { type Store, digest } from './store'
const uuid = z
  .string()
  .regex(/^\d+_\d+$/)
  .max(100)
const project = ['--project-id', '1772', '--host', 'https://web-ta-demo.thinkingdata.cn']
const listing = z.object({
  total: z.number().int().nonnegative(),
  items: z.array(z.object({ flow_uuid: uuid, project_id: z.literal(1772), flow_name: z.string() })),
})
const detail = z.object({
  flow: z.object({
    flow_uuid: uuid,
    project_id: z.literal(1772),
    flow_name: z.string(),
    node_list: z.array(
      z.object({
        node_id: z.string().regex(/^\d{1,20}$/),
        type: z.string(),
        name: z.string().nullish(),
      }),
    ),
  }),
})
const tagged = (name: string, id: string) => name === id || name.startsWith('[' + id + ']')
type Discovery = {
  scanned: number
  matched: number
  map?: FlowMap
  remote?: ReturnType<typeof inspectGraph42>
  fingerprint?: string
}
export async function discoverFlow(b: Binding, call: Command = cli): Promise<Discovery> {
  const p = b.config
  check(isCoffeebarExperiment(p) && p.experiment?.optimization?.intelligence?.program, 'DISCOVERY_SCOPE')
  const data = listing.parse(
    await call([
      'engage-flow',
      'flow',
      'list',
      ...project,
      '--jq',
      '{total,items:[.items[]|{flow_uuid,project_id,flow_name}]}',
    ]),
  )
  check(data.total === data.items.length, 'DISCOVERY_PARTIAL')
  const matches = data.items.filter((v) => tagged(v.flow_name, p.run))
  if (!matches.length) return { scanned: data.total, matched: 0 }
  check(matches.length === 1, 'DISCOVERY_AMBIGUOUS')
  const flowUuid = matches[0].flow_uuid
  const smart = p.experiment.optimization.intelligence.program.autopilot
  const raw = await call([
    'engage-flow',
    'flow',
    'get',
    ...project,
    '--flow-uuid',
    flowUuid,
    '--jq',
    smart
      ? '{flow:(.flow|{flow_uuid,flow_id,project_id,flow_name,mapping_status,node_list:[.node_list[]|{id,node_id,type,name,config}],edge_list:[.edge_list[]|{source,target,source_branch_id}]})}'
      : '{flow:(.flow|{flow_uuid,project_id,flow_name,node_list:[.node_list[]|{node_id,type,name}]})}',
  ])
  const { flow } = detail.parse(raw)
  const graph = smart ? z.object({ flow: remote42 }).parse(raw).flow : undefined
  const remote = graph ? inspectGraph42(b, graph) : undefined
  if (smart?.journey && graph) verifyChannels43(graph.node_list, await inventory43(call))
  check(flow.flow_uuid === flowUuid && flow.flow_name === matches[0].flow_name, 'DISCOVERY_CHANGED')
  const nodes: Record<string, string> = {}
  const bank = p.experiment.optimization.intelligence.program.bank
  check(
    flow.node_list.filter((n) => n.type === 'webhook_push').length === 1 &&
      new Set(flow.node_list.map((n) => n.node_id)).size === flow.node_list.length,
    'DISCOVERY_WEBHOOK',
  )
  for (const n of flow.node_list) {
    if (!n.type.endsWith('_push') || n.type === 'webhook_push') continue
    const selected = bank.filter((a) => tagged(n.name ?? '', a.action))
    check(
      n.type === 'email_push' && selected.length === 1 && selected[0].channel === 'email',
      'DISCOVERY_NODE',
    )
    check(!Object.values(nodes).includes(selected[0].action), 'DISCOVERY_DUPLICATE_ROUTE')
    nodes[n.node_id] = selected[0].action
  }
  check(
    bank.every((a) => Object.values(nodes).includes(a.action)),
    'DISCOVERY_INCOMPLETE',
  )
  return {
    scanned: data.total,
    matched: 1,
    map: { flowUuid, nodes },
    ...(remote && { remote }),
    fingerprint: digest([
      b.id,
      p.run,
      flowUuid,
      flow.node_list,
      nodes,
      bank,
      ...(remote ? [remote.seal] : []),
    ]),
  }
}
// Approval is tied to the exact version, route set and campaign, never inferred from a name.
export async function syncFlow(
  s: Store,
  b: Binding,
  call: Command = cli,
  authorizedFingerprint?: string,
) {
  const existing = flowStatus(s, b)
  const adaptive = b.config.experiment?.optimization?.intelligence?.program?.adaptive
  if (existing?.version && !adaptive) return { pinned: existing.version }
  if (!existing?.version && existing?.error !== 'HERMES_MAP_REQUIRED')
    throw new DomainError(existing?.error ?? 'DISCOVERY_FAILED')
  const proposal = await discoverFlow(b, call).catch((error) => {
    if (b.config.experiment?.optimization?.intelligence?.program?.autopilot)
      s.tx(() =>
        s.put(
          'meta',
          b.id,
          JSON.stringify({ scanned: 0, matched: 0, checked: s.now() }),
          'flow-check41',
        ),
      )
    throw error
  })
  if (adaptive) {
    s.tx(() =>
      s.put(
        'meta',
        b.id,
        JSON.stringify({
          scanned: proposal.scanned,
          remote: proposal.remote,
          matched: proposal.matched,
          fingerprint: proposal.fingerprint,
          mapping: proposal.map && digest([proposal.map.flowUuid, proposal.map.nodes]),
          checked: s.now(),
        }),
        'flow-check41',
      ),
    )
    if (existing?.version) {
      const pinned = flowMap(s, b, false)
      check(
        proposal.map &&
          pinned.flowUuid === proposal.map.flowUuid &&
          digest(pinned.nodes) === digest(proposal.map.nodes),
        'DISCOVERY_CHANGED',
      )
      const seal = s.get('meta', b.id, 'flow-seal41')
      check(!seal || seal === proposal.fingerprint, 'DISCOVERY_CHANGED')
      if (
        !seal &&
        (!b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey ||
          authorizedFingerprint === proposal.fingerprint)
      )
        s.tx(() => s.put('meta', b.id, proposal.fingerprint!, 'flow-seal41'))
      return { ...proposal, pinned: pinned.flowUuid }
    }
  }
  if (
    proposal.map &&
    proposal.fingerprint &&
    (b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
      ? authorizedFingerprint
      : process.env.HERMES_APPROVED_FINGERPRINT) === proposal.fingerprint
  ) {
    const map: FlowMap = proposal.map
    s.tx(() => {
      check(
        flowStatus(s, b)?.error === 'HERMES_MAP_REQUIRED' &&
          !s.get('meta', map.flowUuid, 'hermes-flows'),
        'HERMES_FLOW_REUSED',
      )
      const manual = JSON.parse(process.env.HERMES_EXECUTION_MAP ?? '{}') as Record<string, FlowMap>
      check(!Object.values(manual).some((m) => m.flowUuid === map.flowUuid), 'HERMES_FLOW_REUSED')
      s.put('meta', map.flowUuid, b.id, 'hermes-flows')
      s.put('meta', 'flow', JSON.stringify(map), 'hermes:' + b.id)
      if (adaptive) s.put('meta', b.id, proposal.fingerprint!, 'flow-seal41')
      s.log(
        (b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
          ? 'V4.3'
          : proposal.remote
            ? 'V4.2'
            : adaptive
              ? 'V4.1'
              : 'V4.0') +
          ' · 核准并锁定 Hermes 版本 ' +
          map.flowUuid,
        b.id,
      )
    })
  }
  return proposal
}
