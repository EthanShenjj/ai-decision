import type { Binding, Decision } from './domain'
import type { Store } from './store'
import type { ExperimentReport } from './experiment-report'
import { config43 } from './journey43'
import { history42 } from './timing42'
import { shadowState, type Drift } from './parallel-learning'

export function center43(
  s: Store,
  b: Binding,
  r: ExperimentReport,
  rows: Decision[],
  facts: { net: number | null }[],
  ready: boolean,
) {
  const cfg = config43(b.config)!
  const q = r.confirmation!
  const valid = !!(
    r.final &&
    r.reconciliation?.passed &&
    !b.contest &&
    !r.allocationWarning &&
    q.status !== 'blocked' &&
    !r.autonomy?.risk.stop &&
    !b.paused &&
    r.ready === r.assigned
  )
  const arms = r.arms.map((x) => {
    const subset = rows.filter((d) => d.eval.arm === x.arm)
    const bill = q.arms.find((a) => a.arm === x.arm)
    return {
      arm: x.arm,
      n: subset.length,
      scheduled: subset.filter((d) => d.dispatch43 && d.eval.action !== 'no_action').length,
      waiting: subset.filter(
        (d) => d.dispatch43 && !d.attempts && !d.dispatch43.exit && d.write === 'pending',
      ).length,
      skipped: subset.filter((d) => d.dispatch43?.exit).length,
      sent: subset.filter((d) => d.hermes?.sent || d.delivery === 'sent' || d.delivery === 'delivered')
        .length,
      converted: valid && subset.length ? x.converted : null,
      rate: valid && subset.length ? x.converted / subset.length : null,
      net: ready && subset.length ? (bill?.netCents ?? null) : null,
    }
  })
  const compare = (name: 'adaptive' | 'original') => {
    const xs = rows.flatMap((d, i) =>
      d.eval.arm === 'ai' && d.dispatch43?.study === name ? [facts[i].net] : [],
    )
    const n = xs.length
    if (!ready || n < 30 || xs.some((x) => x == null)) return { n, mean: null, se: null }
    const mean = xs.reduce<number>((a, x) => a + x!, 0) / n
    return {
      n,
      mean,
      se: Math.sqrt(xs.reduce<number>((a, x) => a + (x! - mean) ** 2, 0) / (n * (n - 1))),
    }
  }
  const a = compare('adaptive'),
    o = compare('original')
  const diff = a.mean == null || o.mean == null ? null : a.mean - o.mean
  const width = diff == null ? null : 1.96 * Math.hypot(a.se!, o.se!)
  const model = s.model(b.id)
  const effects = Object.values(model.valueModel?.strata ?? {}).flatMap((l) =>
    Object.entries(l.effects43 ?? {}).flatMap(([group, set]) =>
      Object.entries(set).map(([action, v]) => ({ group, action, ...v })),
    ),
  )
  const history = history42(s, b)
  const training = JSON.parse(s.get('meta', b.id, 'learn43') ?? 'null') as {
    trigger: string
    added: number
    changes: Drift[]
    at: number
    waiting: boolean
    threshold?: number
  } | null
  const draft = JSON.parse(s.get('meta', b.id, 'draft43') ?? 'null')?.run as string | undefined
  const shadow = shadowState(s, b.id)
  const exit = (code: string) => rows.filter((d) => d.dispatch43?.exit === code).length
  const ai = arms.find((x) => x.arm === 'ai')!
  const manual = arms.find((x) => x.arm === 'manual')!
  const holdout = arms.find((x) => x.arm === 'holdout')!
  return {
    cfg,
    arms,
    training,
    draft,
    effects,
    changes: shadow?.drift ?? training?.changes ?? [],
    confirmed:
      ready &&
      valid &&
      q.status === 'positive' &&
      b.config.experiment?.confirmation?.mode === 'commercial',
    avoided: valid && ai.n && manual.n ? (manual.sent * ai.n) / manual.n - ai.sent : null,
    natural: holdout.rate != null && ai.n ? holdout.rate * ai.n : null,
    missed: exit('missed'),
    converted: exit('converted'),
    frequency: exit('frequency'),
    shifted: rows.filter(
      (d) =>
        d.dispatch43?.policy === 'adaptive' &&
        d.dispatch43.original != null &&
        d.dispatch43.hour !== d.dispatch43.original,
    ).length,
    study:
      cfg.schedule === 'split'
        ? {
            a,
            o,
            diff,
            low: diff == null ? null : diff - width!,
            high: diff == null ? null : diff + width!,
          }
        : undefined,
    source: s.get('meta', b.id, 'donor43') ?? (history ? '导入历史' : undefined),
    responses: Object.values(history?.actions ?? {}).reduce((n, x) => n + x.n, 0),
    rejected: rows.filter((d) => d.eval.adaptiveLearning?.priorRejected43).length,
  }
}
