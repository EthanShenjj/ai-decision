import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowUpRight, Download, FlaskConical, Plus } from 'lucide-react'
import { algos, experimentArms as labels, format, money, percent, type Binding } from '@/lib/domain'
import type { Arm, Contrast, ExperimentReport } from '@/lib/experiment-report'
import type { HistoryResult } from '@/lib/hermes-history'
import { colors, count, csv, download, Select, Table, Tag, type Props } from './ui'
import { HistoricalCheck, HermesValidation, validationRows } from './hermes-validation'
import { Supply42 } from './autopilot42'
import { CenterPanel, Plan40, CommercialExercise, commercialRows } from './commercial'
import { IntelligenceExercise, IntelligencePanel, LearningPlan, intelligenceRows } from './intelligence'
import { AutonomyPanel, autonomyRows, Capacity, AutonomyExercise } from './autonomy'
import { ReleaseExercise, ReleasePanel, releaseRows, Supply } from './optimization'
import { LearningView, learningRows } from './adaptive-learning'
import { ConfirmationView, confirmationRows } from './confirmation'
import { ImpactSummary, impactRows } from './experiment-impact'
import { ConversionUpliftStatus, UpliftCounts } from './conversion-uplift'
import './experiments.css'

type ExperimentProps = Props & {
  newExperiment: () => void
  openCandidate: (p: Binding['config']) => void
  newCoffeebar: () => void
  demoExperiment: (confirmation?: boolean, learning?: boolean) => Promise<void>
  busy: boolean
}
const palette = { ai: colors[0], manual: colors[1], holdout: colors[2] }
const descriptions = {
  ai: '让模型为用户选择路径',
  manual: '按预设优先级执行固定策略',
  holdout: '不发送消息，观察自然表现',
}
const pair = (c: Contrast) => labels[c.left] + ' − ' + labels[c.right]
const metric = (net: boolean) => (net ? '人均净收益' : '转化率')
const signed = (value: number, net: boolean) => {
  const sign = value > 0 ? '+' : value < 0 ? '−' : ''
  return sign + (net ? money(Math.abs(value)) : (Math.abs(value) * 100).toFixed(2) + ' 个百分点')
}
function priority(b: Binding) {
  const { experiment, actions } = b.config
  return experiment!.priority.map((id) => actions.find((a) => a.id === id)?.name ?? id).join(' → ')
}

function conclusion(ci: Contrast['interval'], final: boolean, warning: boolean) {
  if (warning) return '分组比例异常，需复核'
  if (!ci) return '样本或变异不足，暂无区间'
  if (!final) return '阶段估计'
  if (!ci.significant) return '差异未达显著'
  return ci.low > 0 ? '显著增加' : '显著减少'
}

function pauseComparison(cohort: Pick<ExperimentReport, 'impact'>, verified: boolean) {
  return cohort.impact.status === 'blocked' || (verified && cohort.impact.status === 'pending')
}

function exportReport(b: Binding, report: ExperimentReport, { now, env }: Props['s']) {
  const net = report.primary === 'netCents'
  const unit = net ? '分/人' : '比例'
  const cohorts: [string, NonNullable<ExperimentReport['mature']> | ExperimentReport][] = [
    ['全部入组', report],
  ]
  if (report.mature)
    cohorts.push(['观察期已满 · 入组截至 ' + format(report.mature.through), report.mature])
  const rows = [
    [
      '策略',
      '轮次',
      '版本',
      '绑定 ID',
      '目标事件',
      '统一窗口（小时）',
      '主指标',
      '人工策略顺序',
      '数据时间（北京时间）',
      '环境',
      '数据来源',
      '阶段',
    ],
    [
      b.config.name,
      b.config.run,
      b.version,
      b.id,
      b.config.event,
      b.config.hours,
      b.config.experiment?.confirmation?.mode === 'commercial' ? '分层后人均净收益' : metric(net),
      priority(b),
      format(report.confirmation?.asOf ?? now),
      env === 'simulation' ? '模拟数据' : '联调环境',
      b.demoExperiment ? '合成示例' : b.config.source,
      report.confirmation?.label ?? (report.final ? '已结算' : '阶段性数据'),
    ],
    ...validationRows(b.config.experiment!, report),
    ...(report.center ? commercialRows(report.center) : []),
    ...(report.autonomy ? autonomyRows(report.autonomy) : []),
    ...(report.autonomy ? intelligenceRows(report.autonomy) : []),
    ...(b.config.experiment?.optimization ? releaseRows(b, report) : []),
    ...(report.adaptiveLearning ? learningRows(report.adaptiveLearning) : []),
    ...(report.confirmation
      ? confirmationRows(b.config.experiment!, cohorts)
      : impactRows(b.config.experiment!, cohorts)),
    [],
    [
      '统计范围',
      '实验组',
      '计划占比',
      '入组人数',
      '已结算',
      '观察中',
      '待补覆盖',
      '待补金额',
      '待核成本',
      '选择不触达',
      '回写拒绝',
      '回写待核对',
      '发送失败或拦截',
      '已结算转化人数',
      '整组转化率',
      ...(net
        ? ['已结算实收（分）', '已结算成本（分）', '已结算净收益（分）', '整组人均净收益（分）']
        : []),
    ],
    ...cohorts.flatMap(([label, cohort]) =>
      cohort.arms.map((a) => [
        label,
        labels[a.arm],
        b.config.experiment![a.arm] / 100,
        a.assigned,
        a.ready,
        a.observing,
        a.missingCoverage,
        a.missingAmount,
        a.pendingCost,
        a.noAction,
        a.rejected,
        a.uncertain,
        a.failed,
        a.converted,
        a.conversion,
        ...(net ? [a.revenueCents, a.costCents, a.netCents, a.perUserCents] : []),
      ]),
    ),
    [],
    [
      '统计范围',
      '比较',
      '差值单位',
      '绝对增量',
      '相对增幅',
      net ? '按左组人数折算的净增收益（分）' : '按左组人数折算的净增转化人数',
      '分组比例检验 p 值',
      '分组比例告警',
      '95% 同时区间下限',
      '95% 同时区间上限',
      '校正后 p 值',
    ],
    ...cohorts.flatMap(([label, cohort]) =>
      pauseComparison(cohort, !!b.config.experiment?.verification)
        ? [[label, '暂停比较', cohort.impact.label]]
        : cohort.comparisons.map((c) => [
            label,
            pair(c),
            unit,
            c.delta,
            c.relative,
            c.delta == null ? null : c.delta * cohort.arms.find((a) => a.arm === c.left)!.assigned,
            cohort.allocationP,
            cohort.allocationWarning ? '需复核' : cohort.allocationP == null ? '样本不足' : '未触发',
            c.interval?.low,
            c.interval?.high,
            c.interval?.adjustedP,
          ]),
    ),
  ]
  download('增量效果报告-' + b.config.run, csv(rows))
}

