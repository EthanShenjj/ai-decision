import { check, schema, template, type Policy, type Row } from './domain'
import { bindBatch, precompute, publish, save } from './service'
import { Store } from './store'

export const flowId = '0683_70806856'
export const routes = [
  { id: 'webhook', name: 'Webhook', condition: 'webhook_allowed' },
  { id: 'email', name: '普通 Email', condition: 'email_allowed' },
  { id: 'gift_email', name: '礼包 Email', condition: 'email_allowed' },
  { id: 'no_action', name: '不触发', condition: '' },
] as const

export function flowPolicy(run: string): Policy {
  return schema.parse({
    ...template,
    id: 'coffeebar_0683',
    name: '0683 · Webhook、普通邮件、礼包邮件与不触发',
    run,
    mode: 'batch',
    point: 'channel_choice',
    property: 'ai_cb0683_route',
    source: 'coffeebar_0683',
    population: 'coffeebar_0683_' + run,
    actions: routes,
    brief: {
      audience: '1772 项目 · 0683 画布的 10 个演示账号',
      constraints: '资格开关仅供演示分流，实际试发单独指定收件人。同步名单不会启动画布或登录归因。',
    },
    features: [
      ...Object.entries({
        order_count: 10000,
        member_progress: 100,
        total_paid_cents: 100000000,
        logins_30d: 100000,
      }).map(([name, max]) => ({
        name,
        max,
        type: 'number',
        values: [],
        required: name === 'logins_30d',
      })),
      ...['webhook_allowed', 'email_allowed'].map((name) => ({
        name,
        type: 'bool',
        max: 1,
        values: [],
        required: true,
        eligibilityOnly: true,
      })),
    ],
  })
}

// Only bind a complete batch. A retry of the same round must never redraw assignments.
export function decide0683(s: Store, run: string, rows: Row[], allowed: Set<string>) {
  const p = flowPolicy(run)
  check(
    s.env === 'test' &&
      allowed.size === 10 &&
      rows.length === 10 &&
      new Set(rows.map((r) => r.player_key)).size === 10 &&
      rows.every(
        (r) =>
          typeof r.player_key === 'string' &&
          r.player_key.startsWith('demo-') &&
          allowed.has(r.player_key),
      ),
    'DEMO_SCOPE_DENIED',
  )
  return s.tx(() => {
    const current = s.all('binding').findLast((b) => b.config.id === p.id)
    const draft = s.get('draft', p.id)
    check(!draft || current?.revision === draft.revision, 'REVISION_CONFLICT')
    let b = current
    if (!b || b.config.run !== run) {
      const next = save(s, p, draft?.revision ?? 0)
      b = publish(s, p.id, next.revision, rows[0])
    }
    check(!b.paused && b.end > s.now() && JSON.stringify(b.config) === JSON.stringify(p), 'RUN_MISMATCH')
    const batch = precompute(s, b, rows, run)
    check(
      batch.rows.every((r) => r.eval && !r.error && r.expires > s.now()),
      'BATCH_INVALID',
    )
    bindBatch(s, b, batch.id, b.version)
    const groups = routes.map(({ id, name }) => ({
      id,
      name,
      accounts: batch.rows.filter((r) => r.eval?.action === id).map((r) => r.player),
    }))
    check(groups.reduce((n, g) => n + g.accounts.length, 0) === allowed.size, 'INCOMPLETE_ROUTES')
    return {
      flow: flowId,
      run,
      binding: b.id,
      batch: batch.id,
      model: batch.rows[0].eval!.model,
      groups,
    }
  })
}
