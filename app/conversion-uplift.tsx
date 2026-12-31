import { percent, type Evaluation, type Policy } from '@/lib/domain'
import { count, Table, Tag, type Props } from './ui'

export const upliftModes = {
  probe: '随机探测',
  fallback: '沿用人工策略',
  uplift: '增量选路',
  suppress: '主动不触达',
}
const reasons = {
  missing: '画像缺失',
  samples: '同一可选路径组合的有效随机样本不足',
  no_conversion: '转化和未转化样本尚未各满 5 人',
  ready: '已满足训练门槛',
  threshold: '没有达到门槛的正向提升',
}

type Audit = NonNullable<Evaluation['conversionUplift']>
export function ConversionUpliftAudit({ p, audit }: { p: Policy; audit: Audit }) {
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  return (
    <div className="stack">
      <strong>Uplift 增量建模 · {upliftModes[audit.mode]}</strong>
      <p>
        {reasons[audit.reason]}。人工基准为{name(audit.baseline)}，
        {audit.mode === 'probe' && '非探测用户会选择' + name(audit.recommended) + '，'}
        本次选中{name(audit.action)}。 随机探测概率 {percent(audit.probeRate)}，选中路径的分配概率{' '}
        {percent(audit.probability)}。
      </p>
      <small>分配概率用于说明选路过程。下表为决策时的个体预测，实验实际增量请查看三组报告。</small>
      <Table heads={['候选路径', '有效随机样本', '预计转化率', '相对不触达的提升']}>
        {audit.scores.map(({ action, probability, lift, samples }) => (
          <tr key={action}>
            <td>{name(action)}</td>
            <td>{count(samples)}</td>
            <td>{percent(probability)}</td>
            <td>
              {action === 'no_action'
                ? '基准'
                : lift == null
                  ? '暂无数据'
                  : (lift > 0 ? '+' : '') + (lift * 100).toFixed(2) + ' 个百分点'}
            </td>
          </tr>
        ))}
      </Table>
    </div>
  )
}

export function UpliftCounts({ modes }: { modes: Record<Audit['mode'], number> }) {
  return (
    <dl className="exp-adaptive exp-uplift-counts">
      {(Object.keys(upliftModes) as Audit['mode'][]).map((mode) => (
        <div key={mode}>
          <dt>{upliftModes[mode]}</dt>
          <dd>{count(modes[mode])} 人</dd>
        </div>
      ))}
    </dl>
  )
}

export function ConversionUpliftStatus({ p, s }: { p: Policy; s: Props['s'] }) {
  const { uplift, coldStart } = p.experiment!
  if (!uplift || !coldStart) return null
  const model = s.models.at(-1)?.conversionUplift
  const modes = { probe: 0, fallback: 0, uplift: 0, suppress: 0 }
  for (const { eval: result } of s.decisions) {
    if (result.conversionUplift) modes[result.conversionUplift.mode]++
  }
  const samples = model?.samples ?? 0
  return (
    <div className="exp-guard exp-uplift stack">
      <div className="between">
        <strong>AI 组 · Uplift 增量建模</strong>
        <Tag>{samples < coldStart.minSamples ? '冷启动保护中' : '按可选路径组合判断是否接管'}</Tag>
      </div>
      <UpliftCounts modes={modes} />
      <p>
        有效随机样本 {count(samples)} 人 · 固定探测比例 {coldStart.explorePercent}% · 最低增量{' '}
        {uplift.minLiftPercent} 个百分点
      </p>
      <small>
        有画像的 AI 组用户随机探测各条合格路径（含不触达）。其余用户在画像缺失或样本不足时沿用人工策略。
        样本充足后，模型选择相对不触达提升最大的路径。预计提升非正或未达门槛时不发。
      </small>
      <details>
        <summary>查看各路径样本与接管条件</summary>
        <p>
          下表按路径汇总本轮有效随机样本。每次决策只参考可选路径组合相同的样本， 至少需要{' '}
          {count(coldStart.minSamples)} 人、每条路径至少 {count(uplift.minPerAction)} 人，
          且转化和未转化至少各 5 人。人工策略组和不触达组只用于实验比较。
        </p>
        <p>
          同一批次、同一可选路径组合中的随机样本须全部完成对账和结算。
          若有发送失败、缺回执或反馈冲突，整批暂不参与训练。报告仍按原分组统计所有入组用户。
        </p>
        <Table heads={['路径', '有效随机样本', '已转化']}>
          {p.actions.map(({ id, name }) => (
            <tr key={id}>
              <td>{name}</td>
              <td>{count(model?.byAction[id]?.samples ?? 0)}</td>
              <td>{count(model?.byAction[id]?.converted ?? 0)}</td>
            </tr>
          ))}
        </Table>
      </details>
    </div>
  )
}
