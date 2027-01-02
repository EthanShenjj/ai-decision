import { check, hour, type Binding, type Decision, type Policy } from './domain'
import { audit44 } from './sequence44'
import { study43 } from './journey43'
import { manualLock, manualAction } from './baseline41'
import { cycleState } from './commercial-center'
import { armNames, planConfirmation } from './confirmation-plan'
import { coverageCheck } from './feedback'
import { digest, type Store } from './store'
import { allocationCheck, experimentArm, enrollmentKey } from './experiment'
import { reconciliationReport } from './hermes-reconciliation'
import { isCoffeebarExperiment } from './coffeebar-v310'
import { feedbackTasks } from './feedback-monitor'
import { learningAuditCheck } from './value-routing'
import { readFinance } from './experiment-finance'
import { champion, evidenceValid, incumbentId, incumbentDraw } from './competition'
import { initializeKnowledge, knowledgeValid } from './knowledge'
import { candidateModel } from './parallel-learning'
import { layerSupport } from './conversion-uplift'

// A new binding may point to a finished discovery model, never to a mutable
// "latest" alias. Persist a local copy and never re-train this version.
export function modelContract(p: Policy) {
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
          ...(p.experiment.optimization ? ['V370'] : []),
          ...(p.experiment.optimization?.intelligence
            ? [
                'V390',
                ...(p.experiment.optimization.intelligence.program
                  ? [
                      'V400',
                      ...(p.experiment.optimization.intelligence.program.adaptive
                        ? [
                            'V410',
                            ...(p.experiment.optimization.intelligence.program.autopilot
                              ? ['V420', p.experiment.optimization.intelligence.program.autopilot]
                              : []),
                            p.experiment.optimization.intelligence.program.segment,
                            p.experiment.optimization.intelligence.program.bank.map(
                              (v) => v.manualCount,
                            ),
                          ]
                        : []),
                      p.experiment.optimization.intelligence.program.bank.map(
                        ({ action, channel, content, incentive }) => [
                          action,
                          channel,
                          content,
                          incentive,
                        ],
                      ),
                    ]
                  : []),
                p.experiment.coldStart?.explorePercent,
                p.experiment.optimization.intelligence.loginCents,
                p.experiment.optimization.intelligence.payerCents,
              ]
            : []),
        ]
      : []),
  ])
}
export function lockPlan(s: Store, b: Binding) {
  const p = b.config,
    e = p.experiment,
    c = e?.confirmation
  if (!c || !e) return
  initializeKnowledge(s, b)
  const plan = planConfirmation(e)
  check(plan, 'CONFIRMATION_PLAN', 'experiment')
  const frozen = c.mode !== 'pilot'
  if (frozen && plan.days) check(plan.days * 24 <= p.validHours, 'CONFIRMATION_TRAFFIC', 'validHours')
  if (frozen && (s.env === 'test' || e.adaptiveLearning))
    check(c.candidateBinding, 'CONFIRMATION_CANDIDATE', 'experiment')
  if (e.optimization && c.mode === 'commercial' && !b.rollout) {
    const prior = champion(s, p)
    if (prior) {
      check(evidenceValid(s, prior) && prior.contract === modelContract(p), 'CHAMPION_CHANGED')
      const required = Math.max(plan.total, Math.ceil((200 * plan.minimum.ai) / e.ai))
      check(
        !c.dailyUsers || Math.ceil(required / c.dailyUsers) * 24 <= p.validHours,
        'CONFIRMATION_TRAFFIC',
      )
      b.contest = prior
      s.put('model', incumbentId, { ...s.model(prior.binding), id: incumbentId }, b.id)
    }
  }
  let candidateVersion: string | undefined
  if (c.candidateBinding) {
    const donor = s.get('binding', c.candidateBinding)
    check(
      frozen &&
        donor &&
        !donor.demoExperiment &&
        (donor.config.experiment?.confirmation?.mode === 'pilot' ||
          (!!e.optimization?.autonomy && !!donor.config.experiment?.optimization?.autonomy)) &&
        (!e.optimization?.autonomy || donor.config.property === p.property) &&
        donor.end <= b.start &&
        modelContract(donor.config) === modelContract(p),
      'CONFIRMATION_CANDIDATE',
      'experiment',
    )
    if (e.optimization?.intelligence?.program && !b.rollout) {
      const cycle = cycleState(s, donor)
      check(
        cycle?.candidate &&
          cycle.candidate.version === c.candidateDigest &&
          !cycle.error &&
          !cycle.pending,
        'CANDIDATE_CHANGED',
      )
      check(s.env !== 'test' || cycle.next + 60000 > s.now(), 'V400_WORKER_STALE')
    }
    const model = candidateModel(s, donor.id)
    check(model, 'CONFIRMATION_CANDIDATE', 'experiment')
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
    check(!c.candidateDigest || c.candidateDigest === candidateVersion, 'SHADOW_NOT_READY')
    check(!b.contest || b.contest.version !== candidateVersion, 'CHAMPION_IDENTICAL')
    s.put('model', model.id, model, b.id)
  }
  const deadline = b.start + p.validHours * hour
  const model = frozen ? s.model(b.id).id : 'pilot'
  const version = digest([
    p,
    b.start,
    deadline,
    model,
    candidateVersion,
    plan.minimum,
    ...(b.contest ? [b.contest] : []),
    ...(b.knowledge ? [b.knowledge] : []),
  ])
  b.confirmationPlan = { version, model, candidateVersion, deadline, minimum: plan.minimum }
  s.log(
    (e.optimization?.intelligence?.program?.adaptive
      ? e.optimization.intelligence.program.autopilot
        ? e.optimization.intelligence.program.autopilot.journey
          ? 'V4.3'
          : 'V4.2'
        : 'V4.1'
      : e.optimization?.intelligence?.program
        ? 'V4.0'
        : e.optimization?.intelligence
          ? 'V3.9'
          : e.optimization?.autonomy
            ? 'V3.8'
            : e.optimization
              ? 'V3.7'
              : e.adaptiveLearning
                ? 'V3.6'
                : 'V3.5') +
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
  if (b.knowledge?.length) {
    check(knowledgeValid(s, b), 'KNOWLEDGE_STALE')
    for (const ref of b.knowledge)
      check(!s.get('decision', player, ref.binding)?.eval.arm, 'EXPERIMENT_OVERLAP')
  }
  if (b.contest) check(evidenceValid(s, b.contest), 'CHAMPION_CHANGED')
  if (p.experiment?.optimization && source) {
    for (const ref of [
      b.contest?.binding,
      b.contest &&
        s.get('binding', b.contest.binding)?.config.experiment?.confirmation?.candidateBinding,
      b.rollout?.source.binding,
      b.rollout?.previous?.binding,
    ]) {
      if (ref) check(!s.get('decision', player, ref)?.eval.arm, 'EXPERIMENT_OVERLAP')
    }
  }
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
        digest(candidateModel(s, source) ?? null) === locked &&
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
    plan.version !==
      digest([
        p,
        b.start,
        plan.deadline,
        plan.model,
        plan.candidateVersion,
        plan.minimum,
        ...(b.contest ? [b.contest] : []),
        ...(b.knowledge ? [b.knowledge] : []),
      ])
  )
    return ['实验计划或预定截止时间已变更，不能按原计划确认']
  const issues = new Set<string>()
  if (s.get('meta', b.id, 'risk-stop')) issues.add('安全信号已触发熔断')
  if (!knowledgeValid(s, b)) issues.add('迁移的历史实验已修订，需重新建轮')
  if (b.contest) {
    const copy = s.get('model', incumbentId, b.id)
    if (
      !evidenceValid(s, b.contest) ||
      !copy ||
      digest({ ...copy, id: b.contest.model }) !== b.contest.version
    )
      issues.add('原模型或其验证依据已修订')
  }
  if (c.candidateBinding) {
    const donor = s.get('binding', c.candidateBinding)
    if (
      !donor ||
      (!p.experiment?.optimization?.autonomy &&
        donor.config.experiment?.confirmation?.mode !== 'pilot') ||
      donor.confirmationPlan?.deadline !== donor.end ||
      digest(s.model(b.id)) !== plan.candidateVersion ||
      digest(candidateModel(s, donor.id) ?? null) !== plan.candidateVersion ||
      !reconciliationReport(s, donor, s.all('decision', donor.id)).passed
    )
      issues.add('候选模型或其学习来源已修订，需重新确认')
  }
  const adaptive = p.experiment!.optimization?.intelligence?.program?.adaptive
  const lock = adaptive ? manualLock(s, b) : undefined
  const verify = p.experiment!.adaptiveLearning && learningAuditCheck(s, p, b.id)
  for (const d of rows) {
    if (!d.eval.arm) continue
    if (p.experiment?.optimization?.intelligence?.program?.autopilot?.journey) {
      if (!audit44(b, d)) issues.add('后续触达或随机策略记录无法复核')
      const q = d.dispatch43
      if (
        !q ||
        q.study !== study43(b, d) ||
        q.exit === 'missed' ||
        !!q.exit !== (d.write === 'withheld') ||
        (d.eval.action !== 'no_action' && q.hour !== d.eval.usage?.window42?.hour) ||
        (d.write === 'accepted' && (!q.at || q.at < q.planned || q.at >= q.expires)) ||
        (d.eval.arm === 'manual' &&
          d.eval.action !== 'no_action' &&
          q.hour !== d.eval.usage?.manual41?.schedule?.send_hour)
      )
        issues.add('原定排期或实际执行时间不符合试验计划')
    }
    if (verify && d.eval.arm === 'ai' && !verify(d))
      issues.add('历史探索概率、模型版本或影子记录无法复算')
    const a = d.eval.assignment
    const candidates = p.actions.filter((x) => !d.eval.excluded[x.id]).map((x) => x.id)
    const original = adaptive ? manualAction(s, b, d.player, lock) : undefined
    if (
      adaptive &&
      (!original ||
        !a ||
        !candidates.includes(original.action) ||
        original.version !== a.manualVersion ||
        original.action !== d.eval.usage?.manual41?.action ||
        original.version !== d.eval.usage?.manual41?.version ||
        digest(original.schedule ?? null) !== digest(d.eval.usage?.manual41?.schedule ?? null))
    )
      issues.add('逐人策略快照或资格发生变化')
    const baseline =
      original?.action ?? p.experiment!.priority.find((x) => candidates.includes(x)) ?? 'no_action'
    if (
      !a ||
      a.planVersion !== plan.version ||
      a.stratum !== JSON.stringify(candidates) ||
      a.baseline !== baseline ||
      (p.experiment!.optimization?.intelligence?.program?.bank.some(
        (v) =>
          candidates.includes(v.action) &&
          (v.stock === 0 || d.eval.usage?.depleted?.includes(v.incentive)),
      ) ??
        false) ||
      d.eval.arm !== experimentArm(p.experiment!, enrollmentKey(p, b.id), d.player, a.stratum) ||
      d.at < b.start ||
      d.at >= plan.deadline
    )
      issues.add('分组记录或资格快照不一致')
    if (d.eval.arm === 'manual' && d.eval.action !== baseline) issues.add('人工路径与冻结规则不一致')
    if (d.eval.arm === 'holdout' && d.eval.action !== 'no_action') issues.add('不触达组存在触达动作')
    if (
      c.mode !== 'pilot' &&
      d.eval.arm === 'ai' &&
      d.eval.model !== (incumbentDraw(b, d.player) ? incumbentId : plan.model)
    )
      issues.add('确认轮出现非受验模型')
  }
  return [...issues]
}
