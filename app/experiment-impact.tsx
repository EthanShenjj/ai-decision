import { format, money, percent, type Experiment } from '@/lib/domain'
import type { ExperimentReport } from '@/lib/experiment-report'
import { count, Tag } from './ui'

const sources = {
  finance: '逐人核验的扣退款收入',
  payments: 'TA 观察窗口内实付金额',
  events: '转化事件的 amount_cents',
  orders: '订单实收金额',
}
const roiFormula = '增量 ROI =（增量收入 − 增量成本）÷ 增量成本，仅在增量成本为正时计算。'
const impactFormula =
  '按 AI 组人数折算，新增转化人数 =（AI 转化率 − 人工转化率）× AI 组人数。收入和成本按两组人均差额同样折算。'

type Cohort = Pick<ExperimentReport, 'arms' | 'impact'>
function equivalentConversions({ arms, impact }: Cohort) {
  if (impact.conversions == null) return
  const ai = arms.find((a) => a.arm === 'ai')!.converted
  const manual = arms.find((a) => a.arm === 'manual')!.converted
  return { ai, manual: (manual * impact.ai) / impact.manual }
}

export function impactRows(config: Experiment, cohorts: [string, Cohort][]) {
  return [
    [],
    ['AI 相比人工策略', impactFormula, roiFormula, '金额和 ROI 仅为描述性估算'],
    [
      '统计范围',
      '状态',
      '限制与缺失原因',
      'AI 组人数',
      '人工策略组人数',
      'AI 组实际转化人数',
      '同等人数下人工策略预计转化人数',
      '新增转化人数（估算）',
      '增量收入（分）',
      '增量成本（分）',
      '增量净收益（分）',
      '增量 ROI（比例）',
      '收入来源',
      '单次发送成本（分）',
      '每位 AI 用户额外成本（分）',
    ],
    ...cohorts.map(([scope, cohort]) => {
      const i = cohort.impact
      const equivalent = equivalentConversions(cohort)
      return [
        scope,
        i.label,
        i.reasons.join('；'),
        i.ai,
        i.manual,
        equivalent?.ai,
        equivalent?.manual,
        i.conversions,
        i.revenueCents,
        i.costCents,
        i.netCents,
        i.roi,
        sources[i.revenueSource],
        config.economics?.sendCostCents,
        i.revenueSource === 'orders' ? null : (config.economics?.aiCostCents ?? 0),
      ]
    }),
  ]
}

function signed(value: number | null, display: (v: number) => string) {
  if (value == null) return '—'
  return (value < 0 ? '−' : value > 0 ? '+' : '') + display(Math.abs(value))
}

export function ImpactSummary({ report, config }: { report: ExperimentReport; config: Experiment }) {
  const { mature } = report
  const impact = (mature ?? report).impact
  const equivalent = equivalentConversions(mature ?? report)
  const { conversions, revenueCents, costCents, netCents, roi, status, label, reasons, revenueSource } =
    impact
  const cost = config.economics?.sendCostCents
  return (
    <div className="exp-guard exp-impact stack">
      <div className="between">
        <strong>AI 相比人工策略</strong>
        <Tag tone={status === 'validated' ? 'green' : 'orange'}>{label}</Tag>
      </div>
      <small>
        {mature ? '仅含 ' + format(mature.through) + ' 前已入组且观察期已满的用户' : '按原分组统计'}
        ・AI 组 {count(impact.ai)} 人，人工策略组 {count(impact.manual)} 人。按 AI
        组人数折算，负值表示减少。
      </small>
      <dl className="exp-adaptive">
        <div>
          <dt>新增转化人数（估算）</dt>
          <dd>{signed(conversions, (v) => v.toFixed(2) + ' 人')}</dd>
        </div>
        <div>
          <dt>增量收入</dt>
          <dd>{signed(revenueCents, money)}</dd>
        </div>
        <div>
          <dt>增量 ROI</dt>
          <dd>
            {costCents != null && costCents <= 0
              ? '不适用'
              : roi == null
                ? '暂无数据'
                : signed(roi, percent)}
          </dd>
        </div>
      </dl>
      {equivalent && (
        <p>
          AI 组实际转化 {count(equivalent.ai)} 人。若同样的 {count(impact.ai)} 人采用人工策略，
          按人工策略组的转化率预计有 {equivalent.manual.toFixed(2)} 人转化。
        </p>
      )}
      {(costCents != null || netCents != null) && (
        <p>
          增量成本 {signed(costCents, money)}　增量净收益 {signed(netCents, money)}
        </p>
      )}
      {!!reasons.length && <p>{reasons.join('。')}</p>}
      <small>金额和 ROI 仅为描述性估算。统计检验只针对主指标。</small>
      <details>
        <summary>查看增量计算口径</summary>
        <p>{impactFormula}</p>
        <p>
          收入取自{sources[revenueSource]}。
          {revenueSource === 'orders' ? (
            '成本按原订单、渠道费用及退款等成本账本计算。'
          ) : (
            <>
              两组每次实际发送成本{cost == null ? '未知' : '为 ' + money(cost)}，每位 AI 组用户另计{' '}
              {money(config.economics?.aiCostCents ?? 0)}。
            </>
          )}
        </p>
        <p>{roiFormula}</p>
      </details>
    </div>
  )
}
