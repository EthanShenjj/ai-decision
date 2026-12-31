import { deliveryNames, format, type Experiment } from '@/lib/domain'
import { reconciliationState } from '@/lib/increment-validation'
import type { ExperimentReport } from '@/lib/experiment-report'
import type { HistoryResult } from '@/lib/hermes-history'
import { ExperimentPlan, planFor } from './experiment-editor'
import { count, Table, Tag, type Props } from './ui'

export function HistoricalCheck({ result, close }: { result: HistoryResult; close: () => void }) {
  const matched = result.rows.filter((r) => r.matched).length
  return (
    <section className="exp-guard stack">
      <div className="between">
        <strong>1772 · Hermes 历史回执核对</strong>
        <button onClick={close}>收起</button>
      </div>
      <p>
        0692 / 0693 的 {count(result.rows.length)} 条本地记录中，有 {count(matched)} 条与 Hermes
        执行结果匹配。 只读核对，未触发新发送。历史结果不计入本轮三组实验，也不能用于估算增量。
      </p>
      <small>核对时间 {format(result.checked)}（北京时间）</small>
      {!!result.rows.length && (
        <Table heads={['历史流程', '路径', '本地登记', 'Hermes 执行结果', '匹配情况', '72 小时内登录']}>
          {result.rows.map((r, i) => (
            <tr key={i}>
              <td>{r.flow}</td>
              <td>{r.action}</td>
              <td>{deliveryNames[r.recorded]}</td>
              <td>
                {r.delivery === 'unknown'
                  ? r.attempted
                    ? '已尝试，未确认成功'
                    : '未知'
                  : deliveryNames[r.delivery]}
              </td>
              <td>{r.matched ? '已匹配' : '未匹配'}</td>
              <td>{r.login == null ? '待确认' : r.login ? '是' : '否'}</td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  )
}

type Reconciliation = NonNullable<ExperimentReport['reconciliation']>
const issueNames: Record<string, string> = {
  missing: '逾期缺回执',
  write_failed: '回写异常',
  conflict: '回执冲突或乱序',
  unauthorized: '不触达误发',
  unexpected: '错发或重复发送',
  mismatch: '回执与决策不符',
  unmatched: '未匹配到决策',
}
const coverage = {
  expected: '应收回执',
  confirmed: '已有回执',
  pending: '宽限期内待回执',
  missing: '逾期缺回执',
}
const exceptions = {
  writeFailed: '回写异常',
  conflicts: '冲突、乱序或匹配异常',
  unauthorized: '不触达误发',
  unexpected: '错发或重复发送',
}
const fields = {
  ...coverage,
  ...deliveryNames,
  noAction: '计划不触达',
  unconfirmed: '已尝试但未确认结果',
  duplicate: '重复回执',
  ...exceptions,
}
function metrics(labels: Partial<typeof fields>, data: Reconciliation) {
  return Object.entries(labels).map(([key, label]) => ({
    label,
    value: data[key as keyof typeof fields],
  }))
}

function reconciliationLabel(report: ExperimentReport) {
  const state = reconciliationState(report.reconciliation)
  if (state === 'passed') return '通过'
  if (state === 'pending') return report.assigned ? '等待中' : '待入组'
  return '未通过'
}

export function validationRows(config: Experiment, report: ExperimentReport) {
  const v = config.verification
  if (!v) return []
  const { reconciliation: r, validation } = report
  const plan = planFor(config)
  const totals = r ? metrics(fields, r) : []
  return [
    [],
    [
      config.confirmation ? '转化规划参考' : '主比较',
      config.confirmation ? '转化设计' : '增量验证',
      config.confirmation ? '说明' : '未通过原因',
      '人工基线（%）',
      'AI 目标（%）',
      '预计总人数',
      'AI 组所需人数',
      '人工策略组所需人数',
    ],
    [
      'AI 组 − 人工策略组',
      config.confirmation ? '单项样本规划' : (validation?.label ?? '暂无验证结果'),
      config.confirmation ? '最终结论见三组确认结果' : validation?.reasons.join(' / '),
      v.baselinePercent,
      v.targetPercent,
      plan?.total,
      plan?.ai,
      plan?.comparison,
    ],
    [],
    [
      'Hermes 执行对账',
      '宽限期（分钟）',
      '最近同步（北京时间）',
      '全量执行覆盖至（北京时间）',
      '应覆盖至（北京时间）',
      '同步错误',
      ...(config.confirmation ? ['消息清单校验标识', '消息清单条数', '节点数'] : []),
      ...totals.map((m) => m.label),
    ],
    [
      reconciliationLabel(report),
      v.graceMinutes,
      format(r?.lastSync),
      format(r?.coveredThrough),
      format(r?.requiredThrough),
      r?.error,
      ...(config.confirmation
        ? [r?.manifest?.checksum, r?.manifest?.receiptCount, r?.manifest?.nodes]
        : []),
      ...totals.map((m) => m.value),
    ],
    ...(r?.issues.length
      ? [
          ['决策编号', '对账异常', '时间（北京时间）'],
          ...r.issues.map((i) => [i.decisionId, issueNames[i.code] ?? i.code, format(i.at)]),
        ]
      : []),
  ]
}

export function HermesValidation({
  config,
  report,
  simulation,
  go,
}: Pick<Props, 'go'> & { config: Experiment; report: ExperimentReport; simulation: boolean }) {
  const { reconciliation: r, validation } = report
  if (!r || !validation)
    return <p role="alert">本轮执行对账或验证结果暂不可用，暂无法验证增量。请刷新报告。</p>
  return (
    <div className="exp-guard stack">
      <div className="between">
        <div className="row">
          <strong>Hermes 执行对账 · 本轮</strong>
          <Tag tone={r.passed ? 'green' : 'orange'}>对账{reconciliationLabel(report)}</Tag>
        </div>
        <button className="text" onClick={() => go(3)}>
          查看决策记录
        </button>
      </div>
      {simulation && <small>模拟环境仅使用本地数据，未向用户发送消息，结果不能证明线上增量。</small>}
      <small>
        最近同步 {format(r.lastSync)}　全量执行覆盖至 {format(r.coveredThrough)}
        {r.requiredThrough && '　应覆盖至 ' + format(r.requiredThrough)}（北京时间）
      </small>
      <small>
        路径回写成功后仍需核对回执。为排查不触达误发，全量记录须覆盖至最后一次入组的观察窗口和回执宽限期均结束。
      </small>
      {r.paused && <p role="alert">本轮已暂停入组，请核对执行异常后再恢复。</p>}
      {r.error && <p role="alert">回执同步未完成 · {r.error}</p>}
      <dl className="exp-adaptive exp-receipts">
        {metrics({ ...coverage, ...exceptions }, r).map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{count(value)}</dd>
          </div>
        ))}
      </dl>
      <p>
        {metrics(deliveryNames, r)
          .map(({ label, value }) => label + ' ' + count(value))
          .join('　')}
      </p>
      <small>
        每条决策按最新执行状态计一次。已发送未必送达，失败和拦截也计入已有回执。 计划不触达{' '}
        {count(r.noAction)} 人，重复回执 {count(r.duplicate)} 条已去重。
        {r.unconfirmed > 0 &&
          '有 ' + count(r.unconfirmed) + ' 人已尝试发送，尚未确认结果，仍计入待回执或逾期缺回执。'}
      </small>
      {!!r.issues.length && (
        <details>
          <summary>查看对账异常明细（{count(r.issues.length)} 条）</summary>
          {r.issues.length > 50 && <small>仅展示前 50 条，请导出报告查看全部。</small>}
          <Table heads={['异常', '决策编号', '时间（北京时间）']}>
            {r.issues.slice(0, 50).map((i, index) => (
              <tr key={index}>
                <td>{issueNames[i.code] ?? i.code}</td>
                <td>{i.decisionId}</td>
                <td>{format(i.at)}</td>
              </tr>
            ))}
          </Table>
        </details>
      )}
      <div className="row exp-validation">
        <strong>{config.confirmation ? '三组统计验证' : '增量验证 · AI 组与人工策略组'}</strong>
        <Tag tone={validation.status === 'positive' ? 'green' : 'orange'}>{validation.label}</Tag>
      </div>
      <ExperimentPlan config={config} />
      <small>
        {config.confirmation
          ? '仅使用消息级完整回执核验执行，按日去重名单用于辅助排查。登录样本规划独立于商业收益检验。'
          : '目标用于估算样本量。最终检验比较两组实际转化率的差值与零。'}
      </small>
      {r.manifest && (
        <small>
          消息清单已核 {count(r.manifest.receiptCount)} 条 · 节点 {r.manifest.nodes} 个 · 校验标识{' '}
          {r.manifest.checksum.slice(0, 12)}
        </small>
      )}
      {validation.reasons.length > 0 && (
        <details>
          <summary>查看未通过原因（{validation.reasons.length} 项）</summary>
          {validation.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </details>
      )}
    </div>
  )
}
