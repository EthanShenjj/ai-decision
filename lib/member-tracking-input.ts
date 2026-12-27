import { z } from 'zod'
import { randomGroups } from './evaluation'
import { importBytes, rosterLimit } from './evaluation-import'
import {
  arms,
  channels,
  cuts,
  rosterHeader,
  periodHeader,
  type Arm,
  type Channels,
  type Cut,
  type Totals,
  type TrackerMeta,
} from './member-contract'

export const day = 86_400_000
const key = /^[a-zA-Z0-9_.:][a-zA-Z0-9_.:-]{0,99}$/
const amount = z.number().int().nonnegative()
const ledger = z.strictObject({
  gross: amount,
  refund: amount,
  channel: amount,
  subsidy: amount,
  orders: amount,
  organic: amount,
})
const label = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^=+@\-＝＋＠－\p{Cc}\p{Cf}][^\p{Cc}\p{Cf}]*$/u)
const definition = z.strictObject({
  id: z.string().regex(key),
  revision: amount.min(1),
  source: z.enum(['simulation', 'workbench', 'external']),
  seed: amount.max(0xffffffff),
  n: amount.min(arms.length).max(rosterLimit),
  asOf: z.string(),
  graceDays: amount,
  minGain: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
  minLate: z.number().min(-1).max(1),
  maxOptout: z.number().min(0).max(1),
  version: label,
  scope: label,
  safe: z.boolean(),
  ledger: z.record(
    z.string().refine((v) => cuts.some((d) => String(d) === v)),
    ledger,
  ),
})

export function metadata(input: TrackerMeta): TrackerMeta {
  const result = definition.safeParse(input)
  if (!result.success)
    throw Error(
      '实验定义无效，请核对 ' + result.error.issues.map((i) => i.path.join('.') || '字段').join('、'),
    )
  instant(result.data.asOf, 'asOf')
  return result.data
}

