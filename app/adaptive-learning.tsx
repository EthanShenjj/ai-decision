import { format, money, percent, type Policy } from '@/lib/domain'
import type { LearningReport } from '@/lib/value-learning'
import type { LearningAudit } from '@/lib/value-routing'
import { count, Table, Tag } from './ui'

const stages = { protected: '保护回退', sampling: '随机采样', shadow: '影子验证', confirmed: '冻结确认' }
const reasons = {
  seed: '已授权低流量保底探测',
  transfer: '历史先验辅助小流量探测',
  low_supply: '预计探测样本不足，暂停探测',
  no_price: '发送或 AI 单价待确认',
  no_profile: '缺少可用画像',
  collect: '按人工基线和探测上限采样',
  evaluate: '记录建议，等待独立评估',
  validated: '离线筛选通过，待独立确认',
  frozen: '沿用冻结策略',
  unsupported: '该人群尚未通过独立评估',
}
const metric = (v: LearningReport) => (v.objective === 'conversion' ? '转化率增量' : '增量净收益')
const unit = (v: LearningReport) => (v.objective === 'conversion' ? '比例差' : '分/人')
const fmt = (objective: LearningReport['objective'], v?: number | null) =>
  v == null
    ? '—'
    : (v > 0 ? '+' : v < 0 ? '−' : '') +
      (objective === 'conversion' ? (Math.abs(v) * 100).toFixed(2) + ' 个百分点' : money(Math.abs(v)))
const describe = (p: Policy, id: string) => p.actions.find((a) => a.id === id)?.name ?? id

export function learningRows(r: LearningReport) {
  return [
    [],
    [
      '持续学习目标',
      '模式',
      '模型',
      '已核探测',
      '待核探测',
      '保护回退',
      '本轮随机探测',
      '模型实际接管',
      '等待原因',
    ],
    [
      metric(r),
      r.pilot ? '探索' : '独立确认',
      r.model,
      r.training,
      r.pending,
      r.stages.protected,
      r.probes,
      r.adopted,
      r.reasons.join(' / '),
    ],
    [
      '影子评分',
      '与人工不同',
      '建议静默',
      '预测相对人工（' + unit(r) + '）',
      '预测相对静默（' + unit(r) + '）',
    ],
    [r.shadow.scored, r.shadow.diverged, r.shadow.silence, r.shadow.vsManual, r.shadow.vsHoldout],
    [
      '可选动作',
      '当前阶段',
      '探测概率',
      '有效样本量',
      '成熟批次',
      '训练人数',
      '保留验证人数',
      '校准误差（' + unit(r) + '）',
      '离线相对人工（' + unit(r) + '）',
      '离线相对静默（' + unit(r) + '）',
      '对人工筛选下限',
      '对静默筛选下限',
      '筛选结果',
      '说明',
    ],
    ...r.layers.map((l) => [
      l.actions.join(' / '),
      stages[l.stage],
      l.probeRate,
      l.ess,
      l.batches,
      l.training?.n,
      l.validation?.n,
      l.calibration,
      l.validation?.vsManual,
      l.validation?.vsHoldout,
      l.validation?.lowerManual,
      l.validation?.lowerHoldout,
      l.passed ? '通过' : '未通过',
      [reasons[l.reason], ...l.reasons].join(' / '),
    ]),
    ['模型版本', '生成时间（北京时间）', '探测样本', '分层批次', '通过层数'],
    ...r.history.map((h) => [h.id, format(h.at), h.n, h.batches, h.passed]),
  ]
}

