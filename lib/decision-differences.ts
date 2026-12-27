// Only synthetic, paired decisions belong here. Independent arms have no observable
// second action for an individual, even if their rosters have the same length.
import coffee from '../examples/coffeebar/policy.json'

export const actionNames = Object.fromEntries(coffee.actions.map((a) => [a.id, a.name]))
export const actions = coffee.actions.map((a) => a.id)
const index = Object.fromEntries(actions.map((id, i) => [id, i]))
const bit = (id: string) => 1 << index[id]
const noContact = 'no_action'
type Arm = { id: string; name: string }
type Outcome = {
  action: string
  grossCents: number // retained payments after any refunds
  costCents: number
  giftCents?: number
  couponCents?: number
  refundCents?: number
  exploring?: boolean
  delivery?: string
}
type Estimate = { id: string; gross: number; cost: number; net: number; draw: number }
type Evidence = {
  id: string
  seed?: number
  trialSeed?: number
  profile?: Record<string, string | number>
  scores?: Record<string, Estimate[]>
  uplift?: { id: string; treatedN: number; controlN: number; effectCents: number | null }[]
}
type Sample = Evidence & { ordinal: number; candidates: string[]; outcomes: Outcome[]; segment: string }
export type DifferenceRow = {
  segment: string
  candidates: readonly string[]
  outcomes: Outcome[]
  sample: () => Evidence
}
function empty() {
  return { paid: 0, gross: 0, cost: 0, gift: 0, coupon: 0, refund: 0 }
}
type Bill = ReturnType<typeof empty>
type Cell = {
  i: number
  j: number
  x: string
  y: string
  n: number
  forced: number
  a: Bill
  b: Bill
  example: number
}
type Stage = {
  name: string
  masks: Partial<Record<number, number>>
  cells: Partial<Record<number, Cell>>
}
export type DifferenceArchive = {
  arms: Arm[]
  seed: number
  rounds: number
  n: number
  stages: Stage[]
  samples: Sample[]
}
function add(bill: Bill, row: Outcome) {
  bill.paid += Number(row.grossCents > 0)
  bill.gross += row.grossCents
  bill.cost += row.costCents
  bill.gift += row.giftCents ?? 0
  bill.coupon += row.couponCents ?? 0
  bill.refund += row.refundCents ?? 0
}
function shared(a: Outcome, b: Outcome) {
  return (
    a.grossCents === b.grossCents &&
    a.costCents === b.costCents &&
    (a.giftCents ?? 0) === (b.giftCents ?? 0) &&
    (a.couponCents ?? 0) === (b.couponCents ?? 0) &&
    (a.refundCents ?? 0) === (b.refundCents ?? 0)
  )
}

// One sparse matrix per unordered strategy pair and pre-decision stage. Capture
// the first row for each cell, never searching for a favorable outcome.
export function createDifferences(arms: Arm[], seed: number, rounds = 1) {
  if (arms.length < 2 || new Set(arms.map((a) => a.id)).size !== arms.length)
    throw Error('需至少两种不同的回放策略')
  const result: DifferenceArchive = {
    arms: arms.map(({ id, name }) => ({ id, name })),
    seed,
    rounds,
    n: 0,
    stages: [],
    samples: [],
  }
  const stages = new Map<string, Stage>()
  const size = actions.length
  function visit({ segment, candidates, outcomes, sample }: DifferenceRow) {
    if (outcomes.length !== arms.length) throw Error('策略和回放结果数量不一致')
    let mask = 0
    for (const id of candidates) {
      if (!Object.hasOwn(index, id)) throw Error('未知候选动作')
      mask |= bit(id)
    }
    if (!(mask & bit(noContact))) throw Error('缺少不触达候选')
    for (let i = 0; i < outcomes.length; i++) {
      const item = outcomes[i]
      if (!Object.hasOwn(index, item.action) || !(mask & bit(item.action)))
        throw Error('回放选择了无资格动作')
      if (
        !Number.isSafeInteger(item.grossCents) ||
        !Number.isSafeInteger(item.costCents) ||
        !Number.isSafeInteger(item.giftCents ?? 0) ||
        !Number.isSafeInteger(item.couponCents ?? 0) ||
        !Number.isSafeInteger(item.refundCents ?? 0) ||
        (item.giftCents ?? 0) < 0 ||
        (item.couponCents ?? 0) < 0 ||
        (item.refundCents ?? 0) < 0 ||
        item.grossCents < 0 ||
        item.costCents < 0 ||
        (item.giftCents ?? 0) + (item.couponCents ?? 0) > item.costCents
      )
        throw Error('回放金额无效')
      for (let j = 0; j < i; j++)
        if (outcomes[j].action === item.action && !shared(outcomes[j], item))
          throw Error('同人同动作的模拟结算不一致')
    }
    segment = segment || '未提供'
    let stage = stages.get(segment)
    if (!stage) {
      stage = { name: segment, masks: {}, cells: {} }
      stages.set(segment, stage)
      result.stages.push(stage)
    }
    stage.masks[mask] = (stage.masks[mask] ?? 0) + 1
    result.n++
    let example: number | undefined
    for (let i = 0; i < arms.length; i++) {
      const a = outcomes[i]
      for (let j = i + 1; j < arms.length; j++) {
        const b = outcomes[j]
        const key = ((i * arms.length + j) * size + index[a.action]) * size + index[b.action]
        let item = stage.cells[key]
        if (!item) {
          if (example === undefined) {
            example = result.samples.length
            result.samples.push({
              ...sample(),
              ordinal: result.n,
              segment,
              candidates: [...candidates],
              outcomes: outcomes.map(
                ({
                  action,
                  grossCents,
                  costCents,
                  giftCents,
                  couponCents,
                  refundCents,
                  exploring,
                  delivery,
                }) => ({
                  action,
                  grossCents,
                  costCents,
                  giftCents,
                  couponCents,
                  refundCents,
                  exploring,
                  delivery,
                }),
              ),
            })
          }
          item = { i, j, x: a.action, y: b.action, n: 0, forced: 0, a: empty(), b: empty(), example }
          stage.cells[key] = item
        }
        item.n++
        if (mask === bit(noContact)) item.forced++
        add(item.a, a)
        add(item.b, b)
      }
    }
  }
  return { visit, result }
}

