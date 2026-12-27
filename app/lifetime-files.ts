import { importBytes, restoreAllocation } from '@/lib/evaluation-import'
import {
  arms,
  rosterHeader,
  type TrackerInput,
  type TrackerMeta,
  type TrackingReport,
} from '@/lib/member-contract'
import { trackMembers } from '@/lib/member-tracking'
import { readMembers } from '@/lib/member-tracking-input'

export async function readText(file: File, json = false) {
  if (file.size > (json ? 1024 ** 2 : importBytes))
    throw Error(json ? '实验定义不能超过 1 MB。' : '每份 CSV 不能超过 64 MB。')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('无法读取文件，请检查文件是否为 UTF-8 编码。')
  }
}

export async function readTrackingBatch(files: File[]) {
  let roster = '',
    hasRoster = false
  const defs = files.filter((f) => /\.json$/i.test(f.name))
  if (defs.length !== 1 || files.length < 2 || files.length > 7)
    throw Error('请选择一份实验定义 JSON、一份名单 CSV 和最多五份分段 CSV。')
  const text = await readText(defs[0], true)
  let meta: TrackerInput['meta']
  try {
    meta = JSON.parse(text)
  } catch {
    throw Error('实验定义不是有效的 JSON。请对照模板检查字段和标点。')
  }
  const periods: string[] = []
  for (const file of files) {
    if (file === defs[0]) continue
    if (!/\.csv$/i.test(file.name)) throw Error('请只选择 JSON 和 CSV 文件。')
    const content = await readText(file)
    const header = content.split('\n', 1)[0].replaceAll('"', '').trim().split(',')
    if (header.includes('arm')) {
      if (hasRoster) throw Error('一次只能导入一份入组名单。')
      hasRoster = true
      roster = content
    } else if (header.includes('end_day')) periods.push(content)
    else throw Error('无法识别 CSV 表头，请保留名单的 arm 或分段的 end_day 列。')
  }
  if (!hasRoster) throw Error('缺少入组名单。')
  return prepareTrackingBatch({ meta, roster, periods })
}

export async function readTrackingFiles(files: File[]) {
  return (await readTrackingBatch(files)).report
}

// Keep the local registration separate from TrackingReport and from all exports.
type Digests = { rosterDigest: string; resultDigest: string }
export type TrackingBatch = Digests & { report: TrackingReport }
export type TrackingRevision = Digests & { meta: TrackerMeta }

async function digest(text: string) {
  if (!globalThis.crypto?.subtle)
    throw Error('浏览器无法在当前页面核对入组名单，请通过 HTTPS 或本机 localhost 打开后重试。')
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

function cohort(input: TrackerInput, meta: TrackerMeta) {
  // Use the same CSV parser and UTC milliseconds as the importer. The validated
  // key and arm never contain commas. Row order, quoting and revision may change.
  const { members } = readMembers(meta, input.roster, new Set())
  const rows: string[] = []
  for (const [key, m] of members) rows.push([key, m.at, m.arm].join(','))
  return rows.sort().join('\n')
}

export async function prepareTrackingBatch(input: TrackerInput): Promise<TrackingBatch> {
  const report = trackMembers(input)
  const rosterDigest = await digest(cohort(input, report.meta))
  const resultDigest = await digest(JSON.stringify(report))
  return { report, rosterDigest, resultDigest }
}

const fixedFields = [
  'minGain',
  'minLate',
  'maxOptout',
  'graceDays',
  'source',
  'seed',
  'n',
  'version',
  'scope',
] as const

export function registerRevision(history: Map<string, TrackingRevision>, batch: TrackingBatch) {
  const { report, rosterDigest, resultDigest } = batch
  const { meta } = report
  const previous = history.get(meta.id)
  if (previous) {
    const old = previous.meta
    if (meta.revision < old.revision) throw Error('该修订号早于已导入版本，请使用最新的完整批次。')
    const changed = fixedFields.filter((k) => old[k] !== meta[k])
    if (changed.length)
      throw Error('同一实验不能修改已登记的 ' + changed.join('、') + '。请核对原实验定义。')
    if (Date.parse(meta.asOf) < Date.parse(old.asOf))
      throw Error('数据截止时间 asOf 不能早于已导入版本。')
    if (rosterDigest !== previous.rosterDigest)
      throw Error('会员名单、首次入组时间 T0 或分组与原实验不一致，请核对原始名单。')
    if (meta.revision === old.revision && resultDigest !== previous.resultDigest)
      throw Error('同一修订号的结果不一致，请更新修订号后重新导入全部文件。')
  }
  history.set(meta.id, { meta: { ...meta }, rosterDigest, resultDigest })
  return report
}

export function restoreTemplate(text: string) {
  const { names, groups, seed } = restoreAllocation(text)
  if (names.length !== 3) throw Error('长期价值需要三个原始组，依次为 AI、人工规则和本场景不触达。')
  const id = 'WORKBENCH_' + seed
  // All missing enrollment facts must be supplied by the operator, never inferred from outcomes.
  const rows = [rosterHeader]
  for (const [player, index] of groups)
    rows.push([id, 1, player, arms[index], '', '', '', '', '', ''].join(','))
  return { id, n: groups.size, names, seed, roster: rows.join('\n') }
}
