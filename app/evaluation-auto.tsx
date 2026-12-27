import { autoComparisons } from '@/lib/auto-archive'
import type { AutoStudy } from '@/lib/auto-study'
import type { Analysis } from '@/lib/evaluation-report'
import { count, Table } from './ui'

const money = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const signed = (cents: number) => (cents > 0 ? '+' : '') + money(cents)
const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—')

export function AutoComparisons({ report }: { report: Analysis }) {
  const { primary, reference, confidence, a, main } = report
  const results = autoComparisons(primary, reference, confidence)
  const stable = results.filter((r) => r.paired.stable).length
  return (
    <section className="ev-auto-comparisons">
      <h2>跨场景复核</h2>
      <p>
        {a.name}对{main.b.name}，共 {stable} / {results.length}{' '}
        个场景达到稳定领先标准。切换策略可同时查看六个场景的结果。
      </p>
      <Table
        heads={[
          '模拟场景',
          '胜 / 平 / 负',
          '每轮净差（元）',
          Math.round(confidence * 100) + '% 区间（元）',
          '回放判断',
          '随机对照',
        ]}
      >
        {results.map(({ name, paired: r, trial, run }) => (
          <tr key={name} className={run.arms[primary] === a ? 'ev-focus' : ''}>
            <td>{name}</td>
            <td>
              {r.wins} / {r.ties} / {r.losses}
            </td>
            <td>{signed(r.mean)}</td>
            <td>{r.test ? signed(r.test.low) + ' 至 ' + signed(r.test.high) : '—'}</td>
            <td>{r.verdict}</td>
            <td>{trial.verdict}</td>
          </tr>
        ))}
      </Table>
      <small>
        各场景单独校正 15
        对策略比较。前四个场景共用会员与订单随机数，后两项授权压力测试共用另一批随机数。请分开解读各行。随机对照每名会员仅计入一个策略，和同人回放共用评估样本。
      </small>
    </section>
  )
}

export function AutoDiagnosis({ study }: { study: AutoStudy }) {
  const rows = Object.entries(study.segments).sort(([, a], [, b]) => b.enabledRounds - a.enabledRounds)
  const rounds = study.enabledByRound.length
  const sum = (key: keyof AutoStudy['segments'][string]) => rows.reduce((n, [, r]) => n + r[key], 0)
  const saving = sum('priorLoss') - sum('exploreLoss')
  return (
    <section className="ev-auto-diagnosis">
      <h2>哪些分群启用了个体化</h2>
      <p>
        固定查看自动 AI。在 {count(sum('eligible'))} 名有选择的会员中，
        {pct(sum('active'), sum('eligible'))} 所在的阶段通过了验证。排除探索后，{count(sum('changed'))}{' '}
        人的动作与带保护的分群策略不同。
      </p>
      <Table
        heads={[
          '会员阶段',
          '启用轮数',
          '样本不足轮数',
          '改变动作人数',
          '对分群最优（元/轮）',
          '对全量个体化（元/轮）',
        ]}
      >
        {rows.map(([name, r]) => (
          <tr key={name}>
            <td>{name}</td>
            <td>
              <span className="ev-ratio">
                <i>
                  <b style={{ width: pct(r.enabledRounds, rounds) }} />
                </i>
                {r.enabledRounds} / {rounds}
              </span>
            </td>
            <td>{r.insufficientRounds}</td>
            <td>{count(r.changed)}</td>
            <td className={r.stageNet < 0 ? 'ev-bad' : ''}>{signed(r.stageNet / rounds)}</td>
            <td>{signed(r.gateNet / rounds)}</td>
          </tr>
        ))}
      </Table>
      <small>
        各阶段用历史随机样本做两折交叉验证。两折净差均为正且合并后的保守下限大于零时启用。其余情况中有{' '}
        {count(sum('replicatedRounds'))}{' '}
        次通过补充判断启用，同一路径与特征在两折中均出现方向一致的响应差异，合并净差为正且未发现明显反向损失。证据不足时使用带触达保护的分群增量策略。倒数第二列包含探索，最后一列双方都关闭探索，只看自动选择的贡献。
      </small>
      <div className="ev-member-pair">
        <h3>自动选择和探索分别贡献多少</h3>
        <p>
          相对上一版全量个体 AI，每轮净差 {signed((sum('gateNet') + saving) / rounds)}{' '}
          元。其中自动选择贡献 {signed(sum('gateNet') / rounds)} 元，探索净损失变化贡献{' '}
          {signed(saving / rounds)} 元。
        </p>
        <small>
          两版各自对比关闭探索的结果。每轮探索净损失从 {money(sum('priorLoss') / rounds)} 元变为{' '}
          {money(sum('exploreLoss') / rounds)} 元。这里同时反映探索分配和常规决策的变化。
        </small>
      </div>
      <details>
        <summary>每轮启用的分群</summary>
        <Table heads={['轮次', '启用个体化的会员阶段']}>
          {study.enabledByRound.map((groups, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{groups.join('、') || '全部回退到分群策略'}</td>
            </tr>
          ))}
        </Table>
      </details>
    </section>
  )
}
