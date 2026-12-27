import type { IndividualStudy } from '@/lib/individual-study'
import { comparisons } from '@/lib/individual-archive'
import { count, Table } from './ui'

const names: Record<string, string> = {
  no_action: '不触达',
  menu: '新品推送',
  member: '会员邮件',
  cart: '加购提醒',
  gift: '赠品短信',
}
const pct = (value: number) => (value * 100).toFixed(2) + '%'
const yuan = (cents: number) => (cents > 0 ? '+' : '') + (cents / 100).toFixed(2)

export function IndividualComparisons({ confidence }: { confidence: number }) {
  return (
    <section className="ev-comparisons">
      <h2>换一个场景，个体 AI 还能领先吗</h2>
      <p>
        下表固定评估启用自适应探索的个体
        AI。主试验还与使用相同三项特征的细分策略对比。原场景复测沿用上次的 100
        轮样本，弱差异与无差异使用同一批随机数。
      </p>
      <Table
        heads={[
          '内置实验',
          '参照策略',
          '胜 / 平 / 负',
          '每轮净差（元）',
          Math.round(confidence * 100) + '% 区间（元）',
          '判断',
        ]}
      >
        {comparisons(confidence)
          .filter((row) => row.primary || row.secondary)
          .map(({ label, baseline, comparison: d }) => (
            <tr key={label + baseline}>
              <td>{label === '个体验证' ? '明显差异' : label}</td>
              <td>{baseline}</td>
              <td>
                {d.wins} / {d.ties} / {d.losses}
              </td>
              <td>{yuan(d.mean)}</td>
              <td>{d.test ? yuan(d.test.low) + ' 至 ' + yuan(d.test.high) : '—'}</td>
              <td>{d.verdict}</td>
            </tr>
          ))}
      </Table>
      <small>
        每个场景分别校正 15
        对策略比较。原场景、无差异与早期样本中，行为特征均不影响购买。各实验结果单独解读，不能将胜场合并计算。
      </small>
    </section>
  )
}

export function IndividualDiagnosis({ study }: { study: IndividualStudy }) {
  const rows = Object.entries(study.segments).sort(([, a], [, b]) => b.net - a.net)
  const n = rows.reduce((sum, [, r]) => sum + r.n, 0)
  const changed = rows.reduce((sum, [, r]) => sum + r.changed, 0)
  const pair = study.example
  return (
    <section className="ev-individual">
      <h2>同一阶段内，哪些决策发生了变化</h2>
      <p>
        固定比较个体 AI 和上一版优化 AI，双方均关闭探索。{count(n)} 名有选择的会员中，{count(changed)} 人
        {n > 0 ? '（' + pct(changed / n) + '）' : ''}的动作发生改变。
      </p>
      <Table
        heads={[
          '会员阶段',
          '有选择人数',
          '改变动作人数',
          '改变比例',
          '累计回放净差（元）',
          '累计期望净差（元）',
        ]}
      >
        {rows.map(([segment, r]) => (
          <tr key={segment}>
            <td>{segment}</td>
            <td>{count(r.n)}</td>
            <td>{count(r.changed)}</td>
            <td>{pct(r.changed / r.n)}</td>
            <td className={r.net < 0 ? 'ev-bad' : ''}>{yuan(r.net)}</td>
            <td>{yuan(r.expected)}</td>
          </tr>
        ))}
      </Table>
      {pair && (
        <div className="ev-member-pair">
          <h3>两名{pair.segment}的模拟决策</h3>
          <p>
            两人的可选动作相同，均可选择{pair.candidates.map((id) => names[id]).join('、')}。上一版优化
            AI 都选择了{names[pair.previous]}。
          </p>
          <Table
            heads={[
              '模拟会员',
              '近 30 天菜单浏览',
              '近 90 天优惠券点击率',
              '近 30 天内容互动率',
              '个体 AI 的选择',
            ]}
          >
            {pair.members.map((member, i) => (
              <tr key={i}>
                <td>会员 {i ? 'B' : 'A'}</td>
                <td>{member.views} 次</td>
                <td>{member.coupon}%</td>
                <td>{member.engagement}%</td>
                <td>{names[member.action]}</td>
              </tr>
            ))}
          </Table>
          <small>
            取同一轮内最先遇到的同阶段、同权限、不同选路样本。示例只说明决策存在差异，收益以完整回放为准。
          </small>
        </div>
      )}
      <small>
        行为特征来自决策前的模拟历史。个体模型根据合格触达组与不触达组的差异调整增量，证据不足时沿用阶段估计。细分策略按相同特征的高低组合在每个阶段细分
        8 组。
      </small>
    </section>
  )
}
