import { permit42 } from './permit42'
import { manualLock } from './baseline41'
import { cycleState } from './commercial-center'
import { hour, type Binding, type Decision } from './domain'
import type { Store } from './store'
import type { ExperimentReport } from './experiment-report'
import { projectStatus } from './coffeebar-sync'
import { feedbackConfigured, flowStatus, verifiedFlow41 } from './hermes-reconciliation'
import { hasPrices } from './value-routing'
import { learningCapacity } from './intelligent-plan'
import { knowledgeCatalog, knowledgeValid } from './knowledge'
import { shadowModel, parallelReport } from './parallel-learning'
import { riskState } from './live-risk'
import { capacityPlan, supplyPlan } from './exploration'

export function businessReadiness(s: Store, b: Binding, report: ExperimentReport, rows: Decision[]) {
  const p = b.config,
    e = p.experiment!,
    o = e.optimization!,
    a = o.autonomy!,
    q = report.confirmation!
  const project = projectStatus(s, b)
  const test = s.env === 'test'
  const risk = riskState(s, b),
    model = s.model(b.id),
    learning = report.adaptiveLearning!
  const net = e.adaptiveLearning!.objective === 'incremental_net_value'
  const pilot = e.confirmation!.mode === 'pilot'
  const plan = supplyPlan(e, p.actions.length)
  const capacity =
    o.users != null && o.ratePercent != null
      ? capacityPlan(p, o.users, (o.users * o.ratePercent) / 100, b.rollout?.terms.minPerArm)
      : undefined
  const mapping = test ? flowStatus(s, b) : undefined
  const pipeline = project
    ? !!project.receiver && project.fresh === project.allowed && project.allowed > 0
    : !!(
        process.env.TA_TEST_ENABLED === 'yes' &&
        process.env.TA_TEST_GATEWAY?.startsWith('https://') &&
        process.env.TA_TEST_TOKEN
      )
  const finance = q.finance
  const ready = !!report.reconciliation?.passed
  const complete = !!report.assigned && report.assigned === report.ready
  const proofs = knowledgeValid(s, b)
  const layers = Object.entries(model.valueModel?.pool ?? {}).map(([stratum, data]) => ({
    actions: JSON.parse(stratum) as string[],
    cells: Object.entries(data).map(([action, x]) => ({ action, ...x })),
  }))
  const transfer = layers.some((l) => l.cells.every((v) => v.prior > 0))
  const now = s.now()
  const next = o.intelligence && !pilot ? shadowModel(s, b.id) : undefined
  const smart = o.intelligence
    ? {
        config: o.intelligence,
        early: model.valueModel?.early?.samples ?? 0,
        pilot,
        forecastSource: b.forecastSource,
        capacity: learningCapacity(p, undefined, undefined, transfer),
        catalog: knowledgeCatalog(s, b),
        contextual: rows.filter(
          (d) =>
            d.eval.adaptiveLearning?.probe &&
            ['contextual', 'joint'].includes(d.eval.adaptiveLearning.sampler ?? ''),
        ).length,
        probes: rows.filter((d) => d.eval.adaptiveLearning?.probe).length,
        offline: Object.values((pilot ? model : next)?.valueModel?.strata ?? {}).map((l) => ({
          actions: l.candidates,
          results: l.offline,
          passed: l.passed,
          reasons: l.reasons,
        })),
      }
    : undefined
  const canProbe = smart ? smart.capacity.activePercent > 0 : !plan?.scarce || transfer
  const checks: { name: string; ok: boolean; stage: '入组' | '学习' | '验证'; detail: string }[] = []
  function add(name: string, ok: boolean, stage: '入组' | '学习' | '验证', detail: string) {
    checks.push({ name, ok, stage, detail })
  }
  add(
    '入组时间',
    !b.paused && b.start <= now && now < b.end,
    '入组',
    b.paused ? '已暂停' : now >= b.end ? '已到截止时间' : '入组窗口开放',
  )
  add(
    '单价',
    !net || hasPrices(p),
    '入组',
    !net ? '当前为转化目标' : hasPrices(p) ? '发送与 AI 成本均已确认' : '需明确发送和 AI 单价，免费填 0',
  )
  if (o.intelligence?.program?.adaptive) {
    const m = manualLock(s, b)
    if (test && project) {
      const raw = s.get('meta', b.id, 'flow-check41')
      const scan = raw && JSON.parse(raw)
      add(
        '画布核验',
        verifiedFlow41(s, b),
        '入组',
        scan
          ? '已扫描 ' + scan.scanned + ' 个流程，匹配 ' + scan.matched + ' 个'
          : '等待后台核验本轮流程',
      )
    }
    add(
      '逐人策略',
      !!m?.locked,
      '入组',
      m?.locked ? '已锁定 ' + m.count + ' 人' : '请导入并核对本轮人工策略',
    )
  }
  if (test) {
    add(
      '触达入口',
      pipeline,
      '入组',
      project
        ? '可用画像 ' +
            project.fresh +
            ' / ' +
            project.allowed +
            '，回写' +
            (project.receiver ? '已开启' : '未开启')
        : '检查测试网关与鉴权',
    )
    add(
      '执行映射',
      !!mapping?.version,
      '入组',
      mapping?.version ? '已绑定独立流程' : '需配置 HERMES_EXECUTION_MAP',
    )
    add('反馈鉴权', feedbackConfigured(), '入组', '使用独立 FEEDBACK_TOKEN')
    if (project)
      add('反馈任务', !project.tasks?.some((t) => t.alert), '入组', '检查画像、登录、支付及消息回执任务')
    if (o.intelligence?.program) {
      const cycle = cycleState(s, b)
      add(
        '学习任务',
        !!cycle && !cycle.error && !cycle.pending && cycle.next + 60000 > now,
        '入组',
        cycle?.error ?? (cycle ? '检查最近执行与待补偿批次' : '请启动后台学习任务'),
      )
    }
    if (o.intelligence?.program?.autopilot) {
      const permit = permit42(s, b)
      add(
        '常驻进程',
        permit.online,
        '入组',
        permit.online
          ? '近两分钟有心跳'
          : o.intelligence.program.autopilot.journey?.sequence
            ? '请启动 V4.4 常驻学习任务'
            : o.intelligence.program.autopilot.journey
              ? '请启动 V4.3 常驻学习任务'
              : '请启动 V4.2 常驻学习任务',
      )
      add(
        '执行授权',
        permit.active,
        '入组',
        permit.active
          ? '本轮已授权且画布运行中'
          : permit.state === 'armed'
            ? '等待 Hermes 排期'
            : '需核准本轮策略、画布和白名单后启动',
      )
    }
    add('风险授权', a.riskAccepted, '入组', a.riskAccepted ? '已确认限额' : '需确认各项限额与风险估值')
    add(
      '安全信号',
      risk.fresh,
      '入组',
      risk.fresh ? '反馈水位有效' : '等待投诉与退订完整水位，最长间隔 30 分钟',
    )
  }
  add(
    '在途风险',
    !risk.stop && risk.remaining > 0,
    '入组',
    risk.stop ??
      (b.paused || now >= b.end
        ? '当前轮次已停止入组'
        : risk.remaining
          ? '尚可入组 ' + risk.remaining + ' 人'
          : '等待完整结算后释放额度'),
  )
  add(
    '历史来源',
    proofs,
    '入组',
    proofs ? '已锁定 ' + (b.knowledge?.length ?? 0) + ' 份同项目先验' : '历史数据有修订，需重新建轮',
  )
  if (pilot)
    add(
      '探索条件',
      canProbe,
      '学习',
      smart
        ? smart.capacity.reason
        : plan?.scarce
          ? transfer
            ? '只允许有限探测'
            : '预计样本不足，沿用人工策略'
          : '按每层实际成熟样本校验',
    )
  add(
    '执行回执',
    ready,
    '验证',
    '核实触达 ' +
      (report.reconciliation?.confirmed ?? 0) +
      ' / ' +
      (report.reconciliation?.expected ?? 0) +
      '，需完整水位及静默核验',
  )
  add('转化观察', complete, '验证', report.ready + ' / ' + report.assigned + ' 人观察完成')
  if (net)
    add(
      '财务核验',
      finance.status === 'ready',
      '验证',
      finance.summary.settled + ' / ' + finance.summary.assigned + ' 人核齐，含零订单、退款和成本',
    )
  if (pilot)
    add(
      '本地验证',
      !learning.blocked && learning.layers.some((l) => l.passed),
      '学习',
      '仅计本轮 ' + learning.training + ' 条成熟探测，历史样本不计入',
    )
  const intake = checks.filter((c) => c.stage === '入组').every((c) => c.ok)
  const reconciled = checks.filter((c) => c.stage === '验证').every((c) => c.ok)
  const commercial = !!(
    report.final &&
    q.status === 'positive' &&
    q.statistics?.status === 'positive' &&
    reconciled &&
    !b.paused &&
    risk.fresh &&
    !risk.stop &&
    !b.demoExperiment
  )
  return {
    smart,
    test,
    checks,
    intake,
    reconciled,
    commercial,
    capacity,
    plan,
    risk,
    layers,
    sources: b.knowledge ?? [],
    parallel: parallelReport(s, b),
    borrowed: rows.filter((d) => d.eval.adaptiveLearning?.borrowed && d.eval.adaptiveLearning.probe)
      .length,
    minWaitHours: p.hours + Math.max(e.confirmation!.refundHours, project ? 168 : 0),
    remainingHours: Math.max(0, Math.ceil((b.end - now) / hour)),
    learningEligible: pilot && intake && !learning.blocked && canProbe,
  }
}
export type Readiness = ReturnType<typeof businessReadiness>
