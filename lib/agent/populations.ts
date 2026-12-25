import { z } from 'zod'
import { check, DomainError, player, type Row } from '../domain'
import { random } from '../engine'
import { parseCSV } from '../csv'

export const sampleLimit = 10000
export const csvLimit = 5000
export const fileLimit = 1500000
export const sourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sample'), size: z.number().int().min(1).max(sampleLimit) }),
  z.strictObject({ kind: z.literal('csv'), text: z.string().min(1).max(fileLimit) }),
])
export type Source = z.infer<typeof sourceSchema>
export type Member = { key: string; values: Row; ages?: number[] }
export type Population = { members: Member[]; history: 'generated' | 'provided' | 'platform' }
type AdapterRegistry = { [K in Source['kind']]: (source: Extract<Source, { kind: K }>) => Population }

export const templateColumns = [
  'player_key',
  'inactive_days',
  'total_pay',
  'segment',
  'push_allowed',
  'sms_allowed',
  'email_allowed',
  'webhook_allowed',
  'in_app_allowed',
  'contact_hours_ago',
]

function samples(size: number): Population {
  const rng = random(20261225)
  return {
    history: 'generated',
    members: Array.from({ length: size }, (_, i) => {
      const key = 'SIM_' + (i + 1)
      const values = {
        player_key: key,
        inactive_days: Math.floor(rng() * 31),
        total_pay: rng() < 0.32 ? 0 : Math.floor(rng() * 600),
        segment: rng() < 0.5 ? 'A' : 'B',
        push_allowed: rng() < 0.76,
        sms_allowed: rng() < 0.64,
        email_allowed: rng() < 0.58,
        webhook_allowed: rng() < 0.7,
        in_app_allowed: rng() < 0.8,
      }
      const ages = Array.from({ length: Math.floor(rng() * 5) }, () => Math.floor(rng() * 336))
      return { key, values, ages }
    }),
  }
}

function upload(text: string): Population {
  check(new TextEncoder().encode(text).length <= fileLimit, 'CSV 文件不能超过 1.5 MB')
  let rows: Row[]
  try {
    rows = parseCSV(text)
  } catch (error) {
    throw new DomainError(error instanceof Error ? error.message : 'CSV 格式错误')
  }
  check(rows.length > 0 && rows.length <= csvLimit, 'CSV 需包含 1 至 5000 行数据')
  check(Object.hasOwn(rows[0], 'player_key'), '缺少 player_key 列')
  const provided = Object.hasOwn(rows[0], 'contact_hours_ago')
  const seen = new Set<string>()
  const members = rows.map((values, i) => {
    const line = '第 ' + (i + 2) + ' 行'
    const key = String(values.player_key)
    check(player.safeParse(key).success, 'player_key 无效', line)
    check(!seen.has(key), 'player_key 重复', line)
    seen.add(key)
    let ages: number[] | undefined
    if (provided) {
      const raw = String(values.contact_hours_ago)
      const parts = raw ? raw.split(';') : []
      check(
        parts.every((v) => /^\d+(\.\d+)?$/.test(v.trim()) && Number.isFinite(Number(v))),
        'contact_hours_ago 请用分号分隔非负小时数',
        line,
      )
      ages = parts.map(Number)
    }
    return { key, values, ages }
  })
  return { history: provided ? 'provided' : 'platform', members }
}

// Each adapter resolves one ordered, immutable input for every scenario in a comparison.
export const populationAdapters: AdapterRegistry = {
  sample: ({ size }) => samples(size),
  csv: ({ text }) => upload(text),
}
export function resolvePopulation(source: Source): Population {
  switch (source.kind) {
    case 'sample':
      return populationAdapters.sample(source)
    case 'csv':
      return populationAdapters.csv(source)
  }
}
