import { z } from 'zod'
import {
  check,
  day,
  hour,
  key,
  player,
  timestamp,
  type Binding,
  type Policy,
  type Program,
} from './domain'
import { digest, type Store } from './store'
import type { ValueSample } from './value-model'

type Config = NonNullable<Program['autopilot']>
type Response = { n: number; hits: number }
export type TimingTable = Record<string, Response>
const slot = (at: number) => Math.floor((at + 8 * hour) / hour) % 24
export const bucket = (p: Policy, x: Record<string, unknown>) => {
  const name = p.experiment!.optimization!.intelligence!.program!.segment
  const feature = p.features.find((f) => f.name === name)
  return feature && name && typeof x[name] === 'number'
    ? x[name] >= feature.max / 2
      ? 'high'
      : 'low'
    : 'all'
}
export function trainTiming(p: Policy, rows: ValueSample[]) {
  const result: TimingTable = {}
  for (const r of rows) {
    if (r.slot42 == null || r.action === 'no_action') continue
    const group = bucket(p, r.features)
    for (const k of new Set(['all', group])) {
      const id = k + '/' + r.slot42
      const cell = (result[id] ??= { n: 0, hits: 0 })
      cell.n++
      if (r.converted) cell.hits++
    }
  }
  return result
}

const count = z.number().int().min(0).max(100000000)
const history = z.strictObject({
  source_id: key,
  run_id: key,
  reference: player,
  complete_through: timestamp,
  cells: z
    .array(
      z.strictObject({
        action_id: key,
        hour: z.number().int().min(0).max(23),
        sent: count,
        converted: count,
      }),
    )
    .min(1)
    .max(264),
})
// Historical response is observational and only affects the schedule and
// the exploratory draw. It never contributes to treatment/control outcomes.
export function importHistory42(s: Store, b: Binding, raw: unknown) {
  const v = history.parse(raw)
  const p = b.config,
    cfg = p.experiment?.optimization?.intelligence?.program?.autopilot
  check(
    cfg &&
      v.source_id === p.source &&
      v.run_id === p.run &&
      v.complete_through <= b.start &&
      v.complete_through >= b.start - 180 * day,
    'HISTORY_SCOPE',
  )
  const old = s.get('meta', b.id, 'history-prior42')
  const version = digest(v)
  if (old) {
    check(JSON.parse(old).version === version, 'HISTORY_CONFLICT')
    return version
  }
  check(
    b.end > s.now() &&
      !s.all('decision', b.id).length &&
      !s.get('meta', b.id, 'permit42') &&
      !s.get('meta', b.id, 'schedule-start42'),
    'HISTORY_FROZEN',
  )
  const hours: TimingTable = {},
    actions: TimingTable = {},
    seen = new Set<string>()
  for (const c of v.cells) {
    const k = c.action_id + '/' + c.hour
    check(
      !seen.has(k) &&
        cfg.hours.includes(c.hour) &&
        c.sent >= c.converted &&
        c.sent > 0 &&
        c.action_id !== 'no_action' &&
        p.actions.some((a) => a.id === c.action_id),
      'HISTORY_CELL',
    )
    seen.add(k)
    for (const [m, id] of [
      [actions, c.action_id],
      [hours, 'all/' + c.hour],
    ] as const) {
      const g = (m[id] ??= { n: 0, hits: 0 })
      g.n += c.sent
      g.hits += c.converted
    }
  }
  const decay = 2 ** (-(b.start - v.complete_through) / (60 * day))
  s.put('meta', b.id, JSON.stringify({ version, hours, actions, decay }), 'history-prior42')
  s.put('clock', b.id, 1, 'wake41')
  return version
}
export function history42(s: Store, b: Binding) {
  const raw = s.get('meta', b.id, 'history-prior42')
  return raw
    ? (JSON.parse(raw) as { version: string; hours: TimingTable; actions: TimingTable; decay: number })
    : undefined
}
export function responsePrior42(ids: string[], prior: TimingTable, decay: number) {
  const contacts = ids.filter((x) => x !== 'no_action')
  if (!contacts.length || !contacts.every((id) => prior[id]?.n >= 5)) return
  const rates = contacts.map((id) => (prior[id].hits + 1) / (prior[id].n + 2))
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length
  return Object.fromEntries([
    ...contacts.map((id, i) => [id, mean + (rates[i] - mean) * decay]),
    ['no_action', mean],
  ])
}
type PlanInput = {
  cfg: Config
  now: number
  group: string
  records: number[]
  seed: string
  table?: TimingTable
  preferred?: number
  exactGap?: boolean
  prior?: ReturnType<typeof history42>
}
export function chooseWindow42({
  cfg,
  now,
  group,
  records,
  seed,
  table = {},
  prior,
  preferred,
  exactGap,
}: PlanInput) {
  const recent = records.filter((t) => t <= now && t > now - 7 * day).sort((a, b) => b - a)
  // Sparse and unobserved hours retain support. Pool each small segment
  // toward the per-hour mean and cap the historical pseudo-count at eight.
  const scores = cfg.hours.map((h) => {
    const pop = table['all/' + h],
      own = group === 'all' ? undefined : table[group + '/' + h]
    const parent = prior?.hours['all/' + h]
    const pseudo = parent ? Math.min(8, parent.n) * prior!.decay : 0
    const base =
      (1 + (pop?.hits ?? 0) + pseudo * (parent ? parent.hits / parent.n : 0)) /
      (2 + (pop?.n ?? 0) + pseudo)
    return { hour: h, score: (12 * base + (own?.hits ?? 0)) / (12 + (own?.n ?? 0)), seen: pop?.n ?? 0 }
  })
  const supported =
    scores.every((v) => v.seen >= 5) || cfg.hours.every((h) => (prior?.hours['all/' + h]?.n ?? 0) >= 5)
  const mass = scores.reduce((n, x) => n + x.score, 0)
  const draw = parseInt(digest(['slot42', seed]).slice(0, 12), 16) / 2 ** 48
  let cumulative = 0
  const weights = scores.map(
    (x) =>
      (supported ? 0.4 / scores.length + (0.6 * x.score) / mass : 1 / scores.length) *
        (preferred == null ? 1 : 0.8) +
      (x.hour === preferred ? 0.2 : 0),
  )
  const index = weights.findIndex((w) => (cumulative += w) > draw)
  const i = index < 0 ? scores.length - 1 : index
  const chosen = scores[i]
  // A low-response slot, or repeated recent contacts, extends cooldown.
  const gap = exactGap
    ? cfg.gapHours
    : Math.min(
        168,
        Math.ceil(
          cfg.gapHours *
            (1 +
              0.25 * Math.max(0, recent.length - 1) +
              (supported && chosen.score < mass / scores.length ? 0.5 : 0)),
        ),
      )
  const after = Math.max(
    now,
    recent.length ? recent[0] + gap * hour : now,
    recent.length >= cfg.weeklyMax ? recent[cfg.weeklyMax - 1] + 7 * day : now,
  )
  const begin = Math.floor((after + 8 * hour) / day) * day - 8 * hour + chosen.hour * hour
  // A future cooldown can end between two hourly triggers. Move to the
  // next actual slot instead of expecting Hermes to fire mid-hour.
  const due =
    cfg.journey && after > now && after > begin
      ? begin + day
      : after < begin + hour
        ? Math.max(begin, after)
        : begin + day
  return {
    hour: chosen.hour,
    due,
    gap,
    recent: recent.length,
    weight: weights[i],
    group,
    learned: supported,
    source: supported ? 'response' : 'balanced',
  }
}
export type Window42 = ReturnType<typeof chooseWindow42>
export function timing42(
  s: Store,
  b: Binding,
  user: string,
  signals: Record<string, unknown>,
  now = s.now(),
  preview = false,
) {
  const p = b.config,
    cfg = p.experiment!.optimization!.intelligence!.program!.autopilot!
  const records = s.db
    .prepare('SELECT at FROM contact_usage WHERE kind=? AND player=? AND at>? AND at<=? AND binding!=?')
    .all(p.identityType, user, now - 7 * day, now, b.id)
    .map((r) => Number(r.at))
  const prior = history42(s, b)
  const scope = 'schedule42:' + b.id,
    id = digest([b.id, user])
  const old = s.get('meta', id, scope)
  const previous = old ? (JSON.parse(old) as Window42) : undefined
  const result = previous
    ? { ...previous, ...recheckWindow42(previous, records, cfg, now) }
    : chooseWindow42({
        cfg,
        now,
        group: bucket(p, signals),
        seed: b.id + '|' + user,
        records,
        table: s.model(b.id).valueModel?.timing42,
        prior,
      })
  // Freeze the chosen hour across retries but recheck cross-campaign use.
  if (!preview) {
    s.put('meta', b.id, '1', 'schedule-start42')
    s.put('meta', id, JSON.stringify(result), scope)
  }
  return { window: result, prior }
}
function recheckWindow42(previous: Window42, records: number[], cfg: Config, now: number) {
  const strict = chooseWindow42({
    cfg: { ...cfg, hours: [previous.hour], gapHours: cfg.gapHours },
    now,
    group: previous.group,
    records,
    seed: '',
  })
  const gap = Math.max(previous.gap, strict.gap)
  const after = Math.max(
    previous.due,
    strict.due,
    records.length ? Math.max(...records) + gap * hour : now,
  )
  const start = Math.floor((after + 8 * hour) / day) * day - 8 * hour + previous.hour * hour
  return {
    gap,
    due: after >= start + hour ? start + day : Math.max(start, after),
    recent: strict.recent,
  }
}
export const localHour42 = slot
