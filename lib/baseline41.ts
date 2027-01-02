import { z } from 'zod'
import { check, player, key, type Binding } from './domain'
import { digest, type Store } from './store'

// Baselines are accepted only before assignment. Keep the original export
// outside the policy object, which is returned to browsers and copied to new runs.
const localHour = z.number().int().min(0).max(23)
const schedule = z.strictObject({
  send_hour: localHour,
  followups: z
    .array(z.strictObject({ action_id: key, send_hour: localHour }))
    .max(2)
    .optional(),
  active_hour: localHour.optional(),
  utc_offset: z.number().int().min(-12).max(14).optional(),
  gap_hours: z.number().int().min(1).max(168).optional(),
  weekly_max: z.number().int().min(1).max(14).optional(),
})
export type Schedule43 = z.infer<typeof schedule>
const snapshot = z.strictObject({
  run_id: key,
  source_id: key,
  origin: z.enum(['hermes', 'ta', 'csv', 'simulation']),
  reference: player,
  total: z.number().int().min(1).max(10000000),
  part: z.number().int().min(1).max(100000),
  final: z.boolean(),
  rows: z
    .array(z.strictObject({ player_key: player, action_id: key, schedule: schedule.optional() }))
    .min(1)
    .max(10000),
})
export type ManualLock = {
  origin: z.infer<typeof snapshot>['origin']
  reference: string
  total: number
  count: number
  version: string
  locked: boolean
  parts: number
  at: number
  mix: Record<string, number>
}
const scope = (b: Binding) => 'manual41:' + b.id
export function manualLock(s: Store, b: Binding): ManualLock | undefined {
  const value = s.get('meta', 'lock', scope(b))
  return value ? JSON.parse(value) : undefined
}
export function importManual(s: Store, b: Binding, input: unknown) {
  const v = snapshot.parse(input),
    p = b.config
  check(
    p.experiment?.optimization?.intelligence?.program?.adaptive &&
      v.run_id === p.run &&
      v.source_id === p.source,
    'MANUAL_SCOPE',
  )
  check(s.env !== 'test' || v.origin !== 'simulation', 'MANUAL_SIMULATION')
  const ns = scope(b),
    part = 'part:' + v.part,
    hash = digest(v)
  const prev = manualLock(s, b),
    prior = s.get('meta', part, ns)
  if (prior) {
    check(prior === hash && prev, 'MANUAL_CONFLICT')
    return prev
  }
  check(!prev?.locked && b.end > s.now() && !s.all('decision', b.id).length, 'MANUAL_FROZEN')
  check(
    v.part === (prev?.parts ?? 0) + 1 &&
      (!prev || (v.reference === prev.reference && v.total === prev.total && v.origin === prev.origin)),
    'MANUAL_SEQUENCE',
  )
  const count = (prev?.count ?? 0) + v.rows.length
  check(v.final ? count === v.total : count < v.total, 'MANUAL_TOTAL')
  const mix = prev?.mix ?? {}
  const unique = new Set<string>()
  for (const row of v.rows) {
    check(
      p.actions.some((a) => a.id === row.action_id),
      'MANUAL_ACTION',
    )
    const cfg = p.experiment.optimization!.intelligence!.program!.autopilot
    if (row.schedule?.followups?.length) {
      const seq = cfg?.journey?.sequence
      check(
        seq &&
          row.action_id !== 'no_action' &&
          row.schedule.followups.length < seq.maxSteps &&
          row.schedule.followups.every(
            (x) =>
              cfg!.hours.includes(x.send_hour) &&
              x.action_id !== 'no_action' &&
              p.actions.some((a) => a.id === x.action_id),
          ),
        'V440_MANUAL_SEQUENCE',
      )
    }
    if (cfg?.journey) {
      check(row.action_id === 'no_action' || row.schedule, 'V430_MANUAL_TIME')
      if (row.schedule) check(cfg.hours.includes(row.schedule.send_hour), 'V430_MANUAL_SLOT')
    } else check(!row.schedule, 'V430_ONLY')
    const id = digest([b.id, row.player_key])
    check(!unique.has(id) && !s.get('meta', id, ns), 'MANUAL_DUPLICATE')
    unique.add(id)
    mix[row.action_id] = (Object.hasOwn(mix, row.action_id) ? mix[row.action_id] : 0) + 1
  }
  for (const row of v.rows) {
    const key = digest([b.id, row.player_key])
    s.put('meta', key, row.action_id, ns)
    if (row.schedule) s.put('meta', key, JSON.stringify(row.schedule), ns + ':schedule')
  }
  const lock: ManualLock = {
    origin: v.origin,
    reference: v.reference,
    total: v.total,
    count,
    version: digest([prev?.version ?? b.confirmationPlan!.version, hash]),
    locked: v.final,
    parts: v.part,
    at: s.now(),
    mix,
  }
  s.put('meta', part, hash, ns)
  s.put('meta', 'lock', JSON.stringify(lock), ns)
  s.put('clock', b.id, 1, 'wake41')
  if (lock.locked)
    s.log('V4.1 · 冻结逐人策略 ' + lock.version.slice(0, 12) + ' · ' + count + ' 人', b.id)
  return lock
}
export function manualAction(s: Store, b: Binding, user: string, lock = manualLock(s, b)) {
  if (!lock?.locked) return
  const action = s.get('meta', digest([b.id, user]), scope(b))
  const value = b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
    ? s.get('meta', digest([b.id, user]), scope(b) + ':schedule')
    : undefined
  if (action)
    return {
      action,
      version: lock.version,
      ...(value && { schedule: schedule.parse(JSON.parse(value)) }),
    }
}
export function fixtureManual(s: Store, b: Binding, rows: { player_key: string; action_id: string }[]) {
  check(s.env === 'simulation', 'MANUAL_SIMULATION')
  return importManual(s, b, {
    source_id: b.config.source,
    run_id: b.config.run,
    origin: 'simulation',
    reference: 'fixture',
    total: rows.length,
    part: 1,
    final: true,
    rows: b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
      ? rows.map((r) => ({
          ...r,
          schedule: {
            send_hour: b.config.experiment!.optimization!.intelligence!.program!.autopilot!.hours[0],
          },
        }))
      : rows,
  })
}
