import { check, day, hour, type Binding, type Decision, type Policy } from './domain'
import { digest, type Store } from './store'
import { chooseWindow42, bucket, history42, localHour42 } from './timing42'

export const config43 = (p: Policy) =>
  p.experiment?.optimization?.intelligence?.program?.autopilot?.journey
export type Dispatch43 = {
  policy: 'manual' | 'adaptive' | 'silent' | 'protected'
  study?: 'original' | 'adaptive'
  planned: number
  expires: number
  original?: number
  hour: number
  gap: number
  cap: number
  weight: number
  learned: boolean
  recent: number
  at?: number
  exit?: 'frequency' | 'converted' | 'missed'
}
function usage(s: Store, b: Binding, d: Decision, now: number) {
  return s.db
    .prepare('SELECT at FROM contact_usage WHERE kind=? AND player=? AND binding!=? AND at>? AND at<=?')
    .all(b.config.identityType, d.player, b.id, now - 7 * day, now)
    .map((x) => Number(x.at))
}
export function converted(s: Store, b: Binding, d: Decision, now: number) {
  const p = b.config
  return !!s.db
    .prepare(
      `SELECT 1 FROM event WHERE scope=? AND json_extract(data,'$.player_key')=? AND json_extract(data,'$.population')=? AND json_extract(data,'$.event_name')=? AND json_extract(data,'$.received')<=? AND json_extract(data,'$.occurred_at') BETWEEN ? AND ? LIMIT 1`,
    )
    .get(p.source, d.player, p.population, p.event, now, d.at, now)
}
export function study43(b: Binding, d: Decision) {
  return d.eval.arm === 'ai' && config43(b.config)?.schedule === 'split'
    ? parseInt(digest(['time43', b.id, d.player]).slice(0, 8), 16) < 2 ** 31
      ? 'original'
      : 'adaptive'
    : undefined
}
// The experiment and the optional nested scheduling comparison are assigned
// once, before the first opportunity to send. Keep d.at unchanged on re-entry.
export function schedule43(s: Store, b: Binding, d: Decision) {
  const p = b.config,
    cfg = p.experiment!.optimization!.intelligence!.program!.autopilot!,
    mode = cfg.journey!.schedule
  const e = d.eval,
    plan = e.usage?.manual41?.schedule
  const isAI = e.arm === 'ai'
  const study = study43(b, d)
  const contact = e.action !== 'no_action'
  const protect = e.adaptiveLearning?.stage === 'protected'
  const optimize = contact && isAI && !protect && mode !== 'fixed' && study !== 'original'
  const records = usage(s, b, d, d.at)
  const zone = plan?.utc_offset ?? 8
  const preferred = plan?.active_hour == null ? undefined : (plan.active_hour - zone + 8 + 24) % 24
  const nearest =
    preferred == null
      ? undefined
      : cfg.hours.slice().sort((a, b) => distance(a, preferred) - distance(b, preferred))[0]
  const manual = plan?.send_hour ?? cfg.hours[0]
  const cap = optimize ? cfg.weeklyMax : Math.min(cfg.weeklyMax, plan?.weekly_max ?? cfg.weeklyMax)
  const gap = optimize ? cfg.gapHours : Math.max(cfg.gapHours, plan?.gap_hours ?? 0)
  const window = chooseWindow42({
    cfg: { ...cfg, hours: optimize ? cfg.hours : [manual], weeklyMax: cap, gapHours: gap },
    now: d.at,
    group: bucket(p, e.features),
    records,
    seed: b.id + '|' + d.player,
    exactGap: !optimize,
    table: optimize ? s.model(b.id).valueModel?.timing42 : undefined,
    prior: optimize ? history42(s, b) : undefined,
    preferred: optimize ? nearest : undefined,
  })
  const at = contact ? window.due : d.at
  const end = Math.min(b.end, d.at + p.hours * hour, d.end)
  d.dispatch43 = {
    policy: !contact ? 'silent' : optimize ? 'adaptive' : isAI && protect ? 'protected' : 'manual',
    study,
    planned: at,
    expires: Math.min(end, Math.floor(at / hour) * hour + hour),
    original: plan?.send_hour,
    hour: contact ? window.hour : localHour42(d.at),
    gap: window.gap,
    cap,
    weight: window.weight,
    learned: window.learned,
    recent: window.recent,
  }
  if (contact && e.usage) e.usage.window42 = window
  if (contact && at >= end) withhold(d, 'frequency')
}
function distance(a: number, b: number) {
  return Math.min(Math.abs(a - b), 24 - Math.abs(a - b))
}
function withhold(d: Decision, reason: NonNullable<Dispatch43['exit']>) {
  d.dispatch43!.exit = reason
  d.write = 'withheld'
  d.eval.blocked = true
  d.requiresExecution = false
  d.awaitingSilenceCheck = true
}
export function due43(s: Store, b: Binding, d: Decision, now: number) {
  const q = d.dispatch43!
  if (q.exit) return false
  if (d.attempts > 0) {
    check(d.write !== 'accepted', 'V430_ALREADY_ROUTED')
    check(now >= q.planned && now < q.expires, 'V430_SLOT_CLOSED')
    return true
  }
  if (d.eval.action === 'no_action') return true
  if (now < q.planned) return false
  if (now >= q.expires) withhold(d, 'missed')
  else if (converted(s, b, d, now)) withhold(d, 'converted')
  else {
    const recent = usage(s, d.parent44 ? { ...b, id: d.id } : b, d, now)
    if (recent.length >= q.cap || recent.some((t) => t + q.gap * hour > now)) withhold(d, 'frequency')
  }
  return !q.exit
}
export function closeQueue43(s: Store, b: Binding, rows: Decision[]) {
  if (!config43(b.config)) return
  for (const d of rows) {
    const q = d.dispatch43
    const next = d.steps44?.at(-1)
    if (next && next.write === 'pending' && !next.attempts && next.dispatch43) {
      if (converted(s, b, d, s.now())) withhold(next, 'converted')
      else if (s.now() >= next.dispatch43.expires) withhold(next, 'missed')
      if (next.dispatch43.exit) s.put('decision', d.player, d, b.id)
    }
    if (!q || q.exit || d.attempts || d.write !== 'pending') continue
    if (s.now() >= q.expires) withhold(d, 'missed')
    else if (converted(s, b, d, s.now())) withhold(d, 'converted')
    else continue
    s.put('decision', d.player, d, b.id)
  }
}
