import { riskState } from './live-risk'
import { z } from 'zod'
import { check, day, hour, key, player, schema, type Binding, type Evaluation } from './domain'
import { digest, type Store } from './store'
import { champion, register, evidenceValid, type Champion } from './competition'
import { armNames } from './confirmation-plan'
import { assignmentIssues, lockPlan, modelContract } from './confirmation'
import { buildExperimentReport } from './experiment-report'
import { sendCost } from './experiment-impact'
import { readFinance } from './experiment-finance'
import { reconciliationReport } from './hermes-reconciliation'
import { coverageCheck } from './feedback'
import { allocationCheck } from './experiment'
import { experimentPopulationPrefix, isCoffeebarExperiment } from './coffeebar-v310'
import { feedbackTasks } from './feedback-monitor'

const levels = [5, 20, 50, 100]
const limit = z.number().int().positive().max(1e12)
const operator = { operator: player, reason: z.string().trim().min(1).max(180) }
const approval = z.strictObject({
  op: z.literal('approve'),
  ...operator,
  run: key,
  snapshot: player,
  budgetCents: limit,
  stepBudgetCents: limit,
  lossCents: limit,
  stepHours: z.number().int().min(1).max(8760),
  minPerArm: z.number().int().min(30).max(10000000),
  validHours: z.number().int().min(1).max(87600),
  cap: z.union([z.literal(5), z.literal(20), z.literal(50), z.literal(100)]),
})
const command = z.discriminatedUnion('op', [
  approval,
  z.strictObject({ op: z.literal('rollback'), ...operator }),
  z.strictObject({ op: z.literal('review') }),
])
export type Rollout = {
  source: Champion
  previous?: Champion
  terms: z.infer<typeof approval>
  seal: string
  status: 'active' | 'rolled_back' | 'expired'
  percent: number
  since: number
  reserved: number
  stepReserved: number
  loss: number
  checked: number
  mature: number[]
  message: string
  history: { at: number; percent: number; message: string }[]
}
function seal(r: Rollout, b: Binding) {
  return digest([r.source, r.previous, r.terms, b.id, b.start, b.end, b.config])
}
function record(s: Store, b: Binding, message: string) {
  const r = b.rollout!
  r.message = message
  r.history.push({ at: s.now(), percent: r.percent, message })
  s.log('V3.7 · ' + message, b.id)
  s.put('binding', b.id, b)
}
export function rollback(s: Store, b: Binding, reason: string) {
  const r = b.rollout!
  if (r.status !== 'active') return
  r.status = 'rolled_back'
  r.percent = 0
  b.paused = true
  const previous = r.previous && evidenceValid(s, r.previous) ? r.previous : undefined
  if (champion(s, b.config)?.binding === r.source.binding) register(s, b.config, previous)
  record(
    s,
    b,
    '停止新分配，回滚至' + (previous ? '上一冠军 ' + previous.binding : '安全静默') + '。' + reason,
  )
}

export function releaseCommand(s: Store, id: string, input: unknown) {
  const b = s.get('binding', id)
  check(b, 'BINDING_NOT_FOUND')
  const body = command.parse(input)
  if (body.op !== 'approve') {
    check(b.rollout, 'RELEASE_NOT_FOUND')
    if (body.op === 'rollback') rollback(s, b, body.operator + ' · ' + body.reason)
    else reviewRelease(s, b)
    return b
  }
  const e = b.config.experiment
  check(
    !b.rollout &&
      !b.demoExperiment &&
      e?.optimization &&
      e.confirmation?.mode === 'commercial' &&
      b.end <= s.now(),
    'RELEASE_NOT_ELIGIBLE',
  )
  const existing = s.all('binding')
  const prior = existing.find((v) => v.rollout?.source.binding === id)
  if (prior) {
    check(digest(prior.rollout!.terms) === digest(body), 'RELEASE_CONFLICT')
    return prior
  }
  check(
    !existing.some(
      (v) =>
        v.config.property === b.config.property &&
        v.end > s.now() &&
        v.rollout?.status !== 'rolled_back',
    ),
    'RELEASE_CONFLICT',
  )
  check(!existing.some((v) => v.config.id === b.config.id && v.version > b.version), 'RELEASE_STALE')
  const report = buildExperimentReport(s, b)
  const q = report.confirmation
  check(
    report.final &&
      (!e.optimization?.intelligence?.program || s.env !== 'test' || report.center?.approved) &&
      q?.status === 'positive' &&
      q.snapshot === body.snapshot &&
      q.finance.status === 'ready' &&
      q.statistics?.status === 'positive' &&
      (!b.contest || q.contest?.status === 'positive'),
    'RELEASE_NOT_ELIGIBLE',
  )
  const previous = champion(s, b.config)
  check((previous?.binding ?? null) === (b.contest?.binding ?? null), 'CHAMPION_CHANGED')
  const source: Champion = {
    binding: id,
    model: s.model(id).id,
    version: b.confirmationPlan!.candidateVersion!,
    ledger: q.finance.version,
    contract: modelContract(b.config),
    snapshot: body.snapshot,
  }
  check(evidenceValid(s, source), 'RELEASE_STALE')
  const p = schema.parse({
    ...b.config,
    run: body.run,
    validHours: body.validHours,
    population: (isCoffeebarExperiment(b.config) ? experimentPopulationPrefix : 'release_') + body.run,
  })
  check(
    !existing.some(
      (v) =>
        v.config.source === p.source && (v.config.run === p.run || v.config.population === p.population),
    ) && !s.all('receipt', p.source).some((v) => v.population_id === p.population),
    'RUN_REUSED',
  )
  const wait =
    p.hours +
    Math.max(e.confirmation.refundHours, s.env === 'test' && isCoffeebarExperiment(p) ? 168 : 0)
  check(
    body.stepBudgetCents <= body.budgetCents && body.validHours > Math.max(wait, body.stepHours),
    'RELEASE_LIMIT',
  )
  if (e.optimization.autonomy) {
    check(e.optimization.autonomy.unitCents <= body.lossCents, 'RELEASE_LIMIT')
    check(!riskState(s, b).stop && riskState(s, b).fresh, 'SAFETY_STALE')
  }
  const start = s.now()
  const r: Rollout = {
    source,
    previous,
    terms: body,
    seal: '',
    status: 'active',
    percent: 5,
    since: start,
    reserved: 0,
    stepReserved: 0,
    loss: 0,
    checked: start,
    mature: [0, 0, 0],
    message: '',
    history: [],
  }
  const live: Binding = {
    id: s.bindingId(),
    version: b.version + 1,
    revision: b.revision,
    config: p,
    start,
    end: start + p.validHours * hour,
    paused: false,
    rollout: r,
  }
  lockPlan(s, live)
  check(digest(s.model(live.id)) === source.version, 'RELEASE_STALE')
  r.seal = seal(r, live)
  register(s, p, source)
  record(s, live, body.operator + ' 授权覆盖 5% · ' + body.reason)
  return live
}

