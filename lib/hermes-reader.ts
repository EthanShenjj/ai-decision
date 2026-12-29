import { z } from 'zod'
import { check, player } from './domain'
import type { Command } from './ta'

// Hermes exposes daily, deduplicated node audiences. These have no event time,
// provider receipt ID, or proof of delivery. Keep them separate from timed events.
const uuid = z
  .string()
  .regex(/^[0-9]+_[0-9]+$/)
  .max(100)
const nodeId = z.string().regex(/^\d{1,20}$/)
const request = z.strictObject({ flowUuid: uuid, nodeId, date: z.iso.date() })
export type HermesRead = z.infer<typeof request>
export type HermesResult = {
  nodeUuid: string
  emailNodes?: string[]
  sent: string[]
  failed: string[]
  unconfirmed?: string[]
  blocked?: string[]
  delivered?: string[]
}

const project = ['--project-id', '1772', '--host', 'https://web-ta-demo.thinkingdata.cn']
// Omit campaign content and channel configuration at the CLI boundary.
const selectNodes = '{flow:(.flow | {project_id,flow_uuid,node_list:[.node_list[]|{node_id,id,type}]})}'
const flowDetail = z.object({
  flow: z.object({
    project_id: z.literal(1772),
    flow_uuid: uuid,
    node_list: z.array(z.object({ node_id: nodeId, id: uuid, type: z.string() })),
  }),
})
const limit = 1000
const segment = z.object({
  total: z.number().int().min(0).max(limit),
  has_more: z.literal(false).optional(),
  truncated: z.literal(false).optional(),
  page_count: z.number().int().min(0).max(1),
  rows: z.array(z.object({ '#account_id': player, '#user_id': z.string().regex(/^\d+$/) })),
})

function members(raw: unknown) {
  const result = segment.safeParse(raw)
  check(
    result.success &&
      result.data.rows.length === result.data.total &&
      (result.data.total === 0 || result.data.page_count === 1),
    'HERMES_QUERY_INCOMPLETE',
  )
  const accounts = new Map(result.data.rows.map((r) => [r['#account_id'], r['#user_id']]))
  check(
    accounts.size === result.data.total && new Set(accounts.values()).size === accounts.size,
    'HERMES_IDENTITY_NOT_UNIQUE',
  )
  return accounts
}

export function hermesReader(call: Command) {
  async function loadFlow(flowUuid: string) {
    const detail = flowDetail.safeParse(
      await call([
        'engage-flow',
        'flow',
        'get',
        ...project,
        '--flow-uuid',
        flowUuid,
        '--jq',
        selectNodes,
      ]),
    )
    check(detail.success && detail.data.flow.flow_uuid === flowUuid, 'HERMES_FLOW_MISMATCH')
    const nodes = detail.data.flow.node_list
    check(
      new Set(nodes.map((n) => n.node_id)).size === nodes.length &&
        new Set(nodes.map((n) => n.id)).size === nodes.length,
      'HERMES_NODE_MISMATCH',
    )
    // The 1772 decision canvas uses at most one decision Webhook. An extra
    // touchpoint could contact holdouts without appearing in the email lists.
    check(
      nodes.filter((n) => n.type === 'webhook_push').length <= 1 &&
        nodes.every(
          (n) => !n.type.endsWith('_push') || n.type === 'email_push' || n.type === 'webhook_push',
        ),
      'HERMES_NODE_COVERAGE',
    )
    return new Map(nodes.filter((n) => n.type === 'email_push').map((n) => [n.node_id, n.id]))
  }

  // One reader per sync. Share version metadata across dates and concurrent
  // node reads, but always re-query the two live audiences.
  const flows = new Map<string, ReturnType<typeof loadFlow>>()
  return async (input: HermesRead): Promise<HermesResult> => {
    check(request.safeParse(input).success, 'HERMES_REQUEST_INVALID')
    const { flowUuid } = input
    let metadata = flows.get(flowUuid)
    if (!metadata) {
      metadata = loadFlow(flowUuid).catch((err) => {
        flows.delete(flowUuid)
        throw err
      })
      flows.set(flowUuid, metadata)
    }
    const emails = await metadata
    // Numeric node IDs belong to the UI. Drill down with the canvas UUID,
    // scoped to the specified version. Never count a decision Webhook as a send.
    const nodeUuid = emails.get(input.nodeId)
    check(nodeUuid, 'HERMES_NODE_MISMATCH')
    const read = async (indicator: 'actualTrigger' | 'trigger') =>
      members(
        await call([
          'engage-flow',
          'node-user',
          'run',
          ...project,
          '--flow-uuid',
          flowUuid,
          '--node-uuid',
          nodeUuid,
          '--indicator-name',
          indicator,
          '--start-time',
          input.date,
          '--end-time',
          input.date,
          '--show-time-zone',
          '8.0',
          '--is-summary',
          'true',
          '--limit',
          String(limit),
          '--timeout-seconds',
          '120',
        ]),
      )
    const attempted = await read('actualTrigger')
    const sent = await read('trigger')
    for (const [id, uid] of sent) check(attempted.get(id) === uid, 'HERMES_SEGMENT_MISMATCH')
    // An absent success row may be pending or late. Never infer failure by subtraction.
    return {
      nodeUuid,
      emailNodes: [...emails.keys()],
      sent: [...sent.keys()],
      failed: [],
      unconfirmed: [...attempted.keys()].filter((id) => !sent.has(id)),
    }
  }
}