export function LearningView({ r, p }: { r: LearningReport; p: Policy }) {
  const shadow = r.shadow
  const compare = (n?: number | null) => fmt(r.objective, n)
  return (
    <div className="stack exp-guard">
      <div className="between">
        <strong>持续学习 · {metric(r)}</strong>
        <Tag>
          {r.model} ·{' '}
          {r.blocked
            ? '暂停学习'
            : r.pilot
              ? r.layers.some((l) => l.passed)
                ? '待新用户确认'
                : r.layers.some((l) => l.ready)
                  ? '影子验证'
                  : r.training
                    ? '积累样本'
                    : '等待样本'
              : '冻结确认'}
        </Tag>
      </div>
      <small>
        {r.pilot
          ? '仅用 AI 组整批核验的随机探测学习。模型建议只记录，非探测用户沿用人工规则。'
          : '沿用来源轮候选，当前轮不更新模型。仅已通过筛选的资格层可由模型选路。'}
      </small>
      {r.objective === 'incremental_net_value' && (
        <small>净收益按实付扣除退款、账单成本、计费发送及 AI 费用计算，未申报的成本不计入。</small>
      )}
      <dl className="exp-adaptive">
        {[
          [r.pilot ? '已核探测' : '来源探测', r.training],
          ['影子评分', shadow.scored],
          ['实际接管', r.adopted],
          ['保护回退', r.stages.protected],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{count(Number(v))} 人</dd>
          </div>
        ))}
      </dl>
      <small>
        本轮随机探测 {count(r.probes)} 人{r.pilot && '，其中 ' + count(r.pending) + ' 人待核验'}
        。缺少画像 {count(r.filters.no_profile)} 人，缺少单价 {count(r.filters.no_price)} 人。
      </small>
      {!!r.filters.low_supply && (
        <small>可用样本不足，{count(r.filters.low_supply)} 人沿用人工策略。</small>
      )}
      {r.reasons.map((x) => (
        <p key={x}>{x}</p>
      ))}
      {r.layers.length > 0 && (
        <>
          <strong>各人群的学习阶段</strong>
          <Table
            heads={['可选路径', '阶段', '探测概率', '成熟批次', '探测人数', '有效样本量', '下一步']}
          >
            {r.layers.map((l) => (
              <tr key={JSON.stringify(l.actions)}>
                <td>{l.actions.map((id) => describe(p, id)).join(' / ')}</td>
                <td>{stages[l.stage]}</td>
                <td>{percent(l.probeRate)}</td>
                <td>{l.batches}</td>
                <td>{count(l.samples)}</td>
                <td>{l.ess.toFixed(1)}</td>
                <td>{reasons[l.reason]}</td>
              </tr>
            ))}
          </Table>
          <small>
            按可用路径组合分层。各层探测概率适用于画像完整且具备资格的新用户。有效样本量按实际探测概率加权折算。
          </small>
          {r.layers.some((l) => l.samples > 0) && (
            <>
              <strong>候选模型 · 独立保留验证</strong>
              <Table heads={['路径组合', '训练人数', '保留人数', '相对人工', '相对静默', '筛选结果']}>
                {r.layers
                  .filter((l) => l.samples > 0)
                  .map((l) => (
                    <tr key={JSON.stringify(l.actions)}>
                      <td>{l.actions.map((id) => describe(p, id)).join(' / ')}</td>
                      <td>{l.training?.n}</td>
                      <td>{l.validation?.n}</td>
                      <td>{compare(l.validation?.vsManual)}</td>
                      <td>{compare(l.validation?.vsHoldout)}</td>
                      <td>{l.passed ? '离线通过' : '暂未通过'}</td>
                    </tr>
                  ))}
              </Table>
              <small>
                按入组时间拆分训练、校准和保留批次，用随机探测数据估计策略差异。通过筛选的候选仍需独立新用户实验，不能据此放量。
              </small>
              {r.layers
                .filter((l) => l.samples > 0)
                .map((l) => (
                  <details key={JSON.stringify(l.actions)}>
                    <summary>{l.actions.join(' / ')} · 核验依据</summary>
                    <p>
                      训练截止批次 {format(l.training?.through)}，校准起始{' '}
                      {format(l.calibrationBatch ?? undefined)}，保留验证起始{' '}
                      {format(l.validationBatch ?? undefined)}（北京时间）。
                    </p>
                    <p>
                      校准平均绝对偏差{' '}
                      {l.calibration == null
                        ? '—'
                        : r.objective === 'conversion'
                          ? percent(l.calibration)
                          : money(l.calibration)}
                      ，权重范围 {l.weights?.min.toFixed(2)} 至 {l.weights?.max.toFixed(2)}。
                    </p>
                    <p>
                      相对人工筛选下限 {compare(l.validation?.lowerManual)}，相对静默筛选下限{' '}
                      {compare(l.validation?.lowerHoldout)}。
                    </p>
                    <p>
                      {l.actions
                        .map((a) => describe(p, a) + ' ' + l.byAction?.[a].samples + ' 人')
                        .join('，')}
                      。
                    </p>
                    {l.reasons.map((t) => (
                      <p key={t}>{t}</p>
                    ))}
                  </details>
                ))}
            </>
          )}
        </>
      )}
      {shadow.scored > 0 && (
        <>
          <strong>影子建议 · 未执行</strong>
          <p>
            共 {count(shadow.scored)} 人收到后台评分，其中 {count(shadow.diverged)}{' '}
            人的建议与人工规则不同，建议静默 {count(shadow.silence)} 人。
          </p>
          <small>
            按当时版本预测，人均相对人工 {compare(shadow.vsManual)}，相对静默 {compare(shadow.vsHoldout)}
            。实际增量以独立确认实验为准。
          </small>
        </>
      )}
      {r.history.length > 0 && (
        <details>
          <summary>查看 {r.history.length} 个模型版本</summary>
          <Table heads={['版本', '生成时间', '探测人数', '分层批次', '离线通过层数']}>
            {r.history.map((v) => (
              <tr key={v.id}>
                <td>{v.id}</td>
                <td>{format(v.at)}</td>
                <td>{count(v.n)}</td>
                <td>{v.batches}</td>
                <td>{v.passed}</td>
              </tr>
            ))}
          </Table>
        </details>
      )}
    </div>
  )
}

