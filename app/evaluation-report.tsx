import type { EvaluationRun, Simulation } from '@/lib/evaluation'
import { meanNet, type Analysis } from '@/lib/evaluation-report'
import { count, Table, ScrollArea } from './ui'

const money = (cents: number, digits = 3) =>
  (cents / 100).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const signed = (n: number) => (n > 0 ? '+' : '') + money(n)
const percent = (n: number) => (100 * n).toFixed(2) + '%'
const rate = (n: number, d: number) => (d ? percent(n / d) : '—')
const prob = (p: number) => (p < 0.0001 ? '< 0.0001' : p.toFixed(4))
const interval = (x: Analysis['main']['test']) => (x ? signed(x.low) + ' 至 ' + signed(x.high) : '—')

export function Metrics({ values }: { values: string[][] }) {
  return (
    <div className="ev-metrics">
      {values.map(([label, value, note]) => (
        <div key={label}>
          <small>{label}</small>
          <strong>{value}</strong>
          <small>{note}</small>
        </div>
      ))}
    </div>
  )
}

export function ExperimentInfo({ run, report }: { run: EvaluationRun; report: Analysis }) {
  const s = run.simulation
  return (
    <small className="ev-meta">
      {s
        ? '纯模拟 · 72 小时 · ' + s.rounds + ' 轮 · 训练 ' + count(s.trained) + ' 人'
        : '自有实验 · 仅浏览器内汇总'}
      {' · 评估 ' + count(report.total) + ' 人 · ' + run.arms.length + ' 组 · 种子 ' + run.seed}
    </small>
  )
}

