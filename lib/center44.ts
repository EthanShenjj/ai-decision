import { hour, type Binding, type Decision } from './domain'
import type { Store } from './store'
import type { ExperimentReport } from './experiment-report'
import { touches44 } from './sequence44'
import { config43 } from './journey43'
import { estimate } from './value-fit'
import { cadence44 } from './learning44'
import { shadowModel } from './parallel-learning'

export function center44(
  s: Store,
  b: Binding,
  r: ExperimentReport,
  rows: Decision[],
  facts: { net: number | null }[],
  ready: boolean,
) {
  const cfg = config43(b.config)!,
    seq = cfg.sequence!,
    q = r.confirmation!
  const sent = (d: Decision) => !!d.hermes?.sent || d.delivery === 'delivered' || d.delivery === 'sent'
  const clickThrough = s.get('clock', 'through', 'clicks:' + b.id) ?? 0
  const clicks = new Set(s.all('meta', 'clicks:' + b.id))
  const messages = rows.flatMap(touches44)
  const steps = Array.from({ length: seq.maxSteps }, (_, i) => {
    const set = rows
      .flatMap((d) => touches44(d).slice(i, i + 1))
      .filter((d) => d.eval.action !== 'no_action')
    const verified = set.filter(sent)
    return {
      index: i + 1,
      planned: set.length,
      sent: verified.length,
      accepted: set.filter((d) => d.write === 'accepted').length,
      waiting: set.filter((d) => !d.attempts && d.write === 'pending').length,
      halted: set.filter((d) => d.dispatch43?.exit).length,
      clicked:
        verified.length && verified.every((d) => clickThrough >= d.at + b.config.hours * hour)
          ? verified.filter((d) => clicks.has(d.id)).length
          : null,
    }
  })
  const arms = q.arms.map((a) => {
    const selected = rows.filter((d) => d.eval.arm === a.arm)
    const count = selected.flatMap(touches44).filter(sent).length
    return {
      arm: a.arm,
      n: a.assigned,
      contacts: count,
      repeated: selected.filter((d) => touches44(d).filter(sent).length > 1).length,
      gross: ready ? a.grossCents : null,
      refund: ready ? a.refundCents : null,
      cost: ready ? a.costCents : null,
      net: ready ? a.netCents : null,
    }
  })
  const ai = arms.find((a) => a.arm === 'ai')!
  const comparisons = arms
    .filter((x) => x.arm !== 'ai')
    .map((x) => {
      const scale = ai.n / x.n
      function delta(k: 'gross' | 'refund' | 'cost' | 'net' | 'contacts') {
        return ready && ai.n && x.n && ai[k] != null && x[k] != null ? ai[k]! - x[k]! * scale : null
      }
      const net = delta('net')
      return {
        against: x.arm,
        contacts: delta('contacts'),
        gross: delta('gross'),
        refund: delta('refund'),
        cost: delta('cost'),
        net,
        perThousand: net == null ? null : (1000 * net) / ai.n,
      }
    })
  const compare = (get: (d: Decision) => boolean | undefined) => {
    const side = (arm: boolean) => {
      const set = rows.flatMap((d, i) => (get(d) === arm ? [{ weight: 1, net: facts[i].net }] : []))
      if (!ready || set.length < 30 || set.some((x) => x.net == null))
        return { n: set.length, mean: null, se: null }
      return { n: set.length, ...estimate(set, (x) => x.net!) }
    }
    const a = side(true),
      o = side(false)
    if (a.mean == null || o.mean == null) return { a: a.n, o: o.n, delta: null, low: null, high: null }
    const delta = a.mean - o.mean,
      w = 1.96 * Math.hypot(a.se!, o.se!)
    return { a: a.n, o: o.n, delta, low: delta - w, high: delta + w }
  }
  const benchmark = compare((d) =>
    d.eval.adaptiveLearning?.benchmark44 == null ? undefined : !d.eval.adaptiveLearning.benchmark44,
  )
  const repeat = steps.slice(1).map(({ index }) => ({
    index,
    ...compare((d) => {
      const t = touches44(d)[index - 2]?.sequence44
      return t?.mode === 'probe' && (!t.reason || t.reason === 'stop') ? t.selected : undefined
    }),
  }))
  const model = s.model(b.id),
    shadow = shadowModel(s, b.id),
    layers = Object.values(model.valueModel?.strata ?? {})
  const payers = layers.reduce((n, x) => n + x.payers, 0)
  const heads = layers.flatMap((l) =>
    Object.entries(l.hurdle44 ?? {}).map(([id, x]) => ({ id, weight: x.weight, support: x.support })),
  )
  const scorecard = s
    .all('meta', 'scorecard44:' + b.id)
    .slice(-8)
    .map((v) => JSON.parse(v) as Score44)
  return {
    steps,
    arms,
    comparisons,
    repeat,
    benchmark,
    ready,
    scorecard,
    pending: messages.filter(
      (d) => d.write === 'accepted' && d.eval.action !== 'no_action' && !d.hermes?.message,
    ).length,
    model: model.id,
    shadow: shadow?.id,
    trained: model.n,
    payers,
    heads,
    threshold: cadence44(cfg.minBatch, model.n, payers),
    continued: Object.keys(model.valueModel?.follow44 ?? {}).length,
  }
}
type Score44 = {
  at: number
  model: string
  shadow?: string
  trained: number
  passed: number
  total: number
  lower: number | null
  state: string
}
export function snapshot44(s: Store, b: Binding, state: string) {
  const model = s.model(b.id),
    shadow = shadowModel(s, b.id)
  const layers = Object.values((shadow ?? model).valueModel?.strata ?? {})
  const bounds = layers.flatMap((l) =>
    l.validation.lowerManual == null ? [] : [l.validation.lowerManual],
  )
  const card: Score44 = {
    at: s.now(),
    model: model.id,
    shadow: shadow?.id,
    trained: (shadow ?? model).n,
    passed: layers.filter((l) => l.passed).length,
    total: layers.length,
    lower: bounds.length ? Math.min(...bounds) : null,
    state,
  }
  const key = [card.model, card.shadow ?? '', state].join('/')
  const ns = 'scorecard44:' + b.id
  if (!s.get('meta', key, ns)) s.put('meta', key, JSON.stringify(card), ns)
}
