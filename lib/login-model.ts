import { rulesActive } from './constraints'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { Binding, Model, Policy } from './domain'
import { effectiveActions, schema } from './domain'
import { isCoffeebarExperiment } from './coffeebar-v310'
import type { Store } from './store'
import example from '../examples/coffeebar-0682.json'

const task = schema.parse(example)
export const pool = 'coffeebar_1772_login_72h'
// Experiment bindings have their own model and per-assignment TA receipts.
export const isLoginExperiment = isCoffeebarExperiment
export function isLoginPolicy(p: Policy) {
  return (
    !p.experiment &&
    p.id === task.id &&
    p.property === task.property &&
    p.source === task.source &&
    p.identityType === task.identityType &&
    p.identity === task.identity &&
    p.point === task.point &&
    p.mode === 'realtime' &&
    p.algorithm === 'contextual' &&
    p.event === 'login' &&
    p.hours === 72 &&
    !p.revenue &&
    !p.audienceSync &&
    !rulesActive(p.rules) &&
    isDeepStrictEqual(p.features, task.features) &&
    isDeepStrictEqual(effectiveActions(p), effectiveActions(task))
  )
}

// The one-account webhook has a private store. Read the current pooled parameters
// on each new decision without copying accounts or opening the shared store for writes.
export function decisionModel(s: Store, b: Binding): Model {
  if (s.env !== 'test' || !isLoginPolicy(b.config)) return s.model(b.id)
  const path = process.env.TA_1772_MODEL_DATABASE
  if (!path) return s.model(pool)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const item = db.prepare('SELECT data FROM model WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(pool)
    return item
      ? JSON.parse(String(item.data))
      : { id: 'M000', params: {}, at: s.now(), n: 0, manifest: [] }
  } finally {
    db.close()
  }
}