function valid(s: Store, b: Binding) {
  const r = b.rollout!
  return (
    r.seal === seal(r, b) &&
    evidenceValid(s, r.source) &&
    digest(s.model(b.id)) === r.source.version &&
    champion(s, b.config)?.binding === r.source.binding &&
    (!r.previous || evidenceValid(s, r.previous))
  )
}

// Called in the reservation transaction. A skipped user cannot drift into
// an experiment on a retry after the traffic gate widens.
export const coverageBucket = (binding: string, user: string) =>
  (parseInt(digest(['coverage', binding, user]).slice(0, 12), 16) / 2 ** 48) * 100
export function admitRelease(s: Store, b: Binding, user: string, preview: boolean, existing = false) {
  const r = b.rollout!
  check(r.status === 'active' && s.now() < b.end, 'RELEASE_STOPPED')
  if (!valid(s, b)) {
    if (!preview) rollback(s, b, '模型、账单或授权版本变化')
    check(false, 'RELEASE_STALE')
  }
  if (!preview && s.now() - r.checked >= 60_000) reviewRelease(s, b)
  check(r.status === 'active', 'RELEASE_STOPPED')
  if (existing) return
  const scope = 'excluded:' + b.id
  const draw = coverageBucket(b.id, user)
  const outside = draw >= r.percent || s.get('meta', user, scope)
  if (outside && !preview) s.put('meta', user, '1', scope)
  check(!outside, 'OUTSIDE_COVERAGE')
}

// Reserve the worst eligible charge before drawing any treatment. Debit
// actual planned send + AI fee once. A rejected retry never frees budget
// for a second reservation, even across midnight or stage changes.
export function releaseBudget(s: Store, b: Binding, preview: boolean, e?: Evaluation, repeat = false) {
  const r = b.rollout!,
    price = b.config.experiment!.economics!
  if (e) {
    if (!e.arm) return
    e.releaseStage = r.percent
    const cost =
      (e.arm === 'ai' && !repeat ? price.aiCostCents! : 0) +
      (e.action === 'no_action' ? 0 : price.sendCostCents!)
    if (!preview) {
      r.reserved += cost
      r.stepReserved += cost
      s.put('binding', b.id, b)
    }
    return
  }
  const max = (repeat ? 0 : price.aiCostCents!) + price.sendCostCents!
  if (r.reserved + max > r.terms.budgetCents || r.stepReserved + max > r.terms.stepBudgetCents) {
    if (!preview) rollback(s, b, '发送与 AI 预算不足')
    check(false, 'RELEASE_BUDGET')
  }
}