export function Trial({ run, report }: { run: EvaluationRun; report: Analysis }) {
  const { a, main, vs, confidence, pairs } = report
  const { b, delta, test, relative, verdict } = main
  const level = Math.round(confidence * 100) + '%'
  // Shared linear axis. Include zero and leave space on both sides of every CI.
  const bounds = vs.flatMap((v) => (v.test ? [v.test.low, v.test.high] : []))
  const lo = Math.min(0, ...bounds),
    hi = Math.max(0, ...bounds)
  const scale = (x: number) => 4 + (92 * (x - lo)) / (hi - lo || 1) + '%'
  return (
    <div className="ev-blocks">
      <Metrics
        values={[
          ['评估组人均净收益', '¥' + money(meanNet(a)), a.name + ' · ' + count(a.n) + ' 人'],
          ['参照组人均净收益', '¥' + money(meanNet(b)), b.name + ' · ' + count(b.n) + ' 人'],
          [
            '人均净收益差（元）',
            signed(delta),
            relative === null
              ? '参照净收益非正，省略比例'
              : '相对变化 ' + (relative > 0 ? '+' : '') + percent(relative),
          ],
          [level + ' 同时置信区间', verdict, test ? interval(test) + ' 元' : '样本或方差不足'],
        ]}
      />
      <section>
        <h2>与各策略相比，每人多赚多少</h2>
        <p>
          用{a.name}减去各行策略。圆点表示估计差值，横线表示{level} 同时置信区间，竖线为零。
        </p>
        <ScrollArea>
          <table className="ev-forest">
            <thead>
              <tr>
                <th>对比策略</th>
                <th>人均差（元）</th>
                <th className="ev-axis">
                  <span>更低</span>
                  <span>更高</span>
                </th>
                <th>{level} 区间（元）</th>
                <th>校正 p 值</th>
                <th>判断</th>
              </tr>
            </thead>
            <tbody>
              {vs.map(({ b: other, delta: d, test: t, verdict: v }, i) => (
                <tr key={other.id} className={i === 0 ? 'ev-focus' : ''}>
                  <td>
                    {other.name}
                    {i === 0 && <span className="ev-ref">参照</span>}
                  </td>
                  <td>{signed(d)}</td>
                  <td>
                    <div className="ev-track" aria-hidden="true">
                      <i style={{ left: scale(0) }} />
                      {t && (
                        <>
                          <b
                            style={{
                              left: scale(t.low),
                              width: (92 * (t.high - t.low)) / (hi - lo || 1) + '%',
                            }}
                          />
                          <em style={{ left: scale(d) }} />
                        </>
                      )}
                    </div>
                  </td>
                  <td>{interval(t)}</td>
                  <td title={t ? '原始 p 值 ' + prob(t.p) : undefined}>{t ? prob(t.adjustedP) : '—'}</td>
                  <td className={t?.significant ? (d > 0 ? 'ev-good' : 'ev-bad') : ''}>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
        <small>
          采用双侧 Welch 检验，按全部 {pairs} 对策略做 Bonferroni
          校正。区间含零时证据不足，仍可能存在业务差异。样本不足两人或组内无波动时不做检验。
        </small>
      </section>
      <section>
        <h2>随机分组明细</h2>
        <p>每名会员只计入最初分配的一组，包括未触达者和零订单会员。付费率仅供观察。</p>
        <Table
          heads={[
            '策略',
            '人数',
            '付费率',
            '支付收入（元）',
            '营销成本（元）',
            '净收益（元）',
            '人均净收益（元）',
          ]}
        >
          {run.arms.map((arm) => (
            <tr key={arm.id} className={a === arm ? 'ev-focus' : ''}>
              <td>{arm.name}</td>
              <td>{count(arm.n)}</td>
              <td>{rate(arm.paid, arm.n)}</td>
              <td>{money(arm.gross, 2)}</td>
              <td>{money(arm.cost, 2)}</td>
              <td>{money(arm.sum, 2)}</td>
              <td>{money(meanNet(arm))}</td>
            </tr>
          ))}
        </Table>
        <small>
          {run.simulation
            ? '模拟净收益为 72 小时支付收入减触达费和已核销赠品成本，未扣商品、退款、税费及训练成本。按轮分组，合并会员估计当前模型组合的表现。'
            : '净收益为导入的支付收入减营销成本。请确保分组在执行前确定，全部会员使用相同的完整观察窗口。'}
          请提前固定比较、置信度及结算时间，反复查看并提前停止会增加误判风险。
        </small>
      </section>
    </div>
  )
}

export function Diagnosis({ sim, report }: { sim: Simulation; report: Analysis }) {
  const { primary: i, reference: j } = report
  const a = sim.replay[i],
    b = sim.replay[j]
  const gap = (a.expected - b.expected) / a.n
  const segments = Object.entries(sim.segments).sort(
    ([, x], [, y]) => x[i].expected - x[j].expected - (y[i].expected - y[j].expected),
  )
  const regret = (r: typeof a) => (r.eligible ? (r.regret / r.eligible).toFixed(3) : '—')
  return (
    <div className="ev-blocks">
      <Metrics
        values={[
          [
            '动作一致率',
            rate(sim.sameAction[i][j], a.n),
            count(a.n - sim.sameAction[i][j]) + ' 人动作不同',
          ],
          ['最优动作率', rate(a.hits, a.eligible), '参照组 ' + rate(b.hits, b.eligible)],
          ['人均 Regret（分）', regret(a), '参照组 ' + regret(b)],
          ['人均期望净差（元）', signed(gap), '同批 ' + count(a.n) + ' 人'],
        ]}
      />
      <section>
        <h2>有多少次选到了最优动作</h2>
        <p>
          让每种策略对相同的 {count(a.n)} 名模拟会员重新选路。仅在有多个合法动作的 {count(a.eligible)}{' '}
          人中衡量最优率和 Regret，排除 {count(a.n - a.eligible)} 名只能不触达的会员。
        </p>
        <Table
          heads={[
            '策略',
            '最优动作率',
            '最优命中数',
            '人均 Regret（分）',
            '人均期望净收益（元）',
            '人均回放净收益（元）',
          ]}
        >
          {sim.replay.map((r) => (
            <tr className={r === a ? 'ev-focus' : ''} key={r.id}>
              <td>{r.name}</td>
              <td>
                <span className="ev-ratio">
                  <i>
                    <b style={{ width: rate(r.hits, r.eligible) }} />
                  </i>
                  {rate(r.hits, r.eligible)}
                </span>
              </td>
              <td>{count(r.hits)}</td>
              <td>{regret(r)}</td>
              <td>{money(r.expected / r.n, 4)}</td>
              <td>{money(meanNet(r), 4)}</td>
            </tr>
          ))}
        </Table>
        <small>
          理论最优为合法动作中期望净收益最高的选择，包括不触达。并列最优都算命中。Regret
          为最优与所选动作的期望净收益差，越小越好。最后两列以全体会员为分母。
        </small>
      </section>
      <section>
        <h2>差距来自哪些会员</h2>
        <p>
          {a.name}减去{b.name}
          。期望值由模拟器根据购买概率、平均客单价和核销概率计算，回放值来自本轮模拟订单。
        </p>
        <Table
          heads={[
            '会员阶段',
            '人数',
            '评估组最优率',
            '参照组最优率',
            '人均期望净差（元）',
            '累计期望净差（元）',
            '累计回放净差（元）',
          ]}
        >
          {segments.map(([name, arms]) => {
            const x = arms[i],
              y = arms[j],
              d = x.expected - y.expected
            return (
              <tr key={name}>
                <td>{name}</td>
                <td>{count(x.n)}</td>
                <td>{rate(x.hits, x.eligible)}</td>
                <td>{rate(y.hits, y.eligible)}</td>
                <td>{signed(d / x.n)}</td>
                <td className={d < 0 ? 'ev-bad' : ''}>{signed(d)}</td>
                <td>{signed(x.sum - y.sum)}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          模拟器在策略选完动作后才计算理论上界。回放共享同一批会员，不能当成多组独立样本做显著性检验。实际实验无法直接看到同一人在其他动作下的结果。
        </small>
      </section>
      <details>
        <summary>模拟设定与训练样本</summary>
        <p>
          每轮先随机探索 80,000 人，用符合资格的训练记录拟合模型，再固定模型评估新生成的 20,000
          人。本次共 {count(sim.usable)}{' '}
          条有效训练记录。分群最优按会员阶段在训练样本中选择合法动作里平均净收益最高的一项。
        </p>
        <p>
          固定规则依次考虑加购提醒、沉默会员赠礼、临近升级邮件、菜单推送和不触达。10%
          探索在合格动作中随机选择，当前窗口不计未来学习收益。授权偏差场景仅调整各动作及自然购买的模拟概率。
        </p>
      </details>
    </div>
  )
}
