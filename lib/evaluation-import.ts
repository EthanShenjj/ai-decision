import { parseCSV } from './csv'
import { emptyArm, randomGroups, recordOutcome, validSeed, type EvaluationRun } from './evaluation'

export const rosterLimit = 200_000
export const importBytes = 64 * 1024 * 1024
const assignmentHeader = ['player_key', 'group_id', 'strategy', 'seed', 'member_count', 'strategy_count']
const settlementHeader = ['player_key', 'gross_cents', 'cost_cents']
const playerKey = /^[a-zA-Z0-9_.:][a-zA-Z0-9_.:-]{0,99}$/

export type Allocation = {
  seed: number
  names: string[]
  // Ordered by player_key so file order never affects the randomization.
  groups: Map<string, number>
}

function rowsOf(text: string, headers: string[]) {
  if (new TextEncoder().encode(text).length > importBytes) throw Error('文件不能超过 64 MB')
  const rows = parseCSV(text) as Record<string, string>[]
  if (!rows.length || rows.length > rosterLimit) throw Error('文件须有 1 至 200,000 行数据。')
  if (Object.keys(rows[0]).length !== headers.length || !headers.every((h) => Object.hasOwn(rows[0], h)))
    throw Error('请仅保留 ' + headers.join(',') + ' 列。')
  const seen = new Set<string>()
  for (const [i, row] of rows.entries()) {
    const key = row.player_key
    if (!playerKey.test(key))
      throw Error(
        '第 ' +
          (i + 2) +
          ' 行 player_key 无效。请使用 1 至 100 位字母、数字、点、冒号、下划线或非开头的短横线。',
      )
    if (seen.has(key)) throw Error('第 ' + (i + 2) + ' 行 player_key 重复。每人只能有一行。')
    seen.add(key)
  }
  return rows
}

export function readRoster(text: string) {
  return rowsOf(text, ['player_key']).map((r) => r.player_key)
}

export function readSeed(text: string) {
  if (!/^\d+$/.test(text) || !validSeed(Number(text)))
    throw Error('随机种子必须是 0 至 4294967295 的整数。')
  return Number(text)
}

function strategies(input: string[]) {
  const names = input.map((value) => value.trim())
  if (names.length < 2 || names.length > 6) throw Error('请选择 2 至 6 项策略。')
  // Names are exported as text cells. Reject formulas instead of adding a
  // leading apostrophe that would change the name when restoring a split.
  if (
    names.some((name) => !name || name.length > 32 || /^(?:[=+@\-＝＋＠－])|[\p{Cc}\p{Cf}]/u.test(name))
  )
    throw Error('策略名需为 1 至 32 个字符，不能包含控制字符或以公式符号开头。')
  if (new Set(names).size !== names.length) throw Error('策略名称不能重复。')
  return names
}

export function assignRoster(players: string[], labels: string[], seed: number): Allocation {
  const names = strategies(labels)
  readSeed(String(seed))
  if (players.length > rosterLimit || players.some((k) => !playerKey.test(k)))
    throw Error('名单人数超限或 player_key 无效。')
  if (players.length < names.length) throw Error('名单人数少于策略数。每组至少需要一名成员。')
  const sorted = [...players].sort()
  const order = randomGroups(sorted.length, names.length, seed)
  const groups = new Map(sorted.map((id, i) => [id, order[i]]))
  if (groups.size !== sorted.length) throw Error('名单中的 player_key 重复。')
  return { names, seed, groups }
}

export function assignmentRows({ seed, names, groups }: Allocation) {
  return [
    assignmentHeader,
    ...Array.from(groups, ([id, group]) => [
      id,
      group + 1,
      names[group],
      seed,
      groups.size,
      names.length,
    ]),
  ]
}

export function settlementTemplate({ groups }: Allocation) {
  return [settlementHeader, ...Array.from(groups.keys(), (id) => [id, '', ''])]
}

export function restoreAllocation(text: string): Allocation {
  const rows = rowsOf(text, assignmentHeader)
  const { seed, strategy_count } = rows[0]
  if (!/^[2-6]$/.test(strategy_count)) throw Error('分组文件中的策略数无效。')
  const names = Array<string>(Number(strategy_count)).fill('')
  for (const [i, r] of rows.entries()) {
    const index = Number(r.group_id) - 1
    if (
      r.seed !== seed ||
      r.member_count !== String(rows.length) ||
      r.strategy_count !== strategy_count ||
      !/^[1-6]$/.test(r.group_id) ||
      index >= names.length ||
      !r.strategy ||
      (names[index] && names[index] !== r.strategy)
    )
      throw Error('第 ' + (i + 2) + ' 行与分组文件不一致。请使用完整的原始分组文件。')
    names[index] = r.strategy
  }
  const result = assignRoster(
    rows.map((r) => r.player_key),
    names,
    readSeed(seed),
  )
  if (rows.some((r) => result.groups.get(r.player_key)! + 1 !== Number(r.group_id)))
    throw Error('名单、种子与分组结果不匹配。请使用原始分组文件。')
  return result
}

function cents(value: string, key: string, line: number) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('第 ' + line + ' 行 ' + key + ' 须为非负安全整数，金额单位为分。')
  return Number(value)
}

export function evaluateSettlement(allocation: Allocation, text: string): EvaluationRun {
  const { names, seed, groups } = allocation
  const rows = rowsOf(text, settlementHeader)
  const arms = names.map((name, i) => emptyArm('group-' + i, name))
  let income = 0,
    cost = 0
  for (const [i, r] of rows.entries()) {
    const index = groups.get(r.player_key)
    if (index === undefined) throw Error('第 ' + (i + 2) + ' 行 player_key 不在原分组名单中。')
    const gross = cents(r.gross_cents, 'gross_cents', i + 2)
    const expense = cents(r.cost_cents, 'cost_cents', i + 2)
    income += gross
    cost += expense
    if (!Number.isSafeInteger(income) || !Number.isSafeInteger(cost))
      throw Error('合计金额超出安全整数范围。请核对金额单位。')
    recordOutcome(arms[index], gross, expense)
  }
  if (rows.length !== groups.size)
    throw Error(
      '缺少 ' + (groups.size - rows.length) + ' 名成员的结算记录。零订单和未触达成员也必须各占一行。',
    )
  return { kind: 'import', name: '自有实验 · ' + seed, seed, arms }
}
