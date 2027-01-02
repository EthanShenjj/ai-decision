import { check, day, hour, type Binding, type Decision } from './domain'
import { digest, type Store } from './store'
import { config43, converted } from './journey43'
import { bucket, chooseWindow42 } from './timing42'
import { routeValue } from './paths'
import { coverageCheck } from './feedback'

export type Trace44 = {
  index: number
  mode: 'manual' | 'probe' | 'policy'
  probability: number
  selected: boolean
  score?: number
  group: string
  reason?: 'failed' | 'window' | 'stop' | 'conservative' | 'converted'
}
export const touches44 = (d: Decision) => [d, ...(d.steps44 ?? [])]
export const reservation44 = (b: Binding, d: Decision) => (d.parent44 ? b.id + '_' + d.id : b.id)

// One participant, one attribution window. Only a verified send creates a
// continuation opportunity. Freeze the random draw, version and slot once.
export function plan44(s: Store, b: Binding, root: Decision, last: Decision) {
  const p = b.config,
    cfg = p.experiment?.optimization?.intelligence?.program?.autopilot
  const seq = cfg?.journey?.sequence
  const list = touches44(root)
  if (
    !cfg ||
    !seq ||
    last.sequence44 ||
    last !== list.at(-1) ||
    list.length >= seq.maxSteps ||
    !last.hermes?.message ||
    !last.hermes.sent ||
    last.write !== 'accepted' ||
    root.eval.arm === 'holdout' ||
    last.eval.action === 'no_action'
  )
    return
  const sent = last.executions?.find((x) => x.delivery === 'sent')?.at
  if (!sent) return
  const end = Math.min(root.at + p.hours * hour, b.end)
  const idx = list.length + 1,
    audit = root.eval.adaptiveLearning,
    plan = root.eval.usage?.manual41?.schedule
  const manual =
    root.eval.arm === 'manual' ||
    root.dispatch43?.study === 'original' ||
    cfg.journey?.schedule === 'fixed' ||
    (!audit?.probe && audit?.stage !== 'confirmed')
  const original = plan?.followups?.[idx - 2]
  if (manual && !original) return
  const mode = manual
    ? 'manual'
    : audit?.probe && p.experiment!.confirmation?.mode === 'pilot'
      ? 'probe'
      : 'policy'
  const group = bucket(p, root.eval.features)
  const model = s.get('model', root.eval.model, b.id)?.valueModel
  const profile = model?.follow44?.[idx + '/' + group] ?? model?.follow44?.[idx + '/all']
  const score = profile?.lower
  const draw = parseInt(digest(['repeat44', b.id, root.player, idx]).slice(0, 12), 16) / 2 ** 48
  const selected =
    mode === 'manual' ||
    (mode === 'probe'
      ? draw < 0.5
      : score != null && score > cfg.minGainCents + cfg.fatigueCents * (idx - 1))
  const t: Trace44 = {
    index: idx,
    mode,
    group,
    selected,
    score,
    probability: mode === 'probe' ? 0.5 : 1,
  }
  last.sequence44 = t
  if (last.delivery === 'failed' || last.delivery === 'blocked') {
    t.reason = 'failed'
    return
  }
  if (converted(s, b, root, s.now())) {
    t.reason = 'converted'
    return
  }
  const cap = root.dispatch43!.cap,
    gap = Math.max(seq.gapHours, root.dispatch43!.gap, cfg.gapHours)
  const action = manual ? original!.action_id : root.eval.action
  const records = list.map(
    (d) => d.executions?.find((x) => x.delivery === 'sent')?.at ?? d.dispatch43!.at!,
  )
  const window = chooseWindow42({
    cfg: { ...cfg, hours: manual ? [original!.send_hour] : cfg.hours, gapHours: gap, weeklyMax: cap },
    now: sent,
    group,
    records,
    seed: b.id + '|' + root.player + '|' + idx,
    exactGap: manual,
    table: manual ? undefined : model?.timing42,
  })
  if (window.due >= end || window.due < sent + gap * hour) {
    t.reason = 'window'
    return
  }
  if (!selected) {
    t.reason = mode === 'probe' ? 'stop' : 'conservative'
    return
  }
  const step: Decision = {
    id: 'D' + digest([root.id, idx]).slice(0, 24),
    parent44: root.id,
    player: root.player,
    binding: b.id,
    at: root.at,
    end,
    write: 'pending',
    requiresExecution: true,
    attempts: 0,
    rewards: [],
    gaps: [],
    route: routeValue(p, action),
    eval: { ...root.eval, action },
    dispatch43: {
      policy: manual ? 'manual' : 'adaptive',
      planned: window.due,
      expires: Math.min(end, Math.floor(window.due / hour) * hour + hour),
      hour: window.hour,
      gap: window.gap,
      cap,
      weight: window.weight,
      learned: window.learned,
      recent: window.recent,
    },
  }
  ;(root.steps44 ??= []).push(step)
}