// Date.parse by itself accepts dates like 2027-02-29 or 24:00:00.
export function instant(value: string, field: string) {
  const ms = Date.parse(value)
  if (
    !Number.isFinite(ms) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
    new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    throw Error(field + ' 需要有效的 UTC 时间，例如 2027-01-01T00:00:00Z')
  return ms
}

// Iterate over the text without materializing a million row objects. As with
// the workbench CSV contract, quoted cells are supported, embedded newlines are not.
function cells(line: string, index: number) {
  // Limit the split even on a malformed, very long line.
  if (!line.includes('"')) return line.split(',', 21)
  const result: string[] = []
  const token = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y
  for (;;) {
    const match = token.exec(line)
    if (!match) throw Error('第 ' + index + ' 行 CSV 引号错误')
    result.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'))
    if (!match[3] || result.length > 20) return result
  }
}
function* rows(text: string, header: string, meta: TrackerMeta) {
  if (
    typeof text !== 'string' ||
    text.length > importBytes ||
    (text.length * 3 > importBytes && new TextEncoder().encode(text).length > importBytes)
  )
    throw Error('每个文件应为不超过 64 MB 的 CSV')
  const expected = header.split(',')
  let order: number[] | undefined
  let count = 0
  const input = text.trimEnd()
  let start = input.charCodeAt(0) === 0xfeff ? 1 : 0
  while (start < input.length) {
    const stop = input.indexOf('\n', start)
    const line = input.slice(start, stop < 0 ? input.length : stop)
    start = stop < 0 ? input.length : stop + 1
    const row = cells(line.endsWith('\r') ? line.slice(0, -1) : line, ++count)
    if (count === 1) {
      if (row.join(',') !== header || row.length !== expected.length) {
        order = expected.map((k) => row.indexOf(k))
        if (row.length !== expected.length || order.includes(-1))
          throw Error('CSV 表头不匹配，应为 ' + header)
      }
      continue
    }
    if (count > rosterLimit + 1) throw Error('每个文件至多包含 200,000 人')
    if (row.length !== expected.length) throw Error('第 ' + count + ' 行列数不正确')
    const fields = order ? order.map((i) => row[i]) : row
    if (fields[0] !== meta.id || fields[1] !== String(meta.revision))
      throw Error('第 ' + count + ' 行实验 ID 或修订号不一致')
    yield fields
  }
  if (count < 2) throw Error('CSV 需要表头和至少一行数据')
}

function bit(value: string, field: string) {
  if (value !== '0' && value !== '1') throw Error(field + ' 必须为 0 或 1')
  return Number(value)
}
function integer(value: string, column: number, index: number, pending: boolean) {
  if (pending && !value) return 0
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('第 ' + index + ' 行 ' + periodHeader.split(',')[column] + ' 应为非负安全整数')
  return Number(value)
}

export const zeros = (): Channels => ({ push: 0, email: 0, sms: 0 })
export const totals = (): Totals => ({
  gross: 0,
  refund: 0,
  channel: 0,
  subsidy: 0,
  orders: 0,
  organic: 0,
})
const keys = Object.keys(totals()) as (keyof Totals)[]
export function add(a: number, b: number) {
  const c = a + b
  if (!Number.isSafeInteger(c)) throw Error('汇总值超过安全整数范围，请核对金额单位及订单数量')
  return c
}
export type Member = Totals & {
  arm: Arm
  at: number
  stage: string
  prior: number
  allowed: number
  authMissing: number
  out: number
  sent: Channels
  delivered: Channels
  seen: number
  complete: boolean
  late: boolean
}

export function readMembers(meta: TrackerMeta, text: string, issues: Set<string>) {
  const asOf = instant(meta.asOf, 'asOf')
  const members = new Map<string, Member>()
  const stages = new Set<string>()
  const groups = new Set<Arm>()
  let last = -Infinity
  for (const row of rows(text, rosterHeader, meta)) {
    const [, , id, group, t0, rawStage, prior] = row
    const arm = group as Arm
    const at = instant(t0, '名单 T0')
    if (at > asOf) throw Error('名单 T0 晚于数据截止时间')
    if (!key.test(id) || members.has(id)) throw Error('会员编号无效、重复或同一会员跨组')
    if (!arms.includes(arm)) throw Error('arm 须为 ai、rules 或 none')
    const stage = rawStage.trim() || '未提供'
    if (!stages.has(stage)) {
      if (stages.size >= 100) throw Error('入组阶段最多 100 类，请勿使用会员标识分群')
      if (!label.safeParse(stage).success || stage.length > 100 || stage === '全部会员')
        throw Error('会员阶段名称无效')
      stages.add(stage)
    }
    let allowed = 0,
      authMissing = 0
    for (let j = 0; j < channels.length; j++) {
      const auth = row[7 + j]
      if (!auth) {
        authMissing |= 1 << j
        issues.add('入组时的渠道授权有缺失，需补齐权限记录')
      } else if (bit(auth, channels[j])) allowed |= 1 << j
    }
    members.set(id, {
      ...totals(),
      arm,
      at,
      stage,
      prior: bit(prior, 'prior'),
      allowed,
      authMissing,
      out: 0,
      sent: zeros(),
      delivered: zeros(),
      seen: 0,
      complete: true,
      late: false,
    })
    last = Math.max(last, at)
    groups.add(arm)
  }
  if (members.size !== meta.n || groups.size !== arms.length) throw Error('名单人数不符或缺少实验组')
  if (meta.source !== 'external') {
    const order = randomGroups(meta.n, arms.length, meta.seed)
    const ids = Array.from(members.keys()).sort()
    for (let i = 0; i < ids.length; i++)
      if (members.get(ids[i])!.arm !== arms[order[i]]) throw Error('固定分组与原始名单和随机种子不匹配')
  }
  const ready = last + (90 + meta.graceDays) * day
  if (!Number.isFinite(new Date(ready).valueOf())) throw Error('退款宽限期无效')
  return { members, stages, asOf, ready }
}

export function segments(meta: TrackerMeta, inputs: string[]) {
  if (!Array.isArray(inputs) || inputs.length > cuts.length) throw Error('最多上传五个分段文件')
  const sorted = new Map<Cut, string>()
  for (const text of inputs) {
    const first = rows(text, periodHeader, meta).next().value!
    const cut = cuts.find((d) => first[3] === String(d))
    if (!cut) throw Error('end_day 必须为 3、7、30、60 或 90')
    if (sorted.has(cut)) throw Error('分段文件重复，请整批替换修订')
    sorted.set(cut, text)
  }
  return sorted
}

// Rows are already deduplicated by order and invoice upstream. The cumulative
// state here is local to one batch. A revision always rebuilds it from scratch.
export function applyPeriod(
  meta: TrackerMeta,
  members: Map<string, Member>,
  text: string,
  from: number,
  cut: Cut,
  issues: Set<string>,
) {
  const sum = totals()
  const asOf = instant(meta.asOf, 'asOf')
  let i = 1
  for (const row of rows(text, periodHeader, meta)) {
    i++
    const m = members.get(row[2])
    if (!m) throw Error('第 ' + i + ' 行会员不在入组名单中')
    if (m.seen === cut) throw Error('第 ' + i + ' 行会员在本段重复')
    if (row[3] !== String(cut)) throw Error('每个文件只能包含同一个 end_day 分段')
    m.seen = cut
    const complete = bit(row[19], 'complete')
    if (!complete) m.complete = false
    const values = keys.map((k, j) => {
      const v = integer(row[4 + j], 4 + j, i, !complete)
      m[k] = add(m[k], v)
      sum[k] = add(sum[k], v)
      return v
    })
    const [gross, refund, , , orders, organic] = values
    if (
      complete &&
      (refund > gross || organic > orders || gross > refund !== orders > 0 || orders > gross - refund)
    )
      throw Error('第 ' + i + ' 行实付、退款、有效订单与无补贴订单数不一致')
    if (cut === 90) m.late = orders > 0
    for (let j = 0; j < channels.length; j++) {
      const c = channels[j],
        mask = 1 << j
      const sent = integer(row[10 + j], 10 + j, i, !complete)
      const delivered = integer(row[13 + j], 13 + j, i, !complete)
      if (complete && delivered > sent) throw Error('第 ' + i + ' 行送达次数不能超过发送次数')
      if (sent && m.arm === 'none') issues.add('不触达组有本场景发送记录，请核查跨组污染')
      if (sent && (!(m.allowed & mask) || m.out & mask))
        issues.add('存在未授权或已撤权后发送，需核对授权流水')
      m.sent[c] = add(m.sent[c], sent)
      m.delivered[c] = add(m.delivered[c], delivered)
      const stamp = row[16 + j]
      if (!stamp) continue
      const at = instant(stamp, c + '_out')
      if (at > asOf || at < m.at + from * day || at >= m.at + cut * day)
        throw Error('第 ' + i + ' 行首次撤权时间不在该分段内或晚于截止时间')
      if (m.out & mask) throw Error('同一会员在该渠道的首次撤权记录重复')
      m.out |= mask
    }
  }
  const expected = meta.ledger[cut]
  if (!expected || keys.some((k) => expected[k] !== sum[k])) {
    issues.add('第 ' + cut + ' 天分段' + (expected ? '金额或订单合计与对账单不符' : '缺少对账单'))
    return false
  }
  return true
}
