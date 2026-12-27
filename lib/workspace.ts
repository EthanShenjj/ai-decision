import {
  attributionEnd,
  check,
  day,
  example,
  hour,
  template,
  type Decision,
  type Item,
  type State,
} from './domain'
import { Store } from './store'
import { choose, random } from './engine'
import { coverage, ingest, settle } from './feedback'
import { rebuildModels } from './learning'
import { adaptation, monitorUsage, report } from './monitoring'
import { monitor } from './login-feedback'
import { isLoginPolicy, pool } from './login-model'
import { save, publish, prepare, finish } from './service'
import { taTarget } from './ta'
import { audiencePolicy, journeyPolicy, learningModes } from './paths'
import { journeyScenario } from './simulator'

export function initialize(s: Store) {
  const initialized = () =>
    s.get('meta', 'init') && (s.env !== 'simulation' || s.get('meta', 'audienceExamples'))
  const ready = () => initialized() && s.get('meta', 'learning-v1.1')
  if (ready()) return
  s.tx(() => {
    if (ready()) return
    if (s.get('meta', 'init') && !s.get('meta', 'learning-v1.1')) {
      // Upgrade from raw historical observations without advancing a window or
      // changing an already assigned path. The TA-only pool refreshes on sync.
      rebuildModels(
        s,
        s.all('binding').map((b) => ({ b, rows: s.all('decision', b.id) })),
      )
    }
    s.put('meta', 'learning-v1.1', '1')
    if (initialized()) return
    if (s.env === 'simulation') {
      if (!s.get('meta', 'init')) seed(s)
      if (!s.get('meta', 'journeyExamples')) addJourneyExamples(s)
      for (const algorithm of learningModes) {
        const p = audiencePolicy(algorithm)
        if (
          s.get('draft', p.id) ||
          s.all('binding').some((v) => v.config.property === p.property || v.config.id === p.id)
        )
          continue
        save(s, p, 0)
        publish(s, p.id, 1, example(p))
      }
      s.indexHistoricalContacts()
      s.put('meta', 'audienceExamples', '1')
      s.put('meta', 'journeyExamples', '1')
    }
    s.put('meta', 'init', '1')
  })
}