export type Movement = {
  stage: string
  from: string
  to: string
  n: number
  forced: number
  a: Bill
  b: Bill
  example: Sample
}
export function movements(source: DifferenceArchive, primary: number, reference: number) {
  if (primary === reference || !source.arms[primary] || !source.arms[reference])
    throw Error('请选择两种不同策略')
  const reverse = primary > reference
  const rows: Movement[] = []
  for (const stage of source.stages)
    for (const c of Object.values(stage.cells)) {
      if (!c || c.i !== Math.min(primary, reference) || c.j !== Math.max(primary, reference)) continue
      rows.push({
        stage: stage.name,
        from: reverse ? c.x : c.y,
        to: reverse ? c.y : c.x,
        n: c.n,
        forced: c.forced,
        a: reverse ? c.b : c.a,
        b: reverse ? c.a : c.b,
        example: source.samples[c.example],
      })
    }
  if (rows.reduce((n, c) => n + c.n, 0) !== source.n) throw Error('回放人数对账失败')
  return rows
}

export const categories = ['新增触达', '减少触达', '更换动作', '动作相同']
export function category(row: Movement) {
  return categories[row.from === row.to ? 3 : row.from === noContact ? 0 : row.to === noContact ? 1 : 2]
}
export function summarize(rows: Movement[]) {
  const a = empty(),
    b = empty()
  let n = 0,
    changed = 0,
    forced = 0,
    skip = 0
  for (const row of rows) {
    n += row.n
    if (row.from !== row.to) changed += row.n
    forced += row.forced
    if (row.to === noContact) skip += row.n - row.forced
    for (const key of Object.keys(a) as (keyof Bill)[]) {
      a[key] += row.a[key]
      b[key] += row.b[key]
    }
  }
  const gross = a.gross - b.gross,
    cost = a.cost - b.cost,
    gift = a.gift - b.gift,
    coupon = a.coupon - b.coupon
  return {
    a,
    b,
    n,
    changed,
    forced,
    skip,
    paid: a.paid - b.paid,
    gross,
    cost,
    net: gross - cost,
    gift,
    coupon,
    channel: cost - gift - coupon,
    refund: a.refund - b.refund,
  }
}

// Count everyone for whom both proposed actions were available at entry,
// including those who historically received neither treatment.
export function eligiblePool(
  source: DifferenceArchive,
  segment: string,
  from: string,
  to: string,
  withoutPush = false,
) {
  let n = 0
  if (!Object.hasOwn(index, from) || !Object.hasOwn(index, to)) throw Error('未知实验动作')
  const required = bit(from) | bit(to)
  for (const stage of source.stages) {
    if (segment && stage.name !== segment) continue
    for (const [mask, count] of Object.entries(stage.masks))
      if ((+mask & required) === required && (!withoutPush || !(+mask & bit('menu')))) n += count ?? 0
  }
  return n
}

export function differenceRows(
  source: DifferenceArchive,
  primary: number,
  reference: number,
  rows: Movement[],
  name: string,
) {
  return [
    [
      '来源',
      '种子',
      '回放轮数',
      '窗口小时',
      '评估策略',
      '参照策略',
      '入组阶段',
      '参照动作',
      '评估动作',
      '人数',
      '无资格',
      '付费人数差',
      '实收差_分',
      '渠道费差_分',
      '券差_分',
      '赠品差_分',
      '总成本差_分',
      '净收益差_分',
      '人均净差_分',
      '退款差_分',
    ],
    ...rows.map((row) => {
      const s = summarize([row])
      return [
        name,
        source.seed,
        source.rounds,
        72,
        source.arms[primary].name,
        source.arms[reference].name,
        row.stage,
        row.from,
        row.to,
        s.n,
        s.forced,
        s.paid,
        s.gross,
        s.channel,
        s.coupon,
        s.gift,
        s.cost,
        s.net,
        s.net / s.n,
        s.refund,
      ]
    }),
  ]
}
