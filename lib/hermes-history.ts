import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  check,
  dateKey,
  DomainError,
  hour,
  player,
  type Binding,
  type Decision,
  type Execution,
} from './domain'
import { hermesReader, type HermesResult } from './hermes-reader'
import { isLoginPolicy } from './login-model'
import { loginReader, type LoginResult } from './login-query'
import { cli, type Command } from './ta'

type Delivery = Execution['delivery']
type Receipt = { delivery: Delivery | 'unknown'; attempted?: boolean }
export type HistoryResult = {
  rows: (Receipt & {
    flow: string
    action: string
    recorded: Delivery
    matched: boolean
    login: boolean | null
  })[]
  checked: number
}

// Closed, one-account runs documented in docs/integration.md. Never enumerate
// active bindings or import these historical outcomes into a learning store.
const date = '2026-12-25'
const runs = [
  {
    run: 'CB0682_LIVE_1225145057',
    decision: 'De3ab19b17b964fbb',
    flowUuid: '0692_8510010165',
    nodeId: '7401',
    nodeUuid: '0692_90808178',
    action: 'cart',
  },
  {
    run: 'CB0682_LIVE_1225153121',
    decision: 'D34c7a048ea7e4d6f',
    flowUuid: '0693_107113108119',
    nodeId: '7427',
    nodeUuid: '0693_531176665',
    action: 'member',
  },
] as const

function readDecision(root: string, run: (typeof runs)[number]) {
  const folder = join(root, run.run)
  const file = join(folder, 'test.sqlite')
  try {
    check(lstatSync(folder).isDirectory() && lstatSync(file).isFile(), 'HERMES_HISTORY_INVALID')
    // Store would migrate the schema and enable WAL. This lookup only needs
    // one consistent snapshot of the decision and its original binding.
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = db
        .prepare(
          `SELECT d.id, d.scope, d.data, b.data AS binding
        FROM decision d LEFT JOIN binding b ON b.id=d.scope AND b.scope='' LIMIT 2`,
        )
        .all()
      check(rows.length === 1, 'HERMES_HISTORY_INVALID')
      const row = rows[0]
      const d: Decision = JSON.parse(String(row.data))
      const b: Binding = JSON.parse(String(row.binding))
      check(
        b.id === row.scope &&
          d.binding === b.id &&
          d.id === run.decision &&
          d.player === row.id &&
          player.safeParse(d.player).success &&
          isLoginPolicy(b.config) &&
          b.config.run === run.run &&
          d.write === 'accepted' &&
          d.eval.action === run.action &&
          d.route === run.run + '|' + run.action &&
          Number.isSafeInteger(d.at) &&
          dateKey(d.at) === date &&
          d.end === d.at + 72 * hour,
        'HERMES_HISTORY_INVALID',
      )
      const { id, player: account, at, end } = d
      const recorded = d.delivery
      check(
        recorded === 'sent' ||
          recorded === 'delivered' ||
          recorded === 'failed' ||
          recorded === 'blocked',
        'HERMES_HISTORY_INVALID',
      )
      return { run, window: { id, player: account, at, end }, recorded } as const
    } finally {
      db.close()
    }
  } catch {
    // File, SQLite and JSON errors can contain private paths or row content.
    throw new DomainError('HERMES_HISTORY_INVALID')
  }
}

function status(node: HermesResult, expected: string, account: string): Receipt {
  const { sent, failed, blocked = [], delivered = [], unconfirmed = [] } = node
  const recipients = [...sent, ...failed, ...blocked, ...unconfirmed]
  if (node.nodeUuid !== expected || recipients.length !== 1 || recipients[0] !== account)
    return { delivery: 'unknown' }
  if (delivered.length)
    return {
      delivery:
        sent.length && delivered.length === 1 && delivered[0] === account ? 'delivered' : 'unknown',
    }
  if (unconfirmed.length) return { delivery: 'unknown', attempted: true }
  if (failed.length) return { delivery: 'failed' }
  if (blocked.length) return { delivery: 'blocked' }
  return { delivery: 'sent' }
}

function login(result: LoginResult, end: number, now: number) {
  if (result.first !== null) return true
  // Same freshness guard as 1772 login feedback. A successful empty query
  // with a stale stream must stay undecided even for an old observation.
  return now >= end + hour / 4 && result.latest !== null && result.latest >= end ? false : null
}

export async function checkHermesHistory(
  call: Command = (args) => cli(args, 145_000),
  root = resolve('.data'),
  now = Date.now(),
): Promise<HistoryResult> {
  const records = runs.map((run) => readDecision(root, run))
  check(records[0].window.player !== records[1].window.player, 'HERMES_HISTORY_INVALID')
  check(Number.isSafeInteger(now) && records.every(({ window }) => window.at < now), 'LOGIN_WINDOW')
  const read = hermesReader(call)
  const history = []
  for (const { run, window, recorded } of records) {
    const { flowUuid, nodeId, action } = run
    const node = await read({ flowUuid, nodeId, date })
    const result = status(node, run.nodeUuid, window.player)
    history.push({
      flow: flowUuid.split('_')[0],
      action,
      ...result,
      recorded,
      matched: result.delivery === recorded,
    })
  }
  const logins = await loginReader(call)(
    records.map(({ window }) => window),
    now,
  )
  const rows = history.map((entry, i) => {
    const { window } = records[i]
    return { ...entry, login: login(logins.get(window.id)!, window.end, now) }
  })
  return { rows, checked: now }
}