// Use a separate clock so adding examples to an existing demo never settles the user's windows.
function addJourneyExamples(s: Store) {
  const rounds = 12
  for (const algorithm of learningModes) {
    const p = journeyPolicy(algorithm)
    if (
      s.get('draft', p.id) ||
      s.all('binding').some((b) => b.config.property === p.property || b.config.source === p.source) ||
      s.all('receipt', p.source).length ||
      s.all('event', p.source).length
    )
      continue
    const demo = new Store('simulation', ':memory:')
    try {
      const start = s.now() - rounds * day
      demo.put('clock', 'time', start)
      const draft = save(demo, p, 0)
      const b = publish(demo, p.id, draft.revision, example(p))
      const r = random(274)
      for (let i = 0; i < rounds; i++) {
        const at = demo.now(),
          events = []
        for (let j = 0; j < 80; j++) {
          const group = j % 2 ? 'B' : 'A',
            player = 'J' + (10000 + i * 80 + j)
          const input = {
            params: { run_id: p.run },
            custom_params: { ...example(p), player_key: player, segment: group },
          }
          const job = prepare(demo, b.id, input, j + 1, 'sample_' + i, false, {
            simulationSeed: Math.floor(r() * 2 ** 32),
          })
          finish(demo, job, 'accepted')
          const action = job.d!.eval.action
          const rates = journeyScenario.rates[group === 'A' ? 0 : 1]
          if (r() * 100 < rates[p.actions.findIndex((a) => a.id === action)])
            events.push({
              event_id: 'login_' + player,
              player_key: player,
              event_name: p.event,
              occurred_at: new Date(at + hour).toISOString(),
            })
        }
        demo.put('clock', 'time', at + day)
        ingest(demo, {
          source_id: p.source,
          population_id: p.population,
          event_name: p.event,
          batch_id: 'day_' + i,
          coverage_start: new Date(at).toISOString(),
          coverage_end: new Date(at + day).toISOString(),
          is_complete: true,
          events,
        })
        settle(demo)
      }
      s.put('draft', p.id, draft)
      s.put('binding', b.id, b)
      for (const d of demo.all('decision', b.id)) s.put('decision', d.player, d, b.id)
      for (const item of demo.all('request_item', b.id)) s.put('request_item', item.id, item, b.id)
      for (const m of demo.all('model', b.id)) s.put('model', m.id, m, b.id)
      for (const e of demo.all('event', p.source)) s.put('event', e.event_id, e, p.source)
      for (const rec of demo.all('receipt', p.source)) s.put('receipt', rec.batch_id, rec, p.source)
      s.log('初始化多渠道模拟样本 · 12 批', b.id)
    } finally {
      demo.db.close()
    }
  }
}
// Reproducible historical fixture. Live demo requests always use the Webhook service.
function seed(s: Store) {
  const start = Date.parse('2026-12-08T10:00:00+08:00'),
    rng = random(197)
  s.put('clock', 'time', start)
  const p = template
  save(s, p, 0)
  const b = publish(s, p.id, 1, example(p))
  const events: { event_id: string; player_key: string; event_name: string; occurred_at: string }[][] =
    []
  const volume = [72, 88, 83, 119, 98, 132, 159, 127, 143, 154, 138, 165, 181, 174, 201, 165, 173]
  const rate = [
    0.12, 0.16, 0.14, 0.18, 0.16, 0.19, 0.23, 0.21, 0.24, 0.22, 0.27, 0.25, 0.29, 0.32, 0.26, 0.27, 0.32,
  ]
  for (let i = 0; i < volume.length; i++) {
    const at = start + i * day
    s.put('clock', 'time', at)
    if (i >= 3) {
      const from = at - 3 * day
      ingest(s, {
        batch_id: 'sample_' + i,
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        is_complete: true,
        coverage_start: new Date(from).toISOString(),
        coverage_end: new Date(from + day).toISOString(),
        events: events[i - 3],
      })
      settle(s)
    }
    const model = s.model(b.id)
    events[i] = []
    for (let j = 0; j < volume[i]; j++) {
      const player = 'U' + (10000 + i * 1000 + j)
      const row = {
        inactive_days: Math.floor(rng() * 70),
        total_pay: Math.floor(rng() * 5000),
        push_allowed: rng() < 0.81,
        sms_allowed: rng() < 0.42,
      }
      const ev = choose(p, row, model, Math.floor(rng() * 2 ** 32))
      const end = attributionEnd(p, ev.action, at)
      const d: Decision = {
        id: 'D' + player.slice(1),
        binding: b.id,
        player,
        at,
        end,
        eval: ev,
        route: p.run + '|' + ev.action,
        write: 'accepted',
        attempts: 1,
        accepted: at + 24,
        visible: at + 3100,
        gaps: [[at, end]],
        rewards: [],
      }
      s.put('decision', player, d, b.id)
      const item: Item = {
        id: 'I' + player,
        index: j + 1,
        player,
        run: p.run,
        request: 'Q' + i,
        at,
        decision: d.id,
        write: 'accepted',
        signals: row,
      }
      s.put('request_item', item.id, item, b.id)
      const factor = { push: 1, push_reward: 1.15, sms: 0.88, no_action: 0.58 }[ev.action] ?? 1
      if (rng() < rate[i] * factor)
        events[i].push({
          event_id: 'E' + player,
          player_key: player,
          event_name: p.event,
          occurred_at: new Date(at + hour).toISOString(),
        })
    }
  }
  s.put('clock', 'time', start + 17 * day)
  // Close coverage up to the final day, leaving a gap for the feedback demo.
  for (const i of [14, 15]) {
    ingest(s, {
      batch_id: 'sample_final_' + i,
      source_id: p.source,
      population_id: p.population,
      event_name: p.event,
      is_complete: true,
      coverage_start: new Date(start + i * day).toISOString(),
      coverage_end: new Date(start + (i + 1) * day).toISOString(),
      events: events[i],
    })
  }
  settle(s)
  const batch = {
    ...p,
    id: 'recall_batch',
    name: '沉默玩家召回 · 批量',
    property: 'ai_batch_route',
    population: 'batch_R01',
    mode: 'batch' as const,
    algorithm: 'thompson' as const,
  }
  save(s, batch, 0)
  publish(s, batch.id, 1, example(batch))
}
export function state(s: Store, id?: string): State {
  const bindings = s.all('binding'),
    b = id
      ? bindings.find((r) => r.id === id)
      : ((s.env === 'simulation'
          ? bindings.findLast((r) => r.config.id === 'journey_personal')
          : undefined) ?? bindings[0])
  check(!id || b, 'BINDING_NOT_FOUND')
  const scope = b?.id ?? ''
  const login1772 = s.env === 'test' && b && isLoginPolicy(b.config) ? monitor(s) : undefined
  const monitorStatus: State['monitorStatus'] = {}
  const monitoring = b?.config.monitor ? report(s, b.id) : undefined
  for (const binding of bindings) {
    if (!binding.config.monitor || binding.end <= s.now()) continue
    const last = (binding.id === scope ? monitoring : report(s, binding.id))?.checks.at(-1)
    if (last) monitorStatus[binding.id] = last.status
  }
  const lastCalls = Object.fromEntries(
    s.db
      .prepare("SELECT scope,MAX(json_extract(data,'$.at')) AS time FROM request_item GROUP BY scope")
      .all()
      .map((r) => [String(r.scope), Number(r.time)]),
  )
  return {
    env: s.env,
    login1772,
    monitoring,
    adaptation: b?.config.monitor?.autoAdapt ? adaptation(s, b.id) : undefined,
    monitorStatus,
    probeUsage: b?.config.monitor ? monitorUsage(s, b.config, s.now()) : undefined,
    taProject: s.env === 'test' ? taTarget()?.project : undefined,
    lastCalls,
    connections: s.all('connection').map(({ secret, ...publicConfig }) => publicConfig),
    now: s.now(),
    drafts: s.all('draft'),
    bindings,
    id: scope,
    decisions: s.all('decision', scope),
    requests: s.all('request_item', scope),
    batches: s.all('batch', scope),
    receipts: b
      ? s
          .all('receipt', b.config.source)
          .filter((r) => r.population_id === b.config.population && r.event_name === b.config.event)
      : [],
    models: s.all('model', login1772 ? pool : scope).map(({ manifest, ...model }) => model),
    audit: s.all('audit', scope),
    coverage: b ? coverage(s, b) : [],
  }
}