export function deferClick44(b: Binding, step: Decision, at: number) {
  const q = step.dispatch43!
  if (q.policy !== 'adaptive' || q.exit || step.attempts) return
  const until = at + config43(b.config)!.sequence!.clickWaitHours * hour
  while (q.planned < until) q.planned += day
  q.expires = Math.min(step.end, Math.floor(q.planned / hour) * hour + hour)
  if (q.planned >= step.end) suppress44(step)
}
function suppress44(step: Decision) {
  step.write = 'withheld'
  step.eval.blocked = true
  step.requiresExecution = false
  step.dispatch43!.exit = 'frequency'
}
export function cancelFailed44(root: Decision, last: Decision) {
  const i = touches44(root).indexOf(last)
  const child = root.steps44?.[i]
  if (
    child &&
    !child.attempts &&
    !child.dispatch43?.exit &&
    ['failed', 'blocked'].includes(last.delivery ?? '')
  )
    suppress44(child)
}
export function next44(s: Store, b: Binding, root: Decision, now: number) {
  const next = root.steps44?.at(-1)
  check(next && next.write === 'pending' && !next.attempts, 'V430_ALREADY_ROUTED')
  const prev = touches44(root).at(-2)!
  check(
    prev.hermes?.sent &&
      prev.write === 'accepted' &&
      !prev.executionInvalid &&
      !['failed', 'blocked'].includes(prev.delivery ?? ''),
    'V440_PREVIOUS',
  )
  const q = next.dispatch43!
  if (s.env === 'test' && now >= q.planned && now < q.expires) {
    const cutoff = now - 5 * 60000
    check(
      coverageCheck(s, b)(root, cutoff) &&
        (s.get('clock', 'through', 'exposure:' + b.id) ?? 0) >= cutoff &&
        (s.get('clock', 'coverage', 'hermes:' + b.id) ?? 0) >= cutoff,
      'V440_STALE',
    )
  }
  return next
}

// Reconstruct the treatment draw independently of message arrival order.
// A canceled step can never be treated as a new participant or as a control.
export function audit44(b: Binding, root: Decision) {
  const seq = config43(b.config)?.sequence
  if (!seq) return !root.steps44?.length
  const list = touches44(root)
  if (
    list.length > seq.maxSteps ||
    root.parent44 ||
    (list.length > 1 && (root.eval.arm === 'holdout' || root.eval.action === 'no_action'))
  )
    return false
  for (const [i, d] of list.entries()) {
    const t = d.sequence44,
      next = list[i + 1]
    if (!t) {
      if (next) return false
      continue
    }
    if (t.index !== i + 2 || !d.hermes?.sent || !d.hermes.message || d.write !== 'accepted') return false
    if (t.mode === 'probe') {
      const expected =
        parseInt(digest(['repeat44', b.id, root.player, t.index]).slice(0, 12), 16) / 2 ** 48 < 0.5
      if (
        t.probability !== 0.5 ||
        expected !== t.selected ||
        !root.eval.adaptiveLearning?.probe ||
        b.config.experiment?.confirmation?.mode !== 'pilot'
      )
        return false
    }
    if (!next) {
      if (!t.reason) return false
      continue
    }
    const q = next.dispatch43,
      sent = d.executions?.find((e) => e.delivery === 'sent')?.at
    const original = root.eval.usage?.manual41?.schedule?.followups?.[i]
    const action = t.mode === 'manual' ? original?.action_id : root.eval.action
    if (
      !sent ||
      !q ||
      !t.selected ||
      t.reason ||
      next.steps44 ||
      next.parent44 !== root.id ||
      next.id !== 'D' + digest([root.id, t.index]).slice(0, 24) ||
      next.eval.arm !== root.eval.arm ||
      next.player !== root.player ||
      next.at !== root.at ||
      next.binding !== b.id ||
      next.eval.action !== action ||
      next.route !== routeValue(b.config, action) ||
      q.planned < sent + seq.gapHours * hour ||
      q.expires > Math.min(root.at + b.config.hours * hour, b.end) ||
      q.exit === 'missed' ||
      (t.mode === 'manual' && q.hour !== original?.send_hour) ||
      (next.write === 'accepted' && (!q.at || q.at < q.planned || q.at >= q.expires || q.exit))
    )
      return false
  }
  return true
}
