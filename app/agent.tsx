import { objectiveLabel } from './path-modes'
import { pricing } from '@/lib/profit'
import {
  PopulationPicker,
  sample,
  SimulationPanel,
  narrative,
  type Selection,
} from './strategy-simulation'
import type { Simulation } from '@/lib/agent/simulation'
import { sampleLimit } from '@/lib/agent/populations'
import type { Plan } from '@/lib/agent/plan'
import { RuleSummary } from './constraints'
import { emptyUsage } from '@/lib/constraints'
import { useEffect, useRef, useState, useMemo } from 'react'
import {
  Users,
  ChartColumn,
  ChevronDown,
  ArrowUp,
  ArrowUpRight,
  CircleCheck,
  CornerDownLeft,
  Gift,
  MessageSquarePlus,
  RotateCcw,
  Sprout,
  Sparkles,
} from 'lucide-react'
import {
  connectionName,
  example,
  percent,
  money,
  windowSummary,
  type Draft,
  type Evaluation,
  type Row,
} from '@/lib/domain'
import { inputs, outputs } from '@/lib/agent/connectors'
import type { Proposal, Reply } from '@/lib/agent/plan'
import { explanations, modeNames } from '@/lib/paths'
import { metrics } from '@/lib/metrics'
import { Inputs, Ranking } from './strategies'
import { colors, Modal, type Props } from './ui'
import './agent.css'

const starters = [
  {
    icon: RotateCcw,
    title: '召回沉默玩家',
    text: '召回连续 7 天未登录的玩家，个性化选择 Push 或短信，观察 72 小时内的登录。每人每周最多触达 2 次，短信每天预算 5 元，每条 0.05 元。用选定人群试算。',
  },
  {
    icon: Sprout,
    title: '提升新手激活',
    text: '通过 CSV 批量导入新用户，在站内信和 Push 之间智能分配流量，目标是 24 小时内完成新手引导。',
  },
  {
    icon: Gift,
    title: '促进首次付费',
    text: '按用户分段个性化选择 Webhook 或邮件，提升 48 小时内的首充率，同步到 TA 分群。',
  },
]
type Turn = { message: string; reply: string }