function Comparisons({ report, ready }: { report: ExperimentReport; ready: boolean }) {
  const net = report.primary === 'netCents'
  const { mature } = report
  if (pauseComparison(mature ?? report, !!report.reconciliation)) return null
  const { comparisons, allocationWarning } = mature ?? report
  const warning = allocationWarning || report.allocationWarning
  const limit = Math.max(
    ...comparisons.flatMap((c) => [
      Math.abs(c.interval?.low ?? 0),
      Math.abs(c.interval?.high ?? 0),
      Math.abs(c.delta ?? 0),
    ]),
  )
  const position = (v: number) => 50 + (limit ? 48 * (v / limit) : 0) + '%'
  return (
    <section className="stack">
      <div className="between">
        <h2>
          {mature && '阶段比较 · '}
          {metric(net)}增量
        </h2>
        <small>左组减右组 · 线段为 95% 同时置信区间</small>
      </div>
      {warning && (
        <p role="alert">
          {report.allocationWarning ? '全部用户' : '观察期已满用户'}
          的三组人数明显偏离计划比例。请核对分组前的人群筛选、重复分流和回传缺失，复核前不建议据此放量。
        </p>
      )}
      {mature && (
        <div className="exp-interim">
          <p>
            仅比较截至 {format(mature.through)}（北京时间）入组、观察期已满的 {count(mature.assigned)}{' '}
            人，已结算 {count(mature.ready)} 人。上方分组表现仍含观察中的用户。
          </p>
          <small>
            {mature.arms.map((a) => labels[a.arm] + ' ' + count(a.assigned) + ' 人').join(' · ')}
            。阶段结果仅供监测。
          </small>
        </div>
      )}
      <div>
        {comparisons.map((c) => {
          const ci = c.interval
          const n = (mature ?? report).arms.find((a) => a.arm === c.left)!.assigned
          return (
            <div className="exp-contrast" key={pair(c)}>
              <div>
                <b>{pair(c)}</b>
                <small>{c.left === 'ai' && c.right === 'manual' ? '主比较' : '相对自然表现'}</small>
              </div>
              <div>
                <b>{c.delta == null ? '暂无数据' : signed(c.delta, net)}</b>
                <small>
                  {c.relative == null ? '相对增幅不可用' : '相对增幅 ' + percent(c.relative)}
                </small>
                {c.delta != null && (
                  <small>折算净增 {net ? money(c.delta * n) : (c.delta * n).toFixed(1) + ' 人'}</small>
                )}
              </div>
              <div className="exp-axis" aria-hidden="true">
                {ci && <i style={{ left: position(ci.low), right: position(-ci.high) }} />}
                {c.delta != null && <span style={{ left: position(c.delta) }} />}
              </div>
              <div>
                {ci ? (
                  <>
                    <b>{conclusion(ci, ready, warning)}</b>
                    <small>
                      {signed(ci.low, net)} 至 {signed(ci.high, net)}
                    </small>
                  </>
                ) : (
                  <small>
                    {c.delta == null ? '需两组均有入组且完成结算' : conclusion(ci, ready, warning)}
                  </small>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <details>
        <summary>如何解读增量与区间</summary>
        <p>
          各组期望人数均达到 5 人时，用卡方检验核对实际分组与计划比例。p 值小于 0.001
          时提示复核。该检查不用于判断业务效果。
        </p>
        <p>
          主比较衡量 AI
          替代人工策略的增量。两组各自减去不触达组，可估计相对自然表现的增量。相对增幅为差值除以右组指标，右组指标非正时不计算。
          折算净增为两组指标差值乘左组入组人数，是估计值。
        </p>
        <p>
          三次比较使用 Welch 检验与 Bonferroni 校正。每组至少 30 人、至少 5 人
          {net ? '付款' : '转化且至少 5 人未转化'}
          且组内有变异，才估计区间。区间图中线表示零，右侧表示增加，左侧表示减少。实验结束前反复查看的结果仅供监测。
        </p>
      </details>
    </section>
  )
}

function Outcomes({ b, go, report }: Pick<Props, 'b' | 'go'> & { report: ExperimentReport }) {
  const net = report.primary === 'netCents'
  const complete = report.ready === report.assigned
  const groups = report.arms
  return (
    <section className="stack">
      <div className="between">
        <h2>分组表现</h2>
        <button className="text" onClick={() => go(4)}>
          事件反馈
          <ArrowUpRight />
        </button>
      </div>
      <div className="exp-share" aria-hidden="true">
        {groups.map((a) => (
          <span
            key={a.arm}
            style={{ background: palette[a.arm], width: percent(a.assigned / report.assigned) }}
          />
        ))}
      </div>
      <Table
        heads={[
          '实验组',
          '入组人数',
          '实际 / 计划占比',
          '已结算',
          '转化人数',
          '转化率',
          ...(net ? ['实收', '成本', '净收益', '人均净收益'] : []),
        ]}
      >
        {groups.map((a) => (
          <tr key={a.arm}>
            <td>
              <button className="text" onClick={() => go(3, { arm: a.arm })}>
                <i className="exp-dot" style={{ background: palette[a.arm] }} />
                {labels[a.arm]}
                <ArrowUpRight />
              </button>
            </td>
            <td>{count(a.assigned)}</td>
            <td>
              {percent(a.assigned / report.assigned)} / {b.config.experiment![a.arm]}%
            </td>
            <td>{count(a.ready)}</td>
            <td>{a.ready ? count(a.converted) : '—'}</td>
            <td>{percent(a.conversion)}</td>
            {net && (
              <>
                <td>{a.ready ? money(a.revenueCents) : '—'}</td>
                <td>{a.ready ? money(a.costCents) : '—'}</td>
                <td>{a.ready ? money(a.netCents) : '—'}</td>
                <td>{money(a.perUserCents)}</td>
              </>
            )}
          </tr>
        ))}
      </Table>
      <small>
        按首次入组统计，保留未发送、发送失败及未转化用户。
        {!complete && '转化人数与金额合计仅含已结算用户，整组完成结算后才计算比率与人均值。'}
        点击组名可查看决策记录。
      </small>
      {!complete && (
        <>
          <h3>待结算原因</h3>
          <Table heads={['实验组', '观察中', '待补事件覆盖', '待补金额', '待核成本']}>
            {groups.map((a) => (
              <tr key={a.arm}>
                <td>{labels[a.arm]}</td>
                <td>{count(a.observing)}</td>
                <td>{count(a.missingCoverage)}</td>
                <td>{count(a.missingAmount)}</td>
                <td>{count(a.pendingCost)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      <details>
        <summary>查看路径与执行情况</summary>
        <Table
          heads={[
            '实验组',
            ...b.config.actions.map((a) => a.name + ' · ' + a.id),
            '回写拒绝',
            '回写待核对',
            '发送失败或拦截',
          ]}
        >
          {groups.map((a) => (
            <tr key={a.arm}>
              <td>{labels[a.arm]}</td>
              {b.config.actions.map((path) => (
                <td key={path.id}>{count(a.actions[path.id] ?? 0)}</td>
              ))}
              <td>{count(a.rejected)}</td>
              <td>{count(a.uncertain)}</td>
              <td>{count(a.failed)}</td>
            </tr>
          ))}
        </Table>
        <p>路径列统计决策时的选择，回写和执行情况另计。AI 或人工策略选择不触达的用户仍属于原组。</p>
      </details>
    </section>
  )
}

function Report({
  openCandidate,
  b,
  select,
  s,
  go,
  post,
  report,
}: Pick<Props, 'b' | 's' | 'go' | 'post' | 'select'> & {
  report: ExperimentReport
  openCandidate: ExperimentProps['openCandidate']
}) {
  const p = b.config
  const cfg = p.experiment!
  const ready =
    (!cfg.confirmation || cfg.confirmation.mode === 'conversion') &&
    report.final &&
    (!cfg.verification || (!!report.validation && report.validation.status !== 'blocked'))
  const net = report.primary === 'netCents'
  const closed = b.end <= s.now
  const main = report.comparisons[0]
  const paused = pauseComparison(report, !!cfg.verification)
  const [syncing, setSyncing] = useState(false)
  const project = report.project
  const stats = s.models.at(-1)?.coldStart
  const guard = !cfg.uplift && cfg.coldStart
  const modes = s.decisions.flatMap((d) => d.eval.coldStart ?? [])
  const protectedCount = modes.filter((v) => v.mode === 'baseline').length
  const exploring = modes.filter((v) => v.mode === 'explore').length
  const adaptive = modes.flatMap((v) => v.adaptive ?? [])
  const average = (select: (v: (typeof adaptive)[number]) => number) =>
    adaptive.length ? percent(adaptive.reduce((sum, v) => sum + select(v), 0) / adaptive.length) : '—'
  return (
    <>
      <section className="stack">
        <div className="between">
          <div className="row">
            <h2>增量效果报告</h2>
            <Tag
              tone={
                report.final && (!report.confirmation || report.confirmation.finance.status === 'ready')
                  ? 'green'
                  : 'orange'
              }
            >
              {report.final
                ? report.confirmation
                  ? report.primary === 'stratifiedNetCents'
                    ? '财务已结算'
                    : '转化已结算'
                  : '已结算'
                : closed
                  ? '入组已结束'
                  : b.paused
                    ? '已暂停入组'
                    : project && !project.receiver && !report.assigned
                      ? '等待接入'
                      : '入组中'}
            </Tag>
            {b.demoExperiment && <Tag>合成示例</Tag>}
          </div>
          <button onClick={() => exportReport(b, report, s)}>
            <Download />
            导出报告
          </button>
        </div>
        <p>
          目标事件 {p.event} · 入组后 {p.hours} 小时 · 主指标为
          {cfg.confirmation?.mode === 'commercial' ? '分层后人均净收益差' : metric(net)}
          {!ready && !cfg.confirmation && ' · 阶段性数据，仅供监测'}
        </p>
        {net && <small>净收益仅扣除已配置或已回传的成本。未提供的成本不会计入。</small>}
        {report.center && (
          <CenterPanel
            data={report.center}
            b={b}
            post={post}
            key={b.id}
            open={async (version) => {
              const policy = await post<Binding['config']>(
                'experiments/' + b.id + '/candidate',
                { version },
                '',
                false,
              )
              if (policy) openCandidate(policy)
            }}
          />
        )}
        {report.autonomy && (
          <AutonomyPanel view={report.autonomy} b={b} openCandidate={openCandidate} post={post} />
        )}
        {report.autonomy?.smart && <IntelligencePanel view={report.autonomy} />}
        {cfg.optimization && report.confirmation && (
          <ReleasePanel key={b.id} b={b} post={post} select={select} report={report} />
        )}
        {report.adaptiveLearning && <LearningView r={report.adaptiveLearning} p={p} />}
        {report.confirmation ? (
          <ConfirmationView report={report} config={cfg} />
        ) : (
          <ImpactSummary report={report} config={cfg} />
        )}
        {project && (
          <div className="exp-guard stack">
            <div className="between">
              <div className="row">
                <strong>
                  TA 1772 ·{' '}
                  {cfg.uplift || cfg.economics
                    ? cfg.verification
                      ? '特征、执行回执、登录与支付'
                      : '特征、登录与支付'
                    : cfg.verification
                      ? '特征、执行回执与登录反馈'
                      : '特征与登录反馈'}
                </strong>
                <Tag>{project.receiver ? '本服务已配置回写' : '本服务未开启回写'}</Tag>
              </div>
              <button
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true)
                  try {
                    await post('experiments/' + b.id + '/sync', {})
                  } finally {
                    setSyncing(false)
                  }
                }}
              >
                {syncing
                  ? '正在同步…'
                  : cfg.uplift || cfg.economics
                    ? cfg.verification
                      ? '同步特征、回执、登录与支付'
                      : '同步特征、登录与支付'
                    : cfg.verification
                      ? '同步特征、回执与登录'
                      : '同步特征与反馈'}
              </button>
            </div>
            <p>
              白名单快照 {project.fresh} / {project.allowed} 人　近 30 天有登录 {project.active} 人
            </p>
            <small>
              最早有效快照 {format(project.oldest)}　上次登录检查 {format(project.loginChecked)}
              （北京时间）
            </small>
            {!project.configured && (
              <p role="alert">
                请核对 1772 专用入口白名单与轮次 {p.run}，并确保 Hermes 直接进入决策节点。
              </p>
            )}
            {project.feedbackConfigured === false && (
              <small>
                消息回执和财务账单入口未就绪，请在服务端配置独立的 FEEDBACK_TOKEN。配置前仅可预检。
              </small>
            )}
            {project.execution && (
              <small>
                {project.execution.error
                  ? '本轮尚未绑定可用的 Hermes 邮件节点，请在服务端核对 HERMES_EXECUTION_MAP。'
                  : '本轮 Hermes 流程 ' +
                    project.execution.version +
                    '，配置了 ' +
                    project.execution.nodes +
                    ' 个发送节点。'}
              </small>
            )}
            {project.tasks?.map((t) => (
              <small key={t.task} role={t.alert ? 'alert' : undefined}>
                {
                  { hermes: 'Hermes 回执', profiles: '用户画像', payments: '支付', logins: '登录' }[
                    t.task
                  ]
                }{' '}
                ·{' '}
                {
                  { waiting: '等待', running: '同步中', ok: '正常', failed: '失败', stale: '缺少心跳' }[
                    t.status
                  ]
                }{' '}
                · 上次成功 {format(t.lastSuccess)} {t.error}
              </small>
            ))}
            {project.failure && (
              <p role="alert">
                最近同步未完成 · {project.failure}。请检查白名单及 ae-cli。未完成的窗口不会按零转化结算。
              </p>
            )}
            <small>
              特征快照有效期 1 小时。同步仅查询{cfg.verification ? ' TA 和 Hermes' : ' TA'}{' '}
              并更新本地数据，不发送消息。三组全部入组用户均回查 72 小时登录。
              {(cfg.uplift || cfg.economics) &&
                '支付独立于登录，汇总同一窗口内按订单去重的人民币实付金额。'}
            </small>
          </div>
        )}
        {cfg.verification && (
          <HermesValidation config={cfg} report={report} simulation={s.env === 'simulation'} go={go} />
        )}
        {cfg.uplift && !cfg.adaptiveLearning && <ConversionUpliftStatus p={p} s={s} />}
        {guard && (
          <div className="exp-guard stack">
            <div className="between">
              <strong>AI 组冷启动保护 · {guard.adaptive ? '自适应' : '固定比例'}</strong>
              <Tag>
                {(stats?.samples ?? 0) >= guard.minSamples && stats?.converted
                  ? guard.adaptive
                    ? '按置信度逐步接管'
                    : p.algorithm === 'contextual'
                      ? '有画像时按模型选路'
                      : '模型选路'
                  : '保护中'}
              </Tag>
            </div>
            <label>
              有效反馈 {count(stats?.samples ?? 0)} / {count(guard.minSamples)} 人　转化{' '}
              {count(stats?.converted ?? 0)} 人
              <progress value={Math.min(stats?.samples ?? 0, guard.minSamples)} max={guard.minSamples} />
            </label>
            <p>
              沿用人工 {count(protectedCount)} 人　探索 {count(exploring)} 人　模型选路{' '}
              {count(modes.length - protectedCount - exploring)} 人
            </p>
            {guard.adaptive && (
              <dl className="exp-adaptive">
                {p.algorithm === 'contextual' && (
                  <div>
                    <dt>平均画像完整度</dt>
                    <dd>{average((v) => v.coverage)}</dd>
                  </div>
                )}
                <div>
                  <dt>平均决策置信度</dt>
                  <dd>{average((v) => v.confidence)}</dd>
                </div>
                <div>
                  <dt>平均模型接管概率</dt>
                  <dd>{average((v) => v.releasePercent / 100)}</dd>
                </div>
                <div>
                  <dt>平均探索概率</dt>
                  <dd>{average((v) => ((1 - v.releasePercent / 100) * v.explorePercent) / 100)}</dd>
                </div>
              </dl>
            )}
            <small>
              {guard.adaptive ? (
                <>
                  保护期探索上限 {guard.explorePercent}%。
                  {p.algorithm === 'contextual' && '缺少可用画像时沿用人工策略。'}
                  达到样本门槛且至少有一次转化后，按置信度逐步交由模型选路。均值按 AI
                  组入组时的决策计算，探索概率已计入模型接管的影响。
                </>
              ) : (
                <>
                  保护期内约 {guard.explorePercent}% 探索其他路径。达到门槛且至少有一次转化后放开。
                  {p.algorithm === 'contextual' && '缺少画像时继续保护。'}
                </>
              )}
              以上用户均保留在 AI 组。
            </small>
          </div>
        )}
        <details>
          <summary>实验设置与统计口径</summary>
          <p>
            入组时间为 {format(b.start)} 至 {format(b.end)}（北京时间）。同一轮次内按用户固定随机分组。
          </p>
          <p>
            AI 组 {cfg.ai}% 使用 {algos[p.algorithm]}。人工策略组 {cfg.manual}% 按 {priority(b)}{' '}
            的顺序匹配可用路径。不触达组 {cfg.holdout}% 始终不发送。
          </p>
          <p>
            三组均从入组时刻起观察，窗口结束时刻不计入。按用户和目标事件汇总窗口内的原始事件，不依赖触达归因。迟到数据会更新结果。
          </p>
          {net ? (
            <p>
              付款金额大于零计为转化。净收益按订单全额扣除渠道费、补贴及已对账的退款、履约和其他成本，人均值以全部入组用户为分母。
            </p>
          ) : (
            <p>窗口内至少一次目标事件计为转化。每人只计一次，分母为本组全部入组用户。</p>
          )}
        </details>
      </section>
      {!report.assigned ? (
        <section className="stack exp-start">
          <h2>暂无入组用户</h2>
          <p>
            计划分配 {cfg.ai}% 到 AI 组、{cfg.manual}% 到人工策略组、{cfg.holdout}% 到不触达组。
            {closed
              ? '本轮入组已结束。'
              : b.paused
                ? '请先在决策策略中恢复入组。'
                : '完成接入后，首次符合条件的决策将自动入组。'}
          </p>
          <div className="row">
            {closed || b.paused ? (
              <button onClick={() => go(1)}>决策策略</button>
            ) : (
              <>
                <button onClick={() => go(5)}>接入配置</button>
                <button onClick={() => go(2)}>决策调试</button>
              </>
            )}
          </div>
        </section>
      ) : (
        <>
          <div className="exp-summary">
            <div>
              <span>入组用户</span>
              <strong>{count(report.assigned)}</strong>
              <small>三组总计</small>
            </div>
            <div>
              <span>{cfg.confirmation ? '转化已结算' : '已结算'}</span>
              <strong>{count(report.ready)}</strong>
              <small>占入组用户 {percent(report.ready / report.assigned)}</small>
            </div>
            <div>
              <span>AI 相对人工策略的{metric(net)}增量</span>
              <strong>{paused || main.delta == null ? '暂无数据' : signed(main.delta, net)}</strong>
              <small>
                {paused
                  ? report.impact.label
                  : main.delta == null
                    ? report.mature
                      ? '已满观察期的用户见下方阶段比较'
                      : '等待两组入组并完成结算'
                    : (main.relative == null ? '相对增幅不可用' : '相对增幅 ' + percent(main.relative)) +
                      ' · ' +
                      conclusion(
                        main.interval,
                        ready,
                        report.allocationWarning || !!report.mature?.allocationWarning,
                      )}
              </small>
            </div>
          </div>
          <Outcomes b={b} go={go} report={report} />
          <Comparisons report={report} ready={ready} />
        </>
      )}
    </>
  )
}

export default function Experiments({
  b,
  s,
  post,
  select,
  busy,
  go,
  newExperiment,
  newCoffeebar,
  openCandidate,
  demoExperiment,
}: ExperimentProps) {
  const experiments = s.bindings.filter((v) => v.config.experiment).reverse()
  const id = b?.config.experiment ? b.id : experiments[0]?.id
  const [snapshot, setSnapshot] = useState<{ state: Props['s']; report?: ExperimentReport }>()
  const [running, setRunning] = useState(false)
  type Source = 'demo' | 'reference'
  const [checking, check] = useState<Source | 'history'>()
  type ReplayResult = Awaited<ReturnType<typeof import('@/lib/coffeebar-replay').referenceReplay1772>>
  type Replay = ReplayResult & { source: Source; binding?: string }
  const [result, show] = useState<Replay | (HistoryResult & { source: 'history' })>()
  async function verify(source: Source | 'history') {
    check(source)
    show(undefined)
    try {
      if (source === 'history') {
        const history = await post<HistoryResult>('experiments/1772/history', {}, '', false)
        if (history) show({ ...history, source })
      } else {
        const policy = experiments.find((v) => v.id === id)?.config
        const cfg = policy?.experiment
        const replay = await post<ReplayResult>(
          'experiments/1772/replay',
          {
            source,
            ...(cfg?.verification && { verified: true }),
            ...(cfg?.confirmation && { confirmation: true }),
            ...(cfg?.adaptiveLearning && { learning: true }),
            ...(cfg?.optimization && { optimization: true }),
            ...(cfg?.optimization?.autonomy && { autonomy: true }),
            ...(cfg?.optimization?.intelligence && { intelligence: true }),
            ...(cfg?.optimization?.intelligence?.program && {
              commercial: true,
              v41: cfg.optimization.intelligence.program.adaptive,
              v42: !!cfg.optimization.intelligence.program.autopilot,
              v44: !!cfg.optimization.intelligence.program.autopilot?.journey?.sequence,
              v43: !!cfg.optimization.intelligence.program.autopilot?.journey,
            }),
            ...(policy?.id === 'coffeebar_0682' && cfg?.uplift && { uplift: true }),
          },
          '',
          false,
        )
        if (replay) show({ ...replay, source, binding: id })
      }
    } finally {
      check(undefined)
    }
  }
  const replay = result?.source === 'history' || result?.binding !== id ? undefined : result
  const replaySummary = replay && (
    <section className="exp-guard stack">
      <div className="between">
        <strong>1772 · {replay.source === 'demo' ? '演示白名单' : '匿名沉默用户'}回放（未触达）</strong>
        <button onClick={() => show(undefined)}>收起</button>
      </div>
      <p>
        {format(replay.start)} 至 {format(replay.end)}　{count(replay.ready)} 人完成历史观察，
        {count(replay.hits)} 人登录（{percent(replay.hits / replay.ready)}）。
      </p>
      <p>{replay.arms.map((g) => labels[g.arm] + ' ' + count(g.assigned) + ' 人').join('　')}</p>
      {replay.payment && (
        <p>
          历史全体支付 {count(replay.payment.payers)} 人，{count(replay.payment.orders)}{' '}
          笔订单，退款前实付 {money(replay.payment.revenueCents)}。未按实验组归因，无法据此计算增量收入或
          ROI。
        </p>
      )}
      {replay.expected != null && replay.missingExecution != null && replay.noAction != null && (
        <div className="exp-interim">
          <strong>
            {replay.sequence44
              ? 'V4.4'
              : replay.journey43
                ? 'V4.3'
                : replay.autopilot42
                  ? 'V4.2'
                  : replay.adaptive41
                    ? 'V4.1'
                    : replay.commercial
                      ? 'V4.0'
                      : replay.intelligence
                        ? 'V3.9'
                        : replay.capacity
                          ? 'V3.8'
                          : replay.supply
                            ? 'V3.7'
                            : 'learning' in replay && replay.learning
                              ? 'V3.6'
                              : 'confirmation' in replay && replay.confirmation
                                ? 'V3.5'
                                : replay.uplift
                                  ? 'V3.4'
                                  : 'V3.3'}{' '}
            回放 · {replay.validation?.label ?? '暂无法验证增量'}
          </strong>
          <p>
            计划不触达 {count(replay.noAction)} 人，预计应收回执 {count(replay.expected)} 条， 缺回执{' '}
            {count(replay.missingExecution)} 条。
          </p>
          <small>
            回放没有实际发送。缺少执行回执的触达决策不参与训练，本次用于训练的 AI 样本为{' '}
            {count(replay.training)} 条。登录仅反映历史表现。
          </small>
          {'confirmation' in replay && replay.confirmation && (
            <p>未接入本轮逐人账单。多转化人数、增量收入、净收益与增量 ROI 均无法估计。</p>
          )}
        </div>
      )}
      {'learning' in replay && replay.learning && (
        <>
          {replay.adaptive41 && (
            <p>
              逐人策略匹配 {count(replay.adaptive41.matched)}{' '}
              人。回放使用普通邮件模拟名单，未导入真实运营策略，不计入训练与商业增量。
            </p>
          )}
          {replay.slots42 && (
            <p>
              时段试排（北京时间） ·{' '}
              {replay.slots42
                .map((x) => String(x.hour).padStart(2, '0') + ':00 ' + count(x.planned) + ' 人')
                .join('，')}
              。按匿名样本均衡分配，未使用历史触达记录或转化标签，未实际发送。历史观察窗口保持不变。
            </p>
          )}
          {replay.sequence44 && (
            <p>
              最多触达 {replay.sequence44.maxSteps} 次。历史样本没有本轮逐条发送凭证，后续触达{' '}
              {replay.sequence44.followups} 次。
            </p>
          )}
          {replay.journey43 && (
            <p>
              模拟分配 {count(replay.journey43.planned)} 人，按假设的人工排期在 {replay.journey43.hour}{' '}
              时回调 {count(replay.journey43.queued)} 人，拦截重复路由{' '}
              {count(replay.journey43.duplicateBlocked)} 次。真实入组、发信和训练均为
              0，无法估计排期增量。
            </p>
          )}
          {replay.autopilot42 && <Supply42 v={replay.autopilot42} />}
          {!replay.autopilot42 && replay.businessPlan && (
            <Plan40 plan={replay.businessPlan} adaptive={!!replay.adaptive41} />
          )}
          {replay.intelligence && (
            <LearningPlan plan={replay.intelligence.plan} scenario={replay.intelligence.ifApproved} />
          )}
          {replay.supply && <Supply plan={replay.supply} />}
          {replay.capacity && <Capacity value={replay.capacity} />}
          <strong>净收益学习 · 保护状态</strong>
          <p>
            保护回退 {count(replay.learning.stages.protected)} 人，训练样本{' '}
            {count(replay.learning.training)} 条，影子评分 {count(replay.learning.shadow)} 人。
          </p>
          <small>{replay.learning.reason}</small>
          {replay.learning.plan && (
            <p>
              转化确认试算建议 AI / 人工 / 不触达 {replay.learning.plan.split.ai}% /{' '}
              {replay.learning.plan.split.manual}% / {replay.learning.plan.split.holdout}%，预计样本量{' '}
              {count(replay.learning.plan.currentTotal)} → {count(replay.learning.plan.total)}{' '}
              人。该建议未应用到本轮。
            </p>
          )}
        </>
      )}
      {replay.uplift ? (
        <>
          <strong>AI 组 · Uplift 模拟选路</strong>
          <UpliftCounts modes={replay.uplift} />
        </>
      ) : replay.previous ? (
        <Table heads={['AI 组策略', '沿用人工', '探索其他路径', '缺少画像']}>
          {[
            { label: 'V3.1 固定比例', data: replay.previous },
            { label: 'V3.2 自适应', data: replay },
          ].map(({ label, data }) => (
            <tr key={label}>
              <td>{label}</td>
              <td>{count(data.baseline)} 人</td>
              <td>{count(data.explore)} 人</td>
              <td>{count(data.missing)} 人</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p>
          AI 组沿用人工 {count(replay.baseline)} 人，探索 {count(replay.explore)} 人。
        </p>
      )}
      {replay.previous && replay.coverage != null && replay.planned != null && (
        <p>
          首批 AI 组平均画像完整度 {percent(replay.coverage)}，V3.2 的平均计划探索比例为{' '}
          {percent(replay.planned / 100)}。
        </p>
      )}
      {replay.followup && replay.previous?.followup && (
        <div className="stack exp-guard">
          <strong>首批结算后 · 另一批 {count(replay.followup.total)} 人的选路预检</strong>
          <p>
            在 {format(replay.followup.at)}，新一批 AI 组有 {count(replay.followup.ai)} 人。V3.1
            交由模型选路 {count(replay.previous.followup.released)} 人。V3.2 交由模型选路{' '}
            {count(replay.followup.released)} 人，沿用人工 {count(replay.followup.baseline)} 人，探索{' '}
            {count(replay.followup.explore)} 人。
          </p>
          <small>两批用户互不重叠。预检只使用首批回放训练的临时模型，没有第二批的转化结果。</small>
        </div>
      )}
      <small>
        {replay.expected == null && '仅 ' + count(replay.training) + ' 条 AI 样本用于回放训练。'}
        {replay.previous && '缺少画像人数包含在前两项中。'}
        {replay.source === 'demo'
          ? replay.payment
            ? '仅读取演示账号的历史登录和支付。'
            : '仅读取演示账号的历史登录。'
          : '按匿名汇总数据重建样本，筛选近 30 天有登录、近 7 个完整自然日及当天截至入组前未登录的用户。'}
        按 45% / 45% / 10%
        模板虚拟分组，假定三条路径都可选。没有实际干预，不能估计增量。结果不写入实验库。
      </small>
    </section>
  )
  const summary = (
    <>
      {result?.source === 'history' ? (
        <HistoricalCheck result={result} close={() => show(undefined)} />
      ) : (
        replaySummary
      )}
      {s.env === 'simulation' && process.env.NEXT_PUBLIC_NETLIFY_SIMULATION !== '1' && (
        <>
          <CommercialExercise post={post} autonomous journey sequence />
          <CommercialExercise post={post} autonomous journey />
          <CommercialExercise post={post} autonomous />
          <CommercialExercise post={post} adaptive />
          <CommercialExercise post={post} />
          <IntelligenceExercise post={post} />
          <AutonomyExercise post={post} />
          <ReleaseExercise post={post} />
        </>
      )}
    </>
  )
  const attempted = useRef<Props['s'] | null>(null)
  const load = useEffectEvent((id: string) =>
    post<ExperimentReport>('experiments/' + id + '/report', undefined, undefined, false),
  )
  const choose = useEffectEvent((id: string) => select(id))
  useEffect(() => {
    // Never override a version or environment change that is already pending.
    if (!id || id === s.id || busy || attempted.current === s) return
    attempted.current = s
    choose(id)
  }, [busy, id, s])
  useEffect(() => {
    if (!id || id !== s.id) return
    let active = true
    void load(id).then((report) => {
      if (active) setSnapshot({ state: s, report: report?.binding === id ? report : undefined })
    })
    return () => {
      active = false
    }
  }, [id, s])
  const actions = (
    <div className="row">
      {s.env === 'simulation' &&
        !experiments.some((v) => v.demoExperiment && !v.config.experiment?.confirmation) && (
          <button
            disabled={running}
            onClick={async () => {
              setRunning(true)
              try {
                await demoExperiment()
              } finally {
                setRunning(false)
              }
            }}
          >
            <FlaskConical />
            {running ? '正在生成…' : '运行示例实验'}
          </button>
        )}
      {s.env === 'simulation' &&
        !experiments.some(
          (v) =>
            v.demoExperiment &&
            v.config.experiment?.confirmation &&
            !v.config.experiment.adaptiveLearning,
        ) && (
          <button
            disabled={running}
            onClick={async () => {
              setRunning(true)
              try {
                await demoExperiment(true)
              } finally {
                setRunning(false)
              }
            }}
          >
            <FlaskConical />
            三组对账示例
          </button>
        )}
      {s.env === 'simulation' &&
        !experiments.some((v) => v.demoExperiment && v.config.experiment?.adaptiveLearning) && (
          <button
            disabled={running}
            onClick={async () => {
              setRunning(true)
              try {
                await demoExperiment(true, true)
              } finally {
                setRunning(false)
              }
            }}
          >
            <FlaskConical />
            影子学习示例
          </button>
        )}
      {s.env === 'test' && s.taProject === '1772' && (
        <>
          <button disabled={!!checking} onClick={() => verify('history')}>
            {checking === 'history' ? '正在核对历史回执…' : '核对 1772 历史回执'}
          </button>
          <button disabled={!!checking} onClick={() => verify('demo')}>
            {checking === 'demo' ? '正在核对 TA…' : '回放 1772 白名单'}
          </button>
          <button disabled={!!checking} onClick={() => verify('reference')}>
            {checking === 'reference' ? '正在回放…' : '回放匿名样本'}
          </button>
        </>
      )}
      <button onClick={newCoffeebar} disabled={running}>
        1772 召回模板
      </button>
      <button className="primary" onClick={newExperiment} disabled={running}>
        <Plus />
        新建实验
      </button>
    </div>
  )
  if (!id)
    return (
      <div className="experiments stack exp-start" inert={busy}>
        <h2>AI 比现有策略多带来多少转化或净收益？</h2>
        <p>
          将同一批用户随机分为三组，比较 AI
          与人工策略的表现，再用不触达组衡量自然转化。统一观察窗口后，自动生成增量效果报告。
        </p>
        <div className="exp-intro">
          {(['ai', 'manual', 'holdout'] as Arm[]).map((arm) => (
            <div key={arm}>
              <h3>
                <i className="exp-dot" style={{ background: palette[arm] }} />
                {labels[arm]}
              </h3>
              <p>{descriptions[arm]}</p>
            </div>
          ))}
        </div>
        {actions}
        {summary}
        {s.env === 'simulation' && <small>示例仅使用模拟数据，不会向用户发送消息。</small>}
      </div>
    )
  return (
    <div className="experiments stack" inert={busy}>
      <div className="between">
        <Select
          label="实验版本"
          value={id}
          options={Object.fromEntries(
            experiments.map((v) => [v.id, v.config.name + ' · V' + v.version + ' · ' + v.config.run]),
          )}
          onChange={select}
        />
        {actions}
      </div>
      {summary}
      {id !== s.id && !busy ? (
        <button onClick={() => select(id)}>加载实验版本</button>
      ) : snapshot?.state !== s ? (
        <div role="status" className="empty">
          正在读取实验…
        </div>
      ) : snapshot.report ? (
        <Report
          openCandidate={openCandidate}
          s={s}
          b={b}
          select={select}
          go={go}
          post={post}
          report={snapshot.report}
        />
      ) : (
        <div className="row" role="alert">
          报告读取失败，请重试。<button onClick={() => select(id)}>重新加载</button>
        </div>
      )}
    </div>
  )
}
