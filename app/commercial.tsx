import { SequencePanel, rows44 } from './sequence44'
import { JourneyPanel, Remote43, rows43 } from './journey43'
import { AutopilotPanel, AutopilotEditor, Supply42, rows42 } from './autopilot42'
import { AdaptivePlan, OperationPanel, operationsRows } from './operations41'
import { useState } from 'react'
import { type Program, type Policy, format, money, percent } from '@/lib/domain'
import type { commercialDemo } from '@/lib/commercial-demo'
import type { commercialCenter } from '@/lib/commercial-center'
import { ladderPlan } from '@/lib/adaptive41'
import { businessPlan } from '@/lib/commercial-plan'
import { Table, Tag, count, type Props } from './ui'

type Center = ReturnType<typeof commercialCenter>
const num = (n: number | null) => (n == null ? '—' : count(Math.round(n * 100) / 100))
const baseline = (arm: string) => (arm === 'manual' ? '人工策略' : '不触达')

export function ProgramEditor({ p, change }: { p: Policy; change: (v?: Program) => void }) {
  const cfg = p.experiment!.optimization!.intelligence!.program
  const locked = p.source === 'coffeebar_1772'
  const actions = p.actions.filter((a) => a.id !== 'no_action')
  const defaults = () =>
    actions.map(
      (a) =>
        cfg?.bank.find((v) => v.action === a.id) ?? {
          action: a.id,
          channel: a.channel ?? 'email',
          content: a.id,
          incentive: 'none',
          manualCount: 0,
        },
    )
  return (
    <div className="stack">
      <label className="row">
        <input
          type="checkbox"
          checked={!!cfg}
          onChange={(ev) =>
            change(
              ev.target.checked
                ? { bank: defaults(), manualReference: '', cadenceMinutes: 30 }
                : undefined,
            )
          }
        />
        V4.0 联合决策与商业增量
      </label>
      {cfg && (
        <label className="row">
          <input
            type="checkbox"
            checked={!!cfg.adaptive}
            onChange={(ev) =>
              change({
                ...cfg,
                adaptive: ev.target.checked || undefined,
                autopilot: ev.target.checked ? cfg.autopilot : undefined,
              })
            }
          />
          V4.1 逐人策略对照与分级学习
        </label>
      )}
      {cfg?.adaptive && (
        <small>发布后导入本轮逐人策略，核对并锁定后才能入组。已授权的人工历史分配只影响探索。</small>
      )}
      {cfg?.adaptive && <AutopilotEditor p={p} config={cfg} change={change} />}
      {cfg && !cfg.autopilot && <Plan40 plan={businessPlan(p)} adaptive={cfg.adaptive} />}
      {cfg?.adaptive && !cfg.autopilot && p.experiment?.confirmation?.mode === 'pilot' && (
        <AdaptivePlan plan={ladderPlan(p)} />
      )}
      {cfg && (
        <details>
          <summary>
            {cfg.adaptive ? '联合动作库' : '智能冷启动 3.0 与联合动作库'} · {cfg.bank.length} 种组合
          </summary>
          <div className="stack">
            <p>
              每条发送路径对应一个已配置的渠道、内容和激励组合。库存由同一激励共享。人工历史只影响探索，不计入实验结果。
            </p>
            {locked && <small>1772 只允许现有三条邮件路径。渠道、内容和激励已锁定。</small>}
            <div className="fields">
              <label>
                人工分配来源
                <input
                  maxLength={96}
                  value={cfg.manualReference}
                  onChange={(ev) => change({ ...cfg, manualReference: ev.target.value })}
                />
              </label>
              <label>
                学习间隔（分钟）
                <input
                  type="number"
                  min={5}
                  max={1440}
                  value={cfg.cadenceMinutes}
                  onChange={(ev) => change({ ...cfg, cadenceMinutes: Number(ev.target.value) })}
                />
              </label>
              <label>
                用户分层特征
                <select
                  value={cfg.segment ?? ''}
                  onChange={(ev) => change({ ...cfg, segment: ev.target.value || undefined })}
                >
                  <option value="">全部用户</option>
                  {p.features
                    .filter((f) => f.type === 'number' && !f.eligibilityOnly)
                    .map((f) => (
                      <option key={f.name}>{f.name}</option>
                    ))}
                </select>
              </label>
            </div>
            {cfg.bank.map((v, index) => {
              const patch = (edit: Partial<typeof v>) =>
                change({
                  ...cfg,
                  bank: cfg.bank.map((a, j) =>
                    j === index || ('stock' in edit && a.incentive === v.incentive)
                      ? { ...a, ...edit }
                      : a,
                  ),
                })
              return (
                <div className="stack exp-interim" key={v.action}>
                  <strong>
                    {actions.find((a) => a.id === v.action)?.name} · {v.action}
                  </strong>
                  <div className="fields">
                    {(['channel', 'content', 'incentive'] as const).map((k) => (
                      <label key={k}>
                        {{ channel: '渠道', content: '内容', incentive: '激励' }[k]}
                        <input
                          readOnly={
                            locked ||
                            (k === 'channel' && !!actions.find((a) => a.id === v.action)?.channel)
                          }
                          value={v[k]}
                          maxLength={48}
                          onChange={(ev) =>
                            patch({
                              [k]: ev.target.value,
                              ...(k === 'incentive' &&
                                ev.target.value === 'none' && { stock: undefined }),
                            })
                          }
                        />
                      </label>
                    ))}
                    <label>
                      激励库存
                      <input
                        type="number"
                        disabled={v.incentive === 'none'}
                        placeholder="不限"
                        min="0"
                        value={v.stock ?? ''}
                        onChange={(ev) =>
                          patch({ stock: ev.target.value === '' ? undefined : Number(ev.target.value) })
                        }
                      />
                    </label>
                    <label>
                      人工历史分配人数
                      <input
                        type="number"
                        min="0"
                        value={v.manualCount}
                        onChange={(ev) => patch({ manualCount: Number(ev.target.value) })}
                      />
                    </label>
                  </div>
                </div>
              )
            })}
            <div className="row">
              <button type="button" onClick={() => change({ ...cfg, bank: defaults() })}>
                同步当前路径
              </button>
              <small>
                标识使用英文、数字或下划线，以字母开头。none 代表无优惠。修改组合后需重新核准。
              </small>
            </div>
          </div>
        </details>
      )}
    </div>
  )
}
export function Plan40({
  plan: v,
  adaptive,
}: {
  plan: ReturnType<typeof businessPlan>
  adaptive?: boolean
}) {
  return (
    <div className="stack exp-interim">
      <strong>智能冷启动 {adaptive ? '4.0' : '3.0'} · 入组可行性</strong>
      <p>
        预计最多入组 {count(v.max)} 人，期内成熟 {count(v.mature)} 人。
        {v.target != null && (
          <>
            按计划至少需 {count(v.target)} 人，还差 {num(v.gap)} 人。
          </>
        )}{' '}
        {v.advice}。
      </p>
      {v.budget != null && (
        <small>
          若合格流量充足，按本期长度满批周转，至少需要同时容纳 {num(v.parallel)} 人，按当前单人风险估值需{' '}
          {money(v.budget)} 在途额度。只用于容量估算，不会调整预算。
        </small>
      )}
    </div>
  )
}
export function CenterPanel({
  data: v,
  open,
  b,
  post,
}: {
  data: Center
  b?: Props['b']
  post?: Props['post']
  open?: (version: string) => void
}) {
  const [arm, set] = useState('manual')
  const d = v.pairs.find((x) => x.against === arm) ?? v.pairs[0],
    a = v.counts
  const cycle = v.cycle
  return (
    <section className="stack exp-guard">
      <div className="between">
        <strong>
          {v.sequence
            ? 'V4.4 · 商业增量效果中心 5.0'
            : v.journey
              ? 'V4.3 · 商业增量效果中心 4.0'
              : v.autonomous
                ? 'V4.2 · 商业增量效果中心 3.0'
                : v.operations
                  ? 'V4.1 · 商业增量效果中心 2.0'
                  : 'V4.0 · 商业增量效果中心'}
        </strong>
        <Tag tone={v.approved ? 'green' : 'orange'}>
          {v.simulation ? '合成数据 · 禁止真实放量' : v.action}
        </Tag>
      </div>
      <div className="row">
        {v.pairs.map((x) => (
          <button
            key={x.against}
            aria-pressed={d === x}
            className={d === x ? 'primary' : ''}
            onClick={() => set(x.against)}
          >
            AI 对{baseline(x.against)}
          </button>
        ))}
      </div>
      <div className="v400-summary">
        {[
          ['新增转化人数', num(d?.conversions)],
          ['增量收入', money(d?.revenue)],
          ['增量净收益', money(d?.net)],
          ['增量 ROI', percent(d?.roi ?? null)],
        ].map(([title, value]) => (
          <div key={title}>
            {title}
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <small>
        {v.contest
          ? '竞争轮请查看下方挑战者与冠军的独立比较。'
          : d?.net == null
            ? '等待三组执行核验、观察窗口和最终账单。缺失数据保留为空。'
            : '按 AI 组人数折算。额外成本非正或不稳定时不报告 ROI。'}{' '}
        {d?.interval && (
          <>
            分层人均净收益差区间 {money(d.interval.low)} ～ {money(d.interval.high)}。
          </>
        )}{' '}
        {!v.approved && '当前结果不作为正式放量授权。'}
      </small>
      <div className="exp-interim">
        入组 {count(a.assigned)} 人 · 已发送 {count(a.sent)} 人 · 确认送达 {count(a.delivered)} 人 ·
        已核实点击 {num(a.clicked)} 人 · 转化 {num(a.converted)} 人 · 已结算 {count(a.ledger)} 人 · AI
        主动免触达 {count(a.strategicSilence)} 人
      </div>
      {v.sequence && <SequencePanel v={v.sequence} />}
      {v.journey && <JourneyPanel v={v.journey} simulation={v.simulation} />}
      {v.journey && !v.simulation && v.operations?.draft.project === 1772 && b && post && (
        <Remote43 b={b} post={post} key={b.id} />
      )}
      {v.autonomous && (
        <AutopilotPanel v={v.autonomous} manual={arm === 'manual'} simulation={v.simulation} />
      )}
      {v.operations && <OperationPanel center={v} arm={arm} b={b} post={post} />}
      {v.clickThrough > 0 && (
        <small>点击回执已同步至 {format(v.clickThrough)}，只计可关联原消息的去重用户。</small>
      )}
      {cycle && (
        <div className="between">
          <small>
            自动学习 · {cycle.status} · {cycle.model} · {count(cycle.trained)} 条样本 · 待补偿{' '}
            {cycle.pending} 批 · 下次 {format(cycle.next)} {cycle.error}
          </small>
          {cycle.candidate && open && (
            <button onClick={() => open(cycle.candidate!.version)}>打开独立确认草稿</button>
          )}
        </div>
      )}
      {!!v.issues.length && (
        <details>
          <summary>待处理 {v.issues.length} 项</summary>
          <ul>
            {v.issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </details>
      )}
      <details open={v.simulation}>
        <summary>联合动作与人群表现</summary>
        <Table heads={['渠道', '内容', '激励', '可用库存', 'AI 分配', '核实点击', '组内净收益']}>
          {v.bank.map((x) => (
            <tr key={x.action}>
              <td>{x.channel}</td>
              <td>{x.content}</td>
              <td>{x.incentive}</td>
              <td>{x.remaining == null ? '不限' : count(x.remaining)}</td>
              <td>{count(x.assigned)}</td>
              <td>{v.clickThrough ? count(x.clicked) : '—'}</td>
              <td>{money(x.net)}</td>
            </tr>
          ))}
        </Table>
        {!!v.segments.length && (
          <Table heads={[v.segment ?? '人群', 'AI 组', '人工组', '人均净收益差']}>
            {v.segments.map((x) => (
              <tr key={x.name}>
                <td>{x.name}</td>
                <td>{x.ai}</td>
                <td>{x.manual}</td>
                <td>{money(x.delta)}</td>
              </tr>
            ))}
          </Table>
        )}
        <small>
          动作金额是实际分配用户的账面合计，不能解释为动作增量。人群按特征上限的一半划分，任一比较组少于
          30 人时隐藏差值，分段结果仅供诊断。
        </small>
      </details>
      {!v.autonomous && !v.simulation && v.operations && !v.operations.modelFrozen && (
        <AdaptivePlan plan={v.operations.plan} />
      )}
      {v.autonomous && !v.simulation && !v.operations?.modelFrozen && <Supply42 v={v.autonomous.plan} />}
      {!v.autonomous && !v.simulation && <Plan40 plan={v.plan} adaptive={!!v.operations} />}
    </section>
  )
}
export function commercialRows(v: Center) {
  return [
    [],
    ...(v.sequence ? rows44(v.sequence) : []),
    ...(v.journey ? rows43(v.journey) : []),
    ...(v.autonomous ? rows42(v.autonomous) : []),
    ...(v.operations ? operationsRows(v.operations) : []),
    [
      v.sequence
        ? 'V4.4 商业增量效果中心 5.0'
        : v.journey
          ? 'V4.3 商业增量效果中心 4.0'
          : v.autonomous
            ? 'V4.2 商业增量效果中心 3.0'
            : v.operations
              ? 'V4.1 商业增量效果中心 2.0'
              : 'V4.0 商业增量效果中心',
      v.simulation ? '模拟数据' : '联调环境',
      v.action,
    ],
    [
      '相对基线',
      '新增转化',
      '增量收入（分）',
      '增量成本（分）',
      '增量净收益（分）',
      '增量 ROI',
      '人均下界（分）',
      '人均上界（分）',
    ],
    ...v.pairs.map((x) => [
      baseline(x.against),
      x.conversions,
      x.revenue,
      x.cost,
      x.net,
      x.roi,
      x.interval?.low,
      x.interval?.high,
    ]),
    ['已发送', '确认送达', '点击', '结算', 'AI 主动免触达'],
    [v.counts.sent, v.counts.delivered, v.counts.clicked, v.counts.ledger, v.counts.strategicSilence],
    ['路径', '渠道', '内容', '激励', 'AI 分配', '核实点击', '组内净收益（分）'],
    ...v.bank.map((x) => [
      x.action,
      x.channel,
      x.content,
      x.incentive,
      x.assigned,
      v.clickThrough ? x.clicked : null,
      x.net,
    ]),
    [v.segment ?? '人群', 'AI', '人工', '人均差（分，描述性）'],
    ...v.segments.map((x) => [x.name, x.ai, x.manual, x.delta]),
  ]
}

export function CommercialExercise({
  post,
  adaptive,
  autonomous,
  journey,
  sequence,
}: Pick<Props, 'post'> & {
  adaptive?: boolean
  autonomous?: boolean
  journey?: boolean
  sequence?: boolean
}) {
  const [result, set] = useState<ReturnType<typeof commercialDemo>>()
  const [busy, wait] = useState(false)
  return (
    <section className="exp-guard stack">
      <div className="between">
        <strong>
          {sequence
            ? 'V4.4 · 多步决策与增量验证演练'
            : journey
              ? 'V4.3 · 全策略增量验证演练'
              : autonomous
                ? 'V4.2 · 自主执行与增量验证演练'
                : adaptive
                  ? 'V4.1 · 逐人策略与分级学习演练'
                  : 'V4.0 · 联合决策与独立验证'}
        </strong>
        <button
          disabled={busy}
          onClick={async () => {
            wait(true)
            try {
              set(
                await post<ReturnType<typeof commercialDemo>>(
                  'experiments/rehearse',
                  {
                    version: sequence
                      ? 'v440'
                      : journey
                        ? 'v430'
                        : autonomous
                          ? 'v420'
                          : adaptive
                            ? 'v410'
                            : 'v400',
                  },
                  '',
                  false,
                ),
              )
            } finally {
              wait(false)
            }
          }}
        >
          {busy
            ? '正在验证…'
            : sequence
              ? '演练多步决策'
              : journey
                ? '演练全策略决策'
                : autonomous
                  ? '演练自主决策'
                  : adaptive
                    ? '演练逐人策略对照'
                    : '演练商业增量'}
        </button>
      </div>
      <small>独立合成实验，模拟预设用户偏好、订单与点击，仅用于检查策略和财务计算。</small>
      {result && (
        <>
          <p>
            探索轮 {count(result.assigned)} 人，人工历史辅助 {result.manual} 次，联合采样 {result.joint}{' '}
            次，留出验证 {result.offline} 人。两类用户分别推荐 {result.scores.join('、')}。
          </p>
          <CenterPanel data={result.center} />
          {result.trial44 && (
            <details className="exp-interim">
              <summary>独立多步演练 · 60 小时观察</summary>
              <small>另取 1,000 名模拟用户，预设不同次数的响应率，独立于上方确认轮。</small>
              <SequencePanel v={result.trial44} />
            </details>
          )}
        </>
      )}
    </section>
  )
}
