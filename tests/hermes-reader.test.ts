import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hermesReader } from '../lib/hermes-reader'

const input = { flowUuid: '0693_107113108119', nodeId: '7427', date: '2026-12-25' }
const node = { id: '0693_531176665', node_id: input.nodeId, type: 'email_push' }
const flow = { project_id: 1772, flow_uuid: input.flowUuid, node_list: [node] }
function group(...accounts: string[]) {
  return {
    total: accounts.length,
    page_count: accounts.length ? 1 : 0,
    rows: accounts.map((id, i) => ({ '#account_id': id, '#user_id': String(i + 1) })),
  }
}

test('Hermes reads one exact 1772 email node in project time and never infers delivery or failure', async () => {
  const calls: string[] = []
  const read = hermesReader(async (args) => {
    const value = (name: string) => args[args.indexOf(name) + 1]
    assert.equal(value('--host'), 'https://web-ta-demo.thinkingdata.cn')
    assert.equal(value('--project-id'), '1772')
    assert.equal(value('--flow-uuid'), input.flowUuid)
    if (args[1] === 'flow') {
      assert.deepEqual(args.slice(0, 3), ['engage-flow', 'flow', 'get'])
      assert.match(value('--jq'), /node_list/)
      assert.doesNotMatch(value('--jq'), /config/)
      calls.push('flow')
      return { flow }
    }
    assert.deepEqual(args.slice(0, 3), ['engage-flow', 'node-user', 'run'])
    assert.equal(value('--node-uuid'), node.id)
    assert.equal(value('--start-time'), input.date)
    assert.equal(value('--end-time'), input.date)
    assert.equal(value('--show-time-zone'), '8.0')
    assert.equal(value('--is-summary'), 'true')
    assert.equal(value('--limit'), '1000')
    const indicator = value('--indicator-name')
    calls.push(indicator)
    return indicator === 'actualTrigger' ? group('A', 'B') : group('A')
  })
  assert.deepEqual(await read(input), {
    nodeUuid: node.id,
    emailNodes: [node.node_id],
    sent: ['A'],
    failed: [],
    unconfirmed: ['B'],
  })
  assert.deepEqual(calls, ['flow', 'actualTrigger', 'trigger'])
})

test('rejects invalid selectors, version mismatches and ambiguous nodes before reading lists', async () => {
  const read = hermesReader(async () => assert.fail('must reject before contacting Hermes'))
  for (const change of [
    { flowUuid: '--host' },
    { date: '2026-02-29' },
    { nodeId: '7427x' },
    { project: 123 },
  ])
    await assert.rejects(read({ ...input, ...change }), /HERMES_REQUEST_INVALID/)
  for (const change of [
    { project_id: 1773 },
    { flow_uuid: '0693_111111' },
    { node_list: [] },
    { node_list: [{ ...node, type: 'webhook_push' }] },
    { node_list: [node, { ...node, node_id: '7428' }] },
    { node_list: [node, { ...node, id: '0693_22' }] },
  ]) {
    const query = hermesReader(async (args) => {
      assert.equal(args[1], 'flow')
      return { flow: { ...flow, ...change } }
    })
    await assert.rejects(query(input), /HERMES_(FLOW|NODE)_MISMATCH/)
  }
})

function readGroups(attempted: unknown, sent: unknown = group()) {
  return hermesReader(async (args) =>
    args[1] === 'flow' ? { flow } : args.includes('actualTrigger') ? attempted : sent,
  )(input)
}

test('distinguishes truly empty audiences from partial, malformed, or ambiguous results', async () => {
  assert.deepEqual(await readGroups(group()), {
    nodeUuid: node.id,
    emailNodes: [node.node_id],
    sent: [],
    failed: [],
    unconfirmed: [],
  })
  for (const change of [
    { total: 2 },
    { total: 1001 },
    { page_count: 2 },
    { has_more: true },
    { truncated: true },
    { rows: [{}] },
    group(''),
    group('A', 'A'),
    { ...group('A', 'B'), rows: [...group('A').rows, ...group('B').rows] },
  ]) {
    const malformed = { ...group('A'), ...change }
    const error = /HERMES_(QUERY_INCOMPLETE|IDENTITY_NOT_UNIQUE)/
    await assert.rejects(readGroups(malformed), error)
    await assert.rejects(readGroups(group('A'), malformed), error)
  }
})

test('inconsistent success and attempt snapshots never produce partial feedback', async () => {
  await assert.rejects(readGroups(group('A'), group('B')), /HERMES_SEGMENT_MISMATCH/)
  await assert.rejects(readGroups(group('A', 'B'), group('B')), /HERMES_SEGMENT_MISMATCH/)
})

test('never certifies email-only coverage if another channel could reach holdouts', async () => {
  const webhook = { type: 'webhook_push', node_id: '7419', id: '0693_456' }
  for (const type of ['sms_push', 'message_push', 'webhook_push', 'unknown_push']) {
    const extra = { type, node_id: '7418', id: '0693_457' }
    const read = hermesReader(async (args) => {
      assert.equal(args[1], 'flow')
      return { flow: { ...flow, node_list: [webhook, node, extra] } }
    })
    await assert.rejects(read(input), /HERMES_NODE_COVERAGE/)
  }
})

test('shares complete email node metadata only within one sync and always refreshes daily audiences', async () => {
  let lookups = 0,
    reports = 0
  const next = { ...node, node_id: '7428', id: '0693_123' }
  const webhook = { type: 'webhook_push', node_id: '7419', id: '0693_456' }
  const call = async (args: string[]) => {
    if (args[1] === 'flow') {
      lookups++
      return { flow: { ...flow, node_list: [webhook, node, next] } }
    }
    reports++
    return group()
  }
  const read = hermesReader(call)
  const [a, b] = await Promise.all([read(input), read({ ...input, nodeId: next.node_id })])
  assert.deepEqual(a.emailNodes, [node.node_id, next.node_id])
  assert.equal(b.nodeUuid, next.id)
  await read(input)
  assert.equal(lookups, 1)
  assert.equal(reports, 6)
  await hermesReader(call)(input)
  assert.equal(lookups, 2)
})