export function LearningDecision({ p, a }: { p: Policy; a: LearningAudit }) {
  const c = a.candidate
  return (
    <div className="stack">
      <strong>
        {stages[a.stage]} · {reasons[a.reason]}
      </strong>
      <p>
        人工基准 {describe(p, a.baseline)}，
        {a.probe ? '本次为随机探测' : a.releaseRate ? '本次由冻结模型选路' : '本次沿用人工策略'}
        。探测概率 {percent(a.probeRate)}，实际动作分配概率 {percent(a.probability)}。
      </p>
      {c && (
        <p>
          {a.stage === 'shadow' ? '影子建议（未执行）' : '模型建议'} {describe(p, c.recommended)}
          ，相对人工 {fmt(a.objective, c.vsManual)}，相对静默 {fmt(a.objective, c.vsHoldout)}。
        </p>
      )}
      <Table
        heads={[
          '路径',
          '分配概率',
          ...(a.distribution ? ['探测内概率'] : []),
          a.objective === 'conversion' ? '预计转化率' : '预期动作价值',
          '相对静默',
        ]}
      >
        {Object.entries(a.probabilities).map(([id, v]) => {
          const score = c?.scores.find((s) => s.action === id)
          return (
            <tr key={id}>
              <td>{describe(p, id)}</td>
              <td>{percent(v)}</td>
              {a.distribution && <td>{percent(a.distribution[id])}</td>}
              <td>
                {score
                  ? a.objective === 'conversion'
                    ? percent(score.value)
                    : money(score.value)
                  : '—'}
              </td>
              <td>{fmt(a.objective, score?.lift)}</td>
            </tr>
          )
        })}
      </Table>
      <small>
        随机探测且选中该动作的联合概率 {percent(a.inclusion)}。
        {a.objective === 'incremental_net_value' &&
          '动作价值扣除发送和账单成本。与人工及静默策略比较时再扣一次 AI 固定费用。'}
      </small>
    </div>
  )
}
