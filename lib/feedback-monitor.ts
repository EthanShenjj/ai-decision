import { setTimeout as wait } from 'node:timers/promises'
import { DomainError, hour, type Binding } from './domain'
import type { Store } from './store'

type Beat = {
  started: number
  checked?: number
  lastSuccess?: number
  attempts: number
  error?: string
}
const scope = 'feedback-tasks:1772'
type Status = 'waiting' | 'running' | 'ok' | 'failed' | 'stale'
export function feedbackHealth<T extends string>(s: Store, task: T, since?: number, key: string = task) {
  const raw = s.get('meta', key, scope)
  const beat: Beat | undefined = raw && JSON.parse(raw)
  const stale = s.now() - (beat?.lastSuccess ?? since ?? beat?.started ?? s.now()) >= hour / 2
  const status: Status = beat?.error
    ? 'failed'
    : stale
      ? 'stale'
      : !beat
        ? 'waiting'
        : beat.checked == null
          ? 'running'
          : 'ok'
  return {
    task,
    ...beat,
    attempts: beat?.attempts ?? 0,
    status,
    alert: status === 'failed' || status === 'stale',
  }
}

export async function trackFeedback<T>(s: Store, key: string, fallback: string, job: () => Promise<T>) {
  const { lastSuccess, error: priorError } = feedbackHealth(s, key)
  const started = s.now()
  const persist = (beat: Beat) => s.put('meta', key, JSON.stringify(beat), scope)
  for (let attempts = 1; ; attempts++) {
    const beat: Beat = { started, attempts, lastSuccess }
    // A retry has not yet proved that the failing source recovered.
    persist({ ...beat, error: priorError })
    try {
      const result = await job()
      const checked = s.now()
      persist({ ...beat, checked, lastSuccess: checked })
      return result
    } catch (e) {
      const error = e instanceof DomainError ? e.code : fallback
      // Only retry transient reads. Invalid mappings, truncated results and
      // identity conflicts require review, never automatic approval.
      if (attempts < 3 && error === 'TA_CLI_FAILED') {
        await wait(250 * 2 ** (attempts - 1))
        continue
      }
      persist({ ...beat, checked: s.now(), error })
      s.log('1772 反馈任务异常 · ' + key + ' · ' + error, scope)
      throw new DomainError(error)
    }
  }
}

export function firstAssignment(s: Store, b: Binding) {
  return s.db
    .prepare(
      "SELECT json_extract(data, '$.at') AS at FROM decision WHERE scope=? AND json_extract(data,'$.eval.arm') IS NOT NULL ORDER BY rowid LIMIT 1",
    )
    .get(b.id)
}
export function feedbackTasks(s: Store, b: Binding) {
  const first = firstAssignment(s, b)
  const tasks = [
    feedbackHealth(s, 'logins', b.start),
    feedbackHealth(s, 'payments', b.start),
    feedbackHealth(s, 'hermes', first ? Number(first.at) : undefined, 'hermes:' + b.id),
  ]
  return b.end > s.now() && !b.paused ? [...tasks, feedbackHealth(s, 'profiles', b.start)] : tasks
}