export function reviewRelease(s: Store, b: Binding) {
  const r = b.rollout
  if (!r || r.status !== 'active') return
  const now = s.now(),
    p = b.config,
    e = p.experiment!
  r.checked = now
  if (!valid(s, b)) return rollback(s, b, '模型、账单或授权版本变化')
  if (now >= b.end) {
    r.status = 'expired'
    r.percent = 0
    return record(s, b, '授权到期，停止新入组')
  }
  const source = buildExperimentReport(s, s.get('binding', r.source.binding)!)
  if (
    !source.final ||
    source.confirmation?.status !== 'positive' ||
    source.confirmation.snapshot !== r.source.snapshot
  )
    return rollback(s, b, '原验证结果已变化')
  const rows = s.all('decision', b.id).filter((d) => d.eval.arm)
  const exec = reconciliationReport(s, b, rows)
  if (
    exec.issues.some((i) => i.code !== 'write_failed') ||
    exec.error ||
    rows.some(
      (d) =>
        d.write === 'rejected' ||
        d.write === 'unknown' ||
        (d.write === 'pending' && now - d.at > 60_000),
    )
  )
    return rollback(s, b, '消息对账异常或执行失败')
  if (s.env === 'test' && isCoffeebarExperiment(p) && feedbackTasks(s, b).some((t) => t.alert))
    return rollback(s, b, '反馈任务异常')
  if (b.paused) return
  if (e.optimization?.autonomy) {
    const risk = riskState(s, b)
    if (risk.stop) return rollback(s, b, risk.stop)
    if (!risk.fresh) {
      r.message = '等待退订与投诉反馈恢复，暂停新分配和升档'
      s.put('binding', b.id, b)
      return
    }
  }
  const issues = assignmentIssues(s, b, rows)
  if (issues.length) return rollback(s, b, issues[0])
  const wait =
    p.hours * hour +
    Math.max(
      e.confirmation!.refundHours * hour,
      s.env === 'test' && isCoffeebarExperiment(p) ? 7 * day : 0,
    )
  const mature = rows.filter((d) => d.at + wait <= now)
  const ledger = readFinance(s, b, rows)
  if (ledger.status === 'blocked') return rollback(s, b, '财务对账冲突')
  const covered = coverageCheck(s, b)
  const save = (message: string) => {
    r.message = message
    s.put('binding', b.id, b)
  }
  const price = e.economics!
  let loss = 0,
    meetsMargins = false,
    incomplete = false
  r.mature = [0, 0, 0]
  for (const percent of levels) {
    const group = mature.filter((d) => d.eval.releaseStage === percent)
    if (!group.length) continue
    if (
      !reconciliationReport(s, b, group).passed ||
      group.some(
        (d) =>
          !covered(d, d.at + p.hours * hour) ||
          !ledger.users.has(d.id) ||
          sendCost(d, price.sendCostCents!) == null,
      )
    ) {
      incomplete = true
      continue
    }
    const arms = armNames.map((arm) => {
      const data = group.filter((d) => d.eval.arm === arm)
      const total = data.reduce((sum, d) => {
        const entry = ledger.users.get(d.id)!
        return (
          sum +
          entry.revenueCents -
          entry.costCents -
          sendCost(d, price.sendCostCents!)! -
          (arm === 'ai' ? price.aiCostCents! : 0)
        )
      }, 0)
      return { arm, assigned: data.length, total }
    })
    if (arms.some((v) => !Number.isSafeInteger(v.total)) || allocationCheck(e, arms).allocationWarning)
      return rollback(s, b, '分流异常或金额溢出')
    const [ai, m, h] = arms
    if (percent === r.percent) r.mature = arms.map((a) => a.assigned)
    if (ai.assigned && m.assigned && h.assigned) {
      if (percent === r.percent) {
        const c = e.confirmation!.commercial!
        meetsMargins =
          ai.total / ai.assigned - m.total / m.assigned > c.manualMarginCents &&
          ai.total / ai.assigned - h.total / h.assigned > c.holdoutMarginCents
      }
      // Operational stop, never a repeated significance test.
      loss += Math.max(0, Math.max(m.total / m.assigned, h.total / h.assigned) * ai.assigned - ai.total)
    }
  }
  r.loss = Math.max(incomplete ? r.loss : 0, Math.ceil(loss))
  if (r.loss >= r.terms.lossCents) return rollback(s, b, '相对较优基线的累计估计损失达到限额')
  if (incomplete) return save('等待整批回执、转化、退款与账单核齐')
  if (r.percent >= r.terms.cap) return save('已达授权上限，继续监控')
  if (
    now - r.since < r.terms.stepHours * hour ||
    r.mature.some((n) => n < r.terms.minPerArm) ||
    exec.pending ||
    exec.writeFailed
  )
    return save('等待本档观察期、最低成熟人数和执行核验')
  if (!meetsMargins) return save('本档人均净收益尚未同时超过两条业务门槛，维持当前覆盖')
  const next = levels[levels.indexOf(r.percent) + 1]
  check(next && next <= r.terms.cap, 'RELEASE_LIMIT')
  r.percent = next
  r.since = now
  r.stepReserved = 0
  r.mature = [0, 0, 0]
  record(s, b, '健康检查通过，覆盖升至 ' + next + '%')
}
export function reviewReleases(s: Store) {
  for (const b of s.all('binding')) if (b.rollout?.status === 'active') reviewRelease(s, b)
}