function describe(next: Proposal, previous?: Proposal) {
  const { plan, config } = next
  const actions = config.actions
    .filter((a) => a.condition)
    .map((a) => a.name)
    .join('、')
  if (!previous) {
    const goal = plan.revenue
      ? objectiveLabel(plan.revenue) +
        '，单次决策的训练上限为 ' +
        money(plan.revenue.capCents) +
        '。请在事件反馈中提供 amount_cents。'
      : explanations[plan.algorithm]
    return '已生成「' + plan.name + '」。' + goal + '已用示例账号试算。'
  }
  const old = previous.plan
  const updates = [
    old.revenue?.uplift && !plan.revenue?.uplift && '已关闭因果增量决策',
    JSON.stringify(old.revenue) !== JSON.stringify(plan.revenue) &&
      (plan.revenue
        ? objectiveLabel(plan.revenue) + '，训练上限 ' + money(plan.revenue.capCents)
        : '按转化率选路'),
    old.multiTouch?.lookbackHours !== plan.multiTouch?.lookbackHours &&
      (plan.multiTouch
        ? '多触点回看 ' + plan.multiTouch.lookbackHours + ' 小时，需导入执行回执'
        : '已关闭多触点上下文'),
    old.name !== plan.name && '名称改为「' + plan.name + '」',
    old.audience !== plan.audience && '人群改为' + plan.audience,
    old.event !== plan.event && '目标改为 ' + plan.event,
    (old.hours !== plan.hours ||
      JSON.stringify(old.attributionFrom) !== JSON.stringify(plan.attributionFrom) ||
      JSON.stringify(old.attributionHours) !== JSON.stringify(plan.attributionHours)) &&
      '归因窗口改为 ' + windowSummary(config),
    old.channels.join() !== plan.channels.join() && '候选渠道为 ' + actions,
    old.algorithm !== plan.algorithm && '改用' + modeNames[plan.algorithm],
    old.features.join() !== plan.features.join() && '已调整评分特征',
    old.input !== plan.input && '输入改为 ' + inputs[plan.input].label,
    old.output !== plan.output && '输出改为 ' + outputs[plan.output].label,
    JSON.stringify(old.rules) !== JSON.stringify(plan.rules) && '已更新决策约束',
    old.constraints !== plan.constraints && '已更新外部约束备注',
  ].filter(Boolean)
  return updates.length
    ? updates.join('，') + '。已重新试算。'
    : '方案没有变化。请说明要修改的渠道、目标或观察窗口。'
}
function Trial({
  proposal,
  simulation,
  post,
  close,
}: {
  proposal: Proposal
  simulation: boolean
  post: Props['post']
  close: () => void
}) {
  const { config } = proposal
  const [extra, simulate] = useState(emptyUsage)
  const [row, setRow] = useState<Row>(example(config))
  const [result, setResult] = useState<Evaluation | undefined>(proposal.preview)
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="样本试算" close={close} wide>
      <p>使用初始模型和固定种子 42。试算不会保存决策或同步名单。</p>
      <fieldset disabled={busy} className="stack trial-inputs">
        <Inputs
          p={config}
          row={row}
          set={(v) => {
            setRow(v)
            setResult(undefined)
          }}
        />
        {simulation && (config.rules?.frequency || !!config.rules?.budgets.length) && (
          <>
            <small>以下模拟用量会叠加到当前记录，仅用于本次试算。</small>
            <div className="fields">
              {config.rules?.frequency && (
                <label>
                  额外触达次数
                  <input
                    type="number"
                    min={0}
                    value={extra.contacts}
                    onChange={(e) => {
                      simulate({ ...extra, contacts: +e.target.value })
                      setResult(undefined)
                    }}
                  />
                </label>
              )}
              {config.rules?.budgets.map((b) => (
                <label key={b.action}>
                  {config.actions.find((a) => a.id === b.action)?.name}额外已用（分）
                  <input
                    type="number"
                    min={0}
                    value={extra.spent[b.action] ?? 0}
                    onChange={(e) => {
                      simulate({ ...extra, spent: { ...extra.spent, [b.action]: +e.target.value } })
                      setResult(undefined)
                    }}
                  />
                </label>
              ))}
            </div>
          </>
        )}
        <div>
          <button
            className="primary"
            onClick={async () => {
              setBusy(true)
              setResult(
                await post<Evaluation>(
                  'decide',
                  { config, features: row, seed: 42, simulatedUsage: simulation ? extra : undefined },
                  '',
                  false,
                ),
              )
              setBusy(false)
            }}
          >
            重新试算
          </button>
        </div>
      </fieldset>
      {result && <Ranking p={config} result={result} />}
    </Modal>
  )
}
export default function Agent({ s, b, post, go, onSaved }: Props & { onSaved: (draft: Draft) => void }) {
  const connections = s.connections.filter((c) => c.enabled)
  const [connection, select] = useState(connections[0]?.id ?? '')
  const [consent, allow] = useState(false)
  const [message, write] = useState('')
  const [turns, update] = useState<Turn[]>([])
  const [pending, remember] = useState<Turn[]>([])
  const [proposal, setProposal] = useState<Proposal>()
  const [busy, setBusy] = useState<'planning' | 'saving' | 'simulating'>()
  const [population, selectPopulation] = useState<Selection>(sample)
  const [picking, pick] = useState<'sample' | 'csv'>()
  const [initial, setInitial] = useState<Plan>()
  const [prior, setPrior] = useState<Plan>()
  const [report, display] = useState<{ data: Simulation; base?: Plan; label?: string }>()
  const [error, warn] = useState('')
  function changePopulation(next: Selection) {
    selectPopulation(next)
    display(undefined)
    warn('')
    pick(undefined)
  }
  async function run(plan: Plan, selection: Selection, base?: Plan, label?: string) {
    setBusy('simulating')
    const data = await post<Simulation>(
      'agent/simulate',
      { plan, source: selection.source, baseline: base },
      '',
      false,
    )
    if (!data) {
      const text = '试算未完成。请检查试算人群的字段、授权列和格式后重试。'
      warn(text)
      display(undefined)
      return text
    }
    display({ data, base, label })
    warn('')
    return narrative(data, label)
  }
  async function direct(compare: 'none' | 'previous' | 'initial') {
    if (!proposal || busy) return
    const base = compare === 'initial' ? initial : compare === 'previous' ? prior : undefined
    const label = compare === 'initial' ? '初版' : '上版'
    const reply = await run(proposal.plan, population, base, base ? label : undefined)
    update([...turns, { message: base ? '用当前人群与' + label + '对比' : '用当前人群试算', reply }])
    setBusy(undefined)
  }
  const [trial, show] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [turns])
  const ready =
    !!message.trim() &&
    !busy &&
    (!connection || (consent && connections.some((c) => c.id === connection)))
  function fill(text: string) {
    write(text)
    textarea.current?.focus()
  }
  async function send() {
    if (!ready) return
    setBusy('planning')
    const reply = await post<Reply>(
      'agent/plan',
      {
        message,
        previous: proposal?.plan,
        pending,
        population: { kind: population.source.kind, size: population.size, active: !!report },
        ...(connection ? { connection, consent } : {}),
      },
      '',
      false,
    )
    if (!reply) {
      setBusy(undefined)
      return
    }
    if ('question' in reply) {
      const turn = { message, reply: reply.question }
      update([...turns, turn])
      remember([...pending, turn].slice(-4))
    } else {
      const intent = reply.simulation
      const changed = !!proposal && JSON.stringify(proposal.plan) !== JSON.stringify(reply.plan)
      const previous = changed ? proposal.plan : prior
      if (changed) setPrior(proposal.plan)
      if (!initial) setInitial(reply.plan)
      remember([])
      setProposal(reply)
      warn('')
      let response = describe(reply, proposal)
      if (intent || report) {
        let selected = population
        const size = intent?.size
        if (intent?.source === 'csv' && selected.source.kind !== 'csv') {
          response = '请上传 CSV 并选择该人群，再发「试算」。策略已保留。'
          display(undefined)
          pick('csv')
        } else if (size != null && (size > sampleLimit || size < 1)) {
          response = '模拟人数支持 1 至 10,000。请选择合适的人数再试算。'
          display(undefined)
        } else {
          if (
            intent?.source === 'sample' ||
            (size != null && intent?.source !== 'csv' && population.source.kind === 'sample')
          ) {
            selected = sample(size ?? (population.source.kind === 'sample' ? population.size : 1000))
            selectPopulation(selected)
          }
          const wantInitial = intent?.compare === 'initial'
          const base =
            previous && intent?.compare !== 'none' ? (wantInitial ? initial : previous) : undefined
          const label = base ? (wantInitial ? '初版' : '上版') : undefined
          const answer = await run(reply.plan, selected, base, label)
          response =
            answer +
            (!base && intent && intent.compare !== 'none' ? ' 暂无历史方案，调整策略后即可比较。' : '')
        }
      } else display(undefined)
      update([...turns, { message, reply: response }])
    }
    setBusy(undefined)
    write('')
  }
  async function save() {
    if (!proposal || busy) return
    setBusy('saving')
    const draft = await post<Draft>(
      'policies',
      { revision: 0, config: proposal.config },
      '已保存草稿，请核对配置',
    )
    setBusy(undefined)
    if (draft) onSaved(draft)
  }
  const m = useMemo(() => (b ? metrics(s) : undefined), [b, s])
  return (
    <section className={'planner' + (proposal ? ' has-plan' : '')}>
      <div className="planner-chat">
        {turns.length ? (
          <>
            <div className="between">
              <h2>策略对话</h2>
              <button
                disabled={!!busy}
                className="text"
                onClick={() => {
                  changePopulation(sample())
                  setInitial(undefined)
                  setPrior(undefined)
                  update([])
                  remember([])
                  setProposal(undefined)
                  write('')
                  allow(false)
                }}
              >
                <MessageSquarePlus />
                新对话
              </button>
            </div>
            <div role="log" ref={log} className="planner-log">
              {turns.map((t, i) => (
                <div key={i}>
                  <p>{t.message}</p>
                  <div>
                    <Sparkles size={17} />
                    <p>{t.reply}</p>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="planner-intro">
            <svg width="92" height="48" viewBox="0 0 92 48" fill="none" aria-hidden>
              <path
                d="M9 24H29C48 24 39 6 59 6H80M29 24H80M29 24C48 24 39 42 59 42H80"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <circle cx="9" cy="24" r="5" fill="currentColor" />
              {colors.slice(0, 3).map((color, i) => (
                <circle key={color} cx="80" cy={6 + i * 18} r="5.5" fill={color} />
              ))}
            </svg>
            <h2>今天想提升哪个指标？</h2>
            <p>描述人群、渠道和目标，试算覆盖与消耗，再比较不同方案。</p>
          </div>
        )}
        <div className="sim-controls">
          <button
            className="sim-select"
            disabled={!!busy}
            onClick={() => pick(population.source.kind)}
            aria-label="选择试算人群"
          >
            <Users />
            试算人群 · <span>{population.name}</span>
            {population.size.toLocaleString('en-US')} 人<ChevronDown />
          </button>
          {proposal && (
            <button
              disabled={!!busy || !!pending.length || !!message.trim()}
              onClick={() => direct(prior ? 'previous' : 'none')}
            >
              <ChartColumn />
              {prior ? '对比上版' : '策略模拟'}
            </button>
          )}
        </div>
        {picking && (
          <PopulationPicker
            selected={population}
            initialKind={picking}
            apply={changePopulation}
            close={() => pick(undefined)}
          />
        )}
        <form
          className="planner-composer"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <textarea
            aria-label="营销需求"
            value={message}
            disabled={!!busy}
            maxLength={1500}
            rows={3}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder={
              proposal
                ? '例如，试算这套策略，或把短信预算减半和上版对比…'
                : '例如，帮我召回 7 天未登录的玩家，优先使用 Push 和邮件…'
            }
          />
          <div className="between">
            <select
              aria-label="规划模型"
              disabled={!!busy}
              value={connection}
              onChange={(e) => {
                select(e.target.value)
                allow(false)
              }}
            >
              <option value="">本地规则 · 无需密钥</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {connectionName(c)}
                </option>
              ))}
            </select>
            <button
              className="primary square"
              aria-label={proposal ? '更新方案' : '生成方案'}
              title="发送需求"
              disabled={!ready}
            >
              <ArrowUp />
            </button>
          </div>
        </form>
        <div className="planner-help">
          {connection ? (
            <label className="row">
              <input
                type="checkbox"
                disabled={!!busy}
                checked={consent}
                onChange={(e) => allow(e.target.checked)}
              />
              允许将需求、待澄清内容、上次方案及人群类型和规模发送给模型，可能计费。CSV 明细不外发。
            </label>
          ) : (
            <small>
              本地规则仅支持常见召回、激活和首充需求。{' '}
              <button disabled={!!busy} className="text" onClick={() => go(6)}>
                配置大模型
                <ArrowUpRight />
              </button>
            </small>
          )}
        </div>
        <div aria-live="polite">
          {busy === 'planning' && <p>正在解析需求并试算候选路径…</p>}
          {busy === 'simulating' && <p>正在逐人试算渠道分配与预算…</p>}
          {error && (
            <p role="alert" className="sim-error">
              {error}
            </p>
          )}
        </div>
        {!turns.length && (
          <div className="planner-starters">
            {starters.map(({ icon: Icon, title, text }) => (
              <button key={title} disabled={!!busy} onClick={() => fill(text)}>
                <Icon />
                <span>
                  {title}
                  <small>{text}</small>
                </span>
                <CornerDownLeft />
              </button>
            ))}
          </div>
        )}
        {m && !turns.length && (
          <details className="planner-insights">
            <summary>
              查看当前策略表现 · {b.config.name} V{b.version}
            </summary>
            <p>
              本版本已结算 {m.settled} 人，转化 {m.success} 人，转化率 {percent(m.mean)}。
              {m.revenue &&
                '总收入 ' +
                  money(m.revenue.totalCents) +
                  '，结算人均 ' +
                  money(m.revenue.perSettledCents) +
                  '。'}
              {m.profit &&
                '已计费用 ' +
                  money(m.profit.costs.totalCents) +
                  '，净收益 ' +
                  money(m.profit.netCents) +
                  '，待确认 ' +
                  m.profit.pending +
                  ' 条。'}
              {b.config.revenue?.uplift &&
                objectiveLabel(b.config.revenue) + '。预计增量相对不触达计算，需单独验证实际增量。'}
              {m.payGuard?.gap != null &&
                '付费率约束评估样本 ' +
                  m.payGuard.eligible +
                  ' 次，实际 ' +
                  percent(m.payGuard.actual) +
                  '，同期平均下限 ' +
                  percent(m.payGuard.floor) +
                  '。'}
              {b.config.revenue?.payGuard?.autoCorrect &&
                m.payGuard &&
                '已应用付费率纠偏 ' + m.payGuard.correcting + ' 次。'}
              {!!m.payGuard?.adaptiveCount &&
                '动态纠偏平均生效上限 ' +
                  percent(m.payGuard.averageLimitBps / 10000) +
                  '，最高 ' +
                  percent(m.payGuard.maxLimitBps / 10000) +
                  '。'}
              {b.config.revenue?.payGuard?.maxCorrectionLossBps != null &&
                m.payGuard &&
                '受净收益损失上限影响，降低纠偏幅度 ' +
                  m.payGuard.reduced +
                  ' 次，改用低成本组合 ' +
                  m.payGuard.substituted +
                  ' 次。'}
              {m.waiting || m.unconfirmed
                ? '建议先核对 ' + m.waiting + ' 条待补数据和 ' + m.unconfirmed + ' 条未确认回写。'
                : !b.config.experiment && '评估增量请对比 Hermes 中的人工策略组。'}
            </p>
            {b.config.experiment && (
              <button className="text" onClick={() => go(9)}>
                查看三组增量报告
                <ArrowUpRight />
              </button>
            )}
            <button className="text" onClick={() => go(0)}>
              查看模型分析
              <ArrowUpRight />
            </button>
          </details>
        )}
      </div>
      {proposal && (
        <div className="planner-result">
          <div className="between">
            <h2>{proposal.plan.name}</h2>
            <small>方案预览 · 未保存</small>
          </div>
          {report && (
            <>
              <SimulationPanel
                data={report.data}
                base={report.base}
                label={report.label}
                plan={proposal.plan}
                source={population}
              />
              {prior && initial && (
                <div className="row">
                  <button
                    disabled={!!busy || !!pending.length || !!message.trim()}
                    onClick={() => direct('initial')}
                  >
                    对比初版
                  </button>
                  <button
                    disabled={!!busy || !!pending.length || !!message.trim()}
                    onClick={() => direct('none')}
                  >
                    仅试算当前方案
                  </button>
                </div>
              )}
            </>
          )}
          <details key={report ? 'simulated' : 'strategy'} open={!report} className="sim-summary">
            <summary>当前策略与单人试算</summary>
            <dl>
              <dt>目标人群</dt>
              <dd>{proposal.plan.audience}</dd>
              <dt>转化目标</dt>
              <dd>
                {proposal.plan.event} · {windowSummary(proposal.config)}
                {proposal.plan.revenue &&
                  ' · ' +
                    objectiveLabel(proposal.plan.revenue) +
                    '，训练上限 ' +
                    money(proposal.plan.revenue.capCents) +
                    '，事件需含 amount_cents'}
                {proposal.plan.revenue?.uplift && (
                  <small>
                    试算使用空模型，常规分配会先选择不触达。请同时回传触达与不触达用户的付款事件。
                  </small>
                )}
                {proposal.plan.multiTouch &&
                  ' · 多触点回看 ' + proposal.plan.multiTouch.lookbackHours + ' 小时，需导入执行回执'}
              </dd>
              {proposal.plan.revenue?.costs && (
                <>
                  <dt>每条路径成本</dt>
                  <dd>
                    {proposal.config.actions
                      .filter((a) => a.id !== 'no_action')
                      .map((a) => {
                        const c = pricing(proposal.config, a.id)
                        return (
                          <div key={a.id}>
                            {a.name} · 短信 {money(c.smsCents)} · 渠道 {money(c.channelCents)} · 券{' '}
                            {money(c.couponCents)} · 礼包 {money(c.giftCents)}（按
                            {c.giftOn === 'contact' ? '触达' : '付费'}）·{' '}
                            {c.billing === 'activation'
                              ? '决策生效'
                              : c.billing === 'sent'
                                ? '实际发送'
                                : '归因开始'}
                            计费
                          </div>
                        )
                      })}
                    <small>模拟预算只统计预算预占。实际净收益请在支付反馈后查看。</small>
                  </dd>
                </>
              )}
              <dt>数据输入</dt>
              <dd>{inputs[proposal.plan.input].label}</dd>
              <dt>决策输出</dt>
              <dd>{outputs[proposal.plan.output].label}</dd>
              <dt>算法</dt>
              <dd>
                {modeNames[proposal.plan.algorithm]}
                {proposal.plan.features.length > 0 && ' · ' + proposal.plan.features.join('、')}
              </dd>
            </dl>
            <RuleSummary p={proposal.config} />
            <h3>候选路径</h3>
            <ul>
              {proposal.config.actions.map((a, i) => (
                <li key={a.id}>
                  <i style={{ background: colors[i] }} />
                  {a.name}
                  <small>
                    {a.condition || (proposal.config.audienceSync ? '无合格渠道时跳过' : '可主动选择')}
                  </small>
                </li>
              ))}
            </ul>
            <div className="between">
              <span className="row">
                <CircleCheck size={17} />
                示例 P007 选中{' '}
                {proposal.config.actions.find((a) => a.id === proposal.preview.action)?.name}
              </span>
              <button className="text" disabled={!!busy} onClick={() => show(true)}>
                查看试算
                <ArrowUpRight />
              </button>
            </div>
            <div className="agent-brief">
              <p>仅列出的决策约束参与过滤。其余人群要求请在上游筛选。</p>
              {proposal.plan.constraints && <p>尚需外部配置 · {proposal.plan.constraints}</p>}
              <small>请核对事件 ID 和资格字段。保存草稿不会发布或触达用户。</small>
            </div>
          </details>
          <button
            className="primary"
            disabled={!!busy || !!pending.length || !!message.trim()}
            onClick={save}
          >
            {busy === 'saving' ? '保存中…' : '保存草稿并编辑'}
          </button>
          {(message.trim() || pending.length > 0) && (
            <small>请先提交调整或回答追问，预览仍为上次方案。</small>
          )}
          {trial && (
            <Trial
              simulation={s.env === 'simulation'}
              proposal={proposal}
              post={post}
              close={() => show(false)}
            />
          )}
        </div>
      )}
    </section>
  )
}
