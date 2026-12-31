import { check, hour, type Binding, type Decision, type Policy } from './domain'
import { armNames, planConfirmation } from './confirmation-plan'
import { coverageCheck } from './feedback'
import { digest, type Store } from './store'
import { allocationCheck, experimentArm, enrollmentKey } from './experiment'
import { reconciliationReport } from './hermes-reconciliation'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { feedbackTasks } from './feedback-monitor'
import { learningAuditCheck } from './value-routing'
import { readFinance } from './experiment-finance'
import { layerSupport } from './conversion-uplift'

// A new binding may point to a finished discovery model, never to a mutable
// "latest" alias. Persist a local copy and never re-train this version.
function modelContract(p: Policy) {
  return digest([
    p.id,
    p.source,
    p.point,
    p.identityType,
    p.identity,
    p.event,
    p.hours,
    p.features,
    p.actions,
    p.rules,
    ...(p.experiment?.adaptiveLearning
      ? [
          p.experiment.adaptiveLearning,
          p.experiment.priority,
          p.experiment.uplift,
          p.experiment.coldStart?.minSamples,
          p.experiment.economics,
          p.experiment.confirmation?.refundHours,
        ]
      : []),
  ])
}
export function lockPlan(s: Store, b: Binding) {
  const p = b.config,
    e = p.experiment,
    c = e?.confirmation
  if (!c || !e) return
  const plan = planConfirmation(e)
  check(plan, 'CONFIRMATION_PLAN', 'experiment')
  const frozen = c.mode !== 'pilot'
  if (frozen && plan.days) check(plan.days * 24 <= p.validHours, 'CONFIRMATION_TRAFFIC', 'validHours')
  if (frozen && (s.env === 'test' || e.adaptiveLearning))
    check(c.candidateBinding, 'CONFIRMATION_CANDIDATE', 'experiment')
  let candidateVersion: string | undefined
  if (c.candidateBinding) {
    const donor = s.get('binding', c.candidateBinding)
    check(
      frozen &&
        donor &&
        !donor.demoExperiment &&
        donor.config.experiment?.confirmation?.mode === 'pilot' &&
        donor.end <= b.start &&
        modelContract(donor.config) === modelContract(p),
      'CONFIRMATION_CANDIDATE',
      'experiment',
    )
    const model = s.model(donor.id)
    const discovery = s.all('decision', donor.id)
    const covered = coverageCheck(s, donor)
    const split = allocationCheck(
      donor.config.experiment,
      armNames.map((arm) => ({
        arm,
        assigned: discovery.filter((d) => d.eval.arm === arm).length,
      })),
    )
    check(
      model.n &&
        split.allocationP != null &&
        !split.allocationWarning &&
        discovery.every(
          (d) => !d.eval.arm || (d.at + p.hours * hour <= b.start && covered(d, d.at + p.hours * hour)),
        ) &&
        (e.adaptiveLearning
          ? model.valueModel?.objective === e.adaptiveLearning.objective &&
            Object.values(model.valueModel.strata).some((layer) => layer.passed && layer.ready) &&
            (e.adaptiveLearning.objective === 'conversion' ||
              readFinance(s, donor, discovery).status === 'ready')
          : model.conversionUplift &&
            Object.entries(model.conversionUplift.strata).some(
              ([key, layer]) => layerSupport(p, JSON.parse(key), layer) === 'ready',
            )) &&
        !assignmentIssues(s, donor, discovery).length &&
        reconciliationReport(s, donor, discovery).passed,
      'CONFIRMATION_CANDIDATE',
      'experiment',
    )
    candidateVersion = digest(model)
    s.put('model', model.id, model, b.id)
  }
  const deadline = b.start + p.validHours * hour
  const model = frozen ? s.model(b.id).id : 'pilot'
  const version = digest([p, b.start, deadline, model, candidateVersion, plan.minimum])
  b.confirmationPlan = { version, model, candidateVersion, deadline, minimum: plan.minimum }
  s.log(
    (e.adaptiveLearning ? 'V3.6' : 'V3.5') +
      ' · 锁定实验计划 ' +
      version.slice(0, 12) +
      ' · ' +
      c.mode +
      ' · ' +
      model,
    b.id,
  )
}

