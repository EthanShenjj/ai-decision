import { z } from 'zod'
import { check, player, key, type Binding } from './domain'
import { digest, type Store } from './store'

// Baselines are accepted only before assignment. Keep the original export
// outside the policy object, which is returned to browsers and copied to new runs.
const snapshot = z.strictObject({
  run_id: key,
  source_id: key,
  origin: z.enum(['hermes', 'ta', 'csv', 'simulation']),
  reference: player,
  total: z.number().int().min(1).max(10000000),
  part: z.number().int().min(1).max(100000),
  final: z.boolean(),
  rows: z
    .array(z.strictObject({ player_key: player, action_id: key }))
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
    const id = digest([b.id, row.player_key])
    check(!unique.has(id) && !s.get('meta', id, ns), 'MANUAL_DUPLICATE')
    unique.add(id)
    mix[row.action_id] = (Object.hasOwn(mix, row.action_id) ? mix[row.action_id] : 0) + 1
  }
  for (const row of v.rows) s.put('meta', digest([b.id, row.player_key]), row.action_id, ns)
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
  if (action) return { action, version: lock.version }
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
    rows,
  })
}