export function checkExperimentConflict(s: Store, b: Binding, player: string, at: number) {
  const p = b.config
  const source = p.experiment?.confirmation?.candidateBinding
  if (p.experiment?.adaptiveLearning && s.env === 'test') {
    const state = s.get('meta', source ?? b.id, 'adaptive-learning')
    check(!state || !JSON.parse(state).blocked, 'LEARNING_PAUSED', 'experiment')
    if (isCoffeebarExperiment(p))
      check(!feedbackTasks(s, b).some((t) => t.alert), 'LEARNING_PAUSED', 'experiment')
  }
  if (source && p.experiment?.adaptiveLearning) {
    const locked = b.confirmationPlan?.candidateVersion
    check(
      locked &&
        s.get('binding', source) &&
        digest(s.model(source)) === locked &&
        digest(s.model(b.id)) === locked,
      'CONFIRMATION_CANDIDATE',
      'experiment',
    )
  }
  // Check both directions, even if the other journey is a legacy one.
  const conflict = s.db
    .prepare(
      `SELECT 1 FROM decision d JOIN binding b ON b.scope='' AND b.id=d.scope
 WHERE d.id=? AND d.scope!=? AND json_extract(b.data,'$.config.source')=? AND json_extract(b.data,'$.config.identityType')=?
 AND (json_extract(b.data,'$.config.experiment.confirmation') IS NOT NULL OR ?)
 AND ((json_extract(d.data,'$.end')>? AND
  (json_extract(d.data,'$.eval.arm') IS NOT NULL OR (json_extract(d.data,'$.eval.action')!='no_action' AND json_extract(d.data,'$.write')!='rejected')))
 OR (json_extract(d.data,'$.eval.arm') IS NOT NULL AND d.scope=?)) LIMIT 1`,
    )
    .get(
      player,
      b.id,
      p.source,
      p.identityType,
      Number(!!p.experiment?.confirmation),
      at,
      p.experiment?.confirmation?.candidateBinding ?? '',
    )
  check(!conflict, 'EXPERIMENT_OVERLAP', 'player_key')
}

export function assignmentIssues(s: Store, b: Binding, rows: Decision[]) {
  const plan = b.confirmationPlan,
    p = b.config,
    c = p.experiment!.confirmation!
  if (
    !plan ||
    plan.deadline !== b.end ||
    plan.version !== digest([p, b.start, plan.deadline, plan.model, plan.candidateVersion, plan.minimum])
  )
    return ['实验计划或预定截止时间已变更，不能按原计划确认']
  const issues = new Set<string>()
  if (c.candidateBinding) {
    const donor = s.get('binding', c.candidateBinding)
    if (
      !donor ||
      donor.config.experiment?.confirmation?.mode !== 'pilot' ||
      donor.confirmationPlan?.deadline !== donor.end ||
      digest(s.model(b.id)) !== plan.candidateVersion ||
      digest(s.model(donor.id)) !== plan.candidateVersion ||
      !reconciliationReport(s, donor, s.all('decision', donor.id)).passed
    )
      issues.add('候选模型或其学习来源已修订，需重新确认')
  }
  const verify = p.experiment!.adaptiveLearning && learningAuditCheck(s, p, b.id)
  for (const d of rows) {
    if (!d.eval.arm) continue
    if (verify && d.eval.arm === 'ai' && !verify(d))
      issues.add('历史探索概率、模型版本或影子记录无法复算')
    const a = d.eval.assignment
    const candidates = p.actions.filter((x) => !d.eval.excluded[x.id]).map((x) => x.id)
    const baseline = p.experiment!.priority.find((x) => candidates.includes(x)) ?? 'no_action'
    if (
      !a ||
      a.planVersion !== plan.version ||
      a.stratum !== JSON.stringify(candidates) ||
      a.baseline !== baseline ||
      d.eval.arm !== experimentArm(p.experiment!, enrollmentKey(p, b.id), d.player, a.stratum) ||
      d.at < b.start ||
      d.at >= plan.deadline
    )
      issues.add('分组记录或资格快照不一致')
    if (d.eval.arm === 'manual' && d.eval.action !== baseline) issues.add('人工路径与冻结规则不一致')
    if (d.eval.arm === 'holdout' && d.eval.action !== 'no_action') issues.add('不触达组存在触达动作')
    if (c.mode !== 'pilot' && d.eval.arm === 'ai' && d.eval.model !== plan.model)
      issues.add('确认轮出现非受验模型')
  }
  return [...issues]
}
