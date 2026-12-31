import { GuardEditor, GuardDecision } from './pay-guard'
import { UpliftEditor, UpliftDecision } from './uplift'
import { LearningDecision } from './adaptive-learning'
import { ConversionUpliftAudit, upliftModes } from './conversion-uplift'
import { jointVersion } from './v250'
import { CostEditor, breakdown } from './profit'
import { RuleEditor, RuleSummary } from './constraints'
import { MonitorEditor } from './monitoring'
import {
  defaultExperiment,
  ExperimentEditor,
  experimentIssue,
  ExperimentPlan,
} from './experiment-editor'
import { isCoffeebarExperiment, experimentPopulationPrefix } from '@/lib/coffeebar-v310'
import { statusNames } from '@/lib/drift'
import { useState, useEffect } from 'react'
import { DecisionPicker, objectiveLabel } from './path-modes'
import { audiencePolicy, isLearningMode, journeyPolicy, modeNames, routeValue } from '@/lib/paths'
import { Settings } from './models'
import { Copy, ChevronRight } from 'lucide-react'
import {
  algos,
  inputFeatures,
  providers,
  example,
  experimentArms,
  format,
  halfLifeDays,
  hour,
  windowHours,
  windowSummary,
  upliftRequirement,
  anchorNames,
  type Anchor,
  percent,
  defaultCapCents,
  defaultDropBps,
  money,
  template,
  type Policy,
  type Row,
  type Evaluation,
  type Draft,
  type LearningPreview,
  type WarmPreview,
  type Binding,
} from '@/lib/domain'
import { Modal, Select, Table, Tag, type Props } from './ui'
export function Inputs({ p, row, set }: { p: Policy; row: Row; set: (r: Row) => void }) {
  const fields = inputFeatures(p)
  return (
    <div className="fields">
      {[p.identity, ...fields.map((f) => f.name)].map((k, i) => {
        const f = fields[i - 1],
          v = String(row[k] ?? ''),
          update = (value: string) => set({ ...row, [k]: value })
        return (
          <label key={k + i}>
            {k}
            {!f || f.required ? ' *' : ''}
            {!f || f.type === 'number' ? (
              <input value={v} onChange={(e) => update(e.target.value)} />
            ) : (
              <Select
                value={v}
                onChange={update}
                options={{
                  '': '未提供',
                  ...(f.type === 'bool'
                    ? { true: '是', false: '否' }
                    : Object.fromEntries(f.values.map((s) => [s, s]))),
                }}
              />
            )}
          </label>
        )
      })}
    </div>
  )
}
function ColdStartAudit({ p, result }: { p: Policy; result: Evaluation }) {
  if (result.adaptiveLearning) return <LearningDecision p={p} a={result.adaptiveLearning} />
  if (result.conversionUplift) return <ConversionUpliftAudit p={p} audit={result.conversionUplift} />
  const audit = result.coldStart
  if (!audit) return null
  const { adaptive, mode } = audit
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  return (
    <div>
      {adaptive && (
        <>
          <strong>自适应冷启动</strong>
          <p>
            {p.algorithm === 'contextual' ? '画像完整度 ' + percent(adaptive.coverage) : '全局策略'}　
            决策置信度 {percent(adaptive.confidence)}
          </p>
          <p>
            模型接管概率 {percent(adaptive.releasePercent / 100)}　 保护期探索概率{' '}
            {percent(adaptive.explorePercent / 100)}
          </p>
          <small>置信度反映当前决策证据的充分程度。探索概率仅适用于未交由模型选路的用户。</small>
        </>
      )}
      <p>
        本轮 AI 反馈 {audit.samples} 人，转化 {audit.converted} 人。
        {
          {
            missing: '画像缺失，继续保护。',
            samples: '有效样本不足。',
            no_conversion: '尚未观察到转化。',
            ready: mode === 'released' ? '已放开模型选路。' : '已达到门槛，本次仍受保护。',
          }[audit.reason]
        }
        人工基准为{name(audit.baseline)}，
        {adaptive?.candidate
          ? '按估计均值推荐' +
            name(adaptive.candidate) +
            '，原始抽样结果为' +
            name(audit.proposed) +
            '。'
          : '模型原建议为' + name(audit.proposed) + '。'}
      </p>
    </div>
  )
}

export function Ranking({ p, result }: { p: Policy; result: Evaluation }) {
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name
  if (result.blocked)
    return (
      <div className="stack">
        {p.experiment && <strong>{result.arm ? experimentArms[result.arm] : '未入组'}</strong>}
        <Tag>选中 {name(result.action)} · 无可执行触达路径</Tag>
        <ColdStartAudit p={p} result={result} />
        {p.revenue?.uplift && (
          <p>本次为强制跳过，不纳入增量决策的对照样本{p.revenue.payGuard && '和付费率约束评估'}。</p>
        )}
        <RuleSummary p={p} usage={result.usage} />
        {Object.entries(result.excluded).map(([id, reason]) => (
          <p key={id}>
            {name(id)} 已过滤 · {reason}
          </p>
        ))}
      </div>
    )
  if (result.arm && result.arm !== 'ai') {
    return (
      <div className="stack">
        <div className="row">
          <strong>{experimentArms[result.arm]}</strong>
          <Tag>选中 {name(result.action)}</Tag>
        </div>
        <p>
          {result.arm === 'holdout'
            ? '独立随机留白，不执行任何触达。'
            : result.action === 'no_action'
              ? '人工策略优先列表中无可用路径，本次不发。'
              : '选中人工策略中第一条可执行路径。'}
        </p>
        <p>路由预期　{routeValue(p, result.action)}</p>
        <RuleSummary p={p} usage={result.usage} />
        {Object.entries(result.excluded).map(([id, reason]) => (
          <p key={id}>
            {name(id)} 已过滤 · {reason}
          </p>
        ))}
      </div>
    )
  }
  if (result.llm) {
    const v = result.llm
    return (
      <div className="stack">
        <div className="row">
          <Tag>
            选中 {name(result.action)} · 归因 {windowHours(p, result.action)} 小时
          </Tag>
          {providers[v.provider].name} · {result.model} · {v.ms} ms
        </div>
        <RuleSummary p={p} usage={result.usage} />
        <p>合格路径　{v.candidates.map(name).join('、')}</p>
        {v.reason && <p>模型给出的依据　{v.reason}</p>}
        {Object.entries(result.excluded).map(([id, reason]) => (
          <p key={id}>
            {name(id)} 已过滤 · {reason}
          </p>
        ))}
        <details>
          <summary>发送给模型的特征</summary>
          <pre>
            {JSON.stringify(Object.fromEntries(v.fields.map((k) => [k, result.features[k]])), null, 2)}
          </pre>
        </details>
      </div>
    )
  }
  return (
    <div className="stack">
      <div className="row">
        <Tag>
          选中 {name(result.action)} · 归因 {windowHours(p, result.action)} 小时
        </Tag>
        {result.arm === 'ai' && <strong>AI 组</strong>}
        {modeNames[p.algorithm]} · {result.model} ·{' '}
        {result.conversionUplift
          ? upliftModes[result.conversionUplift.mode]
          : result.coldStart?.adaptive && result.coldStart.mode === 'released'
            ? '模型接管 · 按估计均值选路'
            : result.coldStart && result.coldStart.mode !== 'released'
              ? result.coldStart.mode === 'baseline'
                ? '冷启动保护 · 沿用人工策略'
                : '冷启动保护 · 探索其他路径'
              : result.uplift
                ? result.uplift.exploring
                  ? '因果增量 · 随机探索'
                  : '因果增量 · 常规分配'
                : result.probe
                  ? (result.probe.baseline === false ? '加速期新增探索' : '监测随机分配') +
                    ' · 入组 ' +
                    percent(result.probe.probability) +
                    ' · 组内 ' +
                    percent(result.probe.conditional) +
                    ' · 模型分数仅供参考'
                  : result.windowBalance
                    ? '仍有路径在等待反馈，未学习路径各保留等分份额，其他流量按已学习路径的分数分配'
                    : result.payPlan
                      ? '按净收益与付费率分流'
                      : result.scores.length === 1
                        ? '唯一合格路径'
                        : p.algorithm === 'random'
                          ? '合格路径均匀抽取'
                          : '合格路径中抽样分数最高'}
      </div>
      <RuleSummary p={p} usage={result.usage} />
      <ColdStartAudit p={p} result={result} />
      <GuardDecision p={p} result={result} />
      {result.touch && (
        <div>
          <strong>多触点快照 · 截至 {format(result.touch.asOf)}</strong>
          <p>
            近 {p.multiTouch?.lookbackHours} 小时共 {result.touch.count} 次，最近 24 小时内{' '}
            {result.touch.recent24} 次。
          </p>
          {Object.entries(result.touch.channels).map(([channel, c]) => (
            <p key={channel}>
              {channel} · {c.count} 次 · 最近 {format(c.lastAt)} · 已确认响应 {c.responses} 次
            </p>
          ))}
        </div>
      )}
      {p.audienceSync ? (
        <p>
          分群预期　{result.action === 'no_action' ? '跳过，不加入分群' : name(result.action) + ' 分群'}
        </p>
      ) : (
        <p>
          路由预期　
          <code>
            {p.property} = {routeValue(p, result.action)}
          </code>
        </p>
      )}
      {result.conversionUplift ? null : result.uplift ? (
        <UpliftDecision p={p} result={result} />
      ) : (
        <>
          {p.revenue && (
            <p>
              金额按每次决策上限 {money(p.revenue.capCents)}{' '}
              估计。没有付费样本时使用上限的一半作为初始付费人均，仅用于探索。
            </p>
          )}
          <Table
            heads={[
              '候选路径',
              p.revenue ? '预计人均收入（封顶）' : '估计转化率',
              ...(p.revenue?.costs ? ['预计成本', '预计净收益'] : []),
              '本次抽样分数',
            ]}
          >
            {result.scores.map((v) => (
              <tr key={v.id}>
                <td>{name(v.id)}</td>
                <td>
                  {p.revenue ? money(v.expectedCents) : v.mean === null ? '—' : percent(v.mean)}
                  {v.payRate !== undefined && (
                    <small>
                      付费率 {percent(v.payRate)} · 付费人均 {money(v.payerCents)}
                    </small>
                  )}
                  {v.reliability !== undefined && (
                    <small>已计入执行成功率 {percent(v.reliability)}</small>
                  )}
                </td>
                {p.revenue?.costs && (
                  <>
                    <td>
                      {money(v.expectedCosts?.totalCents)}
                      {v.expectedCosts && <small>{breakdown(v.expectedCosts)}</small>}
                      {v.billRate !== undefined && v.billRate < 1 && (
                        <small>预计触达计费率 {percent(v.billRate)}</small>
                      )}
                    </td>
                    <td>{money(v.netCents)}</td>
                  </>
                )}
                <td>{p.revenue ? money(v.draw * p.revenue.capCents) : v.draw.toFixed(4)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {Object.entries(result.excluded).map(([a, r]) => (
        <p key={a}>
          {name(a)} 已过滤 · {r}
        </p>
      ))}
      <details>
        <summary>特征快照和转换向量 · 种子 {result.seed}</summary>
        <pre>{JSON.stringify({ features: result.features, x: result.x }, null, 2)}</pre>
      </details>
    </div>
  )
}
function hasIndependentModel(p: Policy) {
  return !!p.experiment && (p.id === 'coffeebar_0682' || !!p.experiment.uplift)
}

export default function Strategies(
  props: Props & { initial?: Draft; create: 'experiment' | 'policy' | null; reset: () => void },
) {
  const { s, post, select, go, create, reset } = props
  const [draft, edit] = useState<Draft>(),
    [step, stepTo] = useState(0),
    [sample, set] = useState<Row>({}),
    [result, show] = useState<Evaluation>()
  const p = draft?.config ?? template
  const upliftIssue = p.revenue?.uplift && upliftRequirement(p)
  const dedicated = p.id === 'coffeebar_0682' && !!p.experiment
  const independent = hasIndependentModel(p)
  const incompatibleLearning = [
    p.learning === 'recent' && '近期优先',
    p.warmStart && '历史预热',
    p.monitor && '独立路径预警',
  ].filter(Boolean)
  const issue =
    experimentIssue(p) ??
    (s.env === 'test' && dedicated && !isCoffeebarExperiment(p)
      ? '请使用 1772 模板并保留原有特征、路径、登录目标和冷启动保护。'
      : undefined)
  const unifiedWindow = !!p.revenue?.uplift && !p.revenue.uplift.v250?.integrated
  const [historyPreview, setImpact] = useState<LearningPreview>()
  const impact = independent ? undefined : historyPreview
  const [warm, setWarm] = useState<WarmPreview>()
  async function previewWarm() {
    busy(true)
    setWarm(await post<WarmPreview>('policies/' + p.id + '/warm-preview', { config: p }, '', false))
    busy(false)
  }
  const [stale, setStale] = useState(false)
  const [action, setAction] = useState<'reset' | 'restore'>('reset')
  const [reason, setReason] = useState('')
  const [confirmed, confirm] = useState(false)
  const [trying, busy] = useState(false)
  const preview = async () => {
    busy(true)
    const result = await post<LearningPreview>(
      'policies/' + p.id + '/learning-preview',
      { config: p },
      '',
      false,
    )
    setImpact(result)
    setStale(false)
    setAction('reset')
    setReason('')
    confirm(false)
    busy(false)
  }
  const attempt = async () => {
    busy(true)
    show(undefined)
    const r = await post<Evaluation>('decide', { config: p, features: sample }, '', false)
    show(r)
    busy(false)
  }
  function open(d: Draft) {
    setImpact(undefined)
    setWarm(undefined)
    edit(d)
    set(example(d.config))
    show(undefined)
    stepTo(0)
  }
  function copy(q: Policy) {
    const id = q.id.slice(0, 33) + '_' + (s.drafts.length + 1)
    open({
      revision: 0,
      config: {
        ...q,
        llm: q.llm ? { ...q.llm, confirmed: false } : undefined,
        id,
        property: 'ai_' + id,
        population: id + '_R01',
        run: 'R01',
        name: q.name + ' 副本',
      },
    })
  }
  useEffect(() => {
    if (props.initial) {
      open(props.initial)
      reset()
    } else if (create) {
      const q = journeyPolicy('contextual')
      const id = 'journey_' + (s.drafts.length + 1)
      open({
        revision: 0,
        config: {
          ...q,
          id,
          name: (create === 'experiment' ? '三组召回实验 ' : '多渠道召回 ') + (s.drafts.length + 1),
          ...(create === 'experiment' && { experiment: defaultExperiment(q) }),
          source: 'demo_game',
          property: 'ai_' + id + '_route',
          population: id + '_R01',
        },
      })
      reset()
    }
  }, [create, props.initial])
  const previous = s.bindings.findLast((b) => b.config.id === p.id)
  function change(patch: Partial<Policy>) {
    setWarm(undefined)
    const config = { ...p, ...patch }
    if (dedicated && patch.run !== undefined) config.population = experimentPopulationPrefix + patch.run
    if (patch.actions && config.experiment) {
      const actions = patch.actions
      const priority = config.experiment.priority.flatMap((id) => {
        const previous = p.actions.findIndex((a) => a.id === id)
        const action =
          actions.length === p.actions.length ? actions[previous] : actions.find((a) => a.id === id)
        return action && action.id !== 'no_action' ? [action.id] : []
      })
      config.experiment = { ...config.experiment, priority }
    }
    if (patch.actions && config.revenue?.costs) {
      const actions = patch.actions
      const costs = config.revenue.costs.flatMap((c) => {
        const index = p.actions.findIndex((a) => a.id === c.action)
        const action =
          actions.find((a) => a.id === c.action)?.id ??
          (actions.length === p.actions.length ? actions[index]?.id : undefined)
        return action && action !== 'no_action' ? [{ ...c, action }] : []
      })
      config.revenue = { ...config.revenue, costs }
    }
    if (
      !isLearningMode(config.algorithm) ||
      config.audienceSync !== p.audienceSync ||
      (patch.actions &&
        patch.actions.map((a) => a.id).join('|') !== p.actions.map((a) => a.id).join('|'))
    )
      delete config.monitor
    if (config.monitor?.autoAdapt && (config.learning !== 'recent' || config.algorithm !== 'thompson'))
      config.monitor = { ...config.monitor, autoAdapt: false }
    if (!isLearningMode(config.algorithm)) {
      delete config.learning
      delete config.warmStart
      delete config.multiTouch
      delete config.revenue
      setImpact(undefined)
    } else if (hasIndependentModel(config)) {
      setImpact(undefined)
    } else if (impact) {
      setStale(true)
      confirm(false)
    }
    if (config.algorithm !== 'llm') delete config.llm
    else if (
      !patch.llm &&
      config.llm &&
      (patch.features || patch.actions || patch.event || patch.hours)
    ) {
      config.llm = {
        ...config.llm,
        confirmed: false,
        fields: config.llm.fields.filter((k) => config.features.some((f) => f.name === k)),
      }
    }
    if (patch.algorithm || patch.features || patch.identity || patch.rules || patch.actions) {
      const defaults = example(config)
      set(Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, sample[k] ?? v])))
    }
    edit({ revision: draft!.revision, config })
    show(undefined)
  }
  function input(k: keyof Policy, title: string, numeric = false) {
    return (
      <label>
        {title}
        <input
          disabled={k === 'id' && !!draft?.revision}
          type={numeric ? 'number' : 'text'}
          value={String(p[k])}
          onChange={(e) => change({ [k]: numeric ? +e.target.value : e.target.value })}
        />
      </label>
    )
  }
  const save = async (publish = false) => {
    const saved = await post<Draft>('policies', draft, publish ? '' : '已保存草稿')
    if (!saved) return
    edit(saved)
    if (publish) {
      const next = await post<Binding>(
        'policies/' + p.id + '/publish',
        {
          revision: saved.revision,
          sample,
          learningChange: impact ? { token: impact.token, action, reason } : undefined,
        },
        '已发布新版本',
      )
      if (next) {
        select(next.id)
        edit(undefined)
        if (next.config.experiment) go(9)
      }
    } else edit(undefined)
  }
  const steps = ['基本信息', '转化目标', '候选路径', '特征与算法', '联调与发布']
  return (
    <section className="panel">
      <Table
        heads={['策略名称', '计算方式', '决策模式', '目标与窗口', '版本', '状态', '最近调用', '操作']}
      >
        {s.drafts.map((d) => {
          const q = d.config,
            b = s.bindings.findLast((v) => v.config.id === q.id),
            status = b && s.monitorStatus?.[b.id],
            active = b && b.end > s.now
          return (
            <tr key={q.id}>
              <td>
                <b>{q.name}</b>
                <small>{q.id}</small>
              </td>
              <td>{q.audienceSync ? 'TA 分群' : q.mode === 'batch' ? '批量' : '实时'}</td>
              <td>
                <b>{modeNames[q.algorithm]}</b>
                {isLearningMode(q.algorithm) && (
                  <small>
                    {q.revenue?.uplift?.v250
                      ? jointVersion(q.revenue.uplift.v250) + ' 联合决策'
                      : q.revenue?.uplift
                        ? '因果增量决策'
                        : algos[q.algorithm]}
                  </small>
                )}
                {q.algorithm === 'llm' && (
                  <small>{s.connections.find((c) => c.id === q.llm?.connection)?.model}</small>
                )}
              </td>
              <td>
                {q.event} · {windowSummary(q)}
                {q.revenue?.payGuard
                  ? q.revenue.uplift
                    ? ' · 增量净收益与付费率'
                    : ' · 组合指标'
                  : q.revenue?.costs
                    ? ' · 优化净收益'
                    : q.revenue && ' · 优化付费金额'}
              </td>
              <td>{b ? 'V' + b.version + ' / ' + b.config.run : '—'}</td>
              <td>
                <Tag tone={active && !b.paused ? 'green' : 'orange'}>
                  {!b
                    ? '草稿'
                    : !active
                      ? '已过期'
                      : b.paused
                        ? '已暂停'
                        : b.config.audienceSync
                          ? b.sync?.status === 'ready'
                            ? '已同步'
                            : b.sync?.status === 'failed'
                              ? '待核对'
                              : b.sync
                                ? '同步中'
                                : '待决策'
                          : b.batch || b.config.mode === 'realtime'
                            ? '已发布'
                            : '待绑定'}
                </Tag>
                {b && d.revision > b.revision && <small>有未发布修改</small>}
                {b && status && ['warning', 'confirmed', 'quality', 'decline'].includes(status) && (
                  <button
                    className="text danger"
                    onClick={() => {
                      select(b.id)
                      go(0)
                    }}
                  >
                    {statusNames[status]}
                  </button>
                )}
              </td>
              <td>{b ? format(b.sync?.at ?? s.lastCalls[b.id]) : '—'}</td>
              <td>
                <div className="row">
                  <button className="text" onClick={() => open(d)}>
                    编辑
                  </button>
                  <button className="text" title="复制" onClick={() => copy(q)}>
                    <Copy size={15} />
                  </button>
                  {b && (
                    <>
                      <button
                        className="text"
                        onClick={() => {
                          select(b.id)
                          go(2)
                        }}
                      >
                        调试
                      </button>
                      {b.config.experiment && (
                        <button
                          className="text"
                          onClick={() => {
                            select(b.id)
                            go(9)
                          }}
                        >
                          增量报告
                        </button>
                      )}
                      {active && (
                        <button
                          className="text"
                          onClick={() =>
                            post(
                              'policies/' + q.id + '/' + (b.paused ? 'resume' : 'pause'),
                              { binding_id: b.id, reason: '工作台手动操作' },
                              b.paused ? '已恢复' : '已暂停',
                            )
                          }
                        >
                          {b.paused ? '恢复' : '暂停'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </td>
            </tr>
          )
        })}
      </Table>
      <p className="note">
        发布会冻结版本和目标。修改已发布策略时，请使用新的轮次编号。暂停后历史反馈继续结算。
      </p>
      {draft && (
        <Modal
          title={draft.revision ? '编辑策略' : p.experiment ? '新建实验策略' : '新建策略'}
          close={() => edit(undefined)}
          wide
        >
          <div className="steps" role="group" aria-label="策略配置步骤">
            {steps.map((name, i) => (
              <button
                type="button"
                key={name}
                aria-pressed={step === i}
                onClick={() => stepTo(i)}
                className={step === i ? 'selected' : ''}
              >
                {i + 1}　{name}
              </button>
            ))}
          </div>
          <fieldset disabled={trying} className="editor model-form">
            <div className="stack">
              {p.brief && (
                <div className="agent-brief">
                  <p>人群备注 · {p.brief.audience}</p>
                  {p.brief.constraints && <p>执行平台另配 · {p.brief.constraints}</p>}
                  <small>备注仅作说明。生效条件请在「转化目标」核对。</small>
                </div>
              )}
              {step !== 1 && <RuleSummary p={p} />}
              {issue && <p role="alert">{issue} 请在「基本信息」核对实验配置。</p>}
              {upliftIssue && <p role="alert">{upliftIssue}。可在「转化目标」调整因果增量设置。</p>}
              {step !== 0 && <h3>{steps[step]}</h3>}
              {step === 0 ? (
                <>
                  <h3>决策模式</h3>
                  <DecisionPicker value={p.algorithm} onChange={(algorithm) => change({ algorithm })} />
                  {!isLearningMode(p.algorithm) && <Tag>其他方式 · {modeNames[p.algorithm]}</Tag>}
                  <div className="fields">
                    {input('name', '策略名称')}
                    {input('id', '策略 ID')}
                    {input('point', '决策点')}
                    <label>
                      计算方式
                      <Select
                        label="计算方式"
                        options={{
                          realtime: '实时计算',
                          batch: '批量预计算',
                          audience: '批量决策 → TA 分群',
                        }}
                        value={p.audienceSync ? 'audience' : p.mode}
                        onChange={(v) => {
                          if (v !== 'audience')
                            return change({ mode: v as Policy['mode'], audienceSync: false })
                          const { features, actions, algorithm } = audiencePolicy(
                            isLearningMode(p.algorithm) ? p.algorithm : 'contextual',
                          )
                          if (
                            !window.confirm(
                              '切换后将使用 Webhook 和 Email 双渠道模板，替换当前候选路径和特征，使用账号 ID 关联。继续？',
                            )
                          )
                            return
                          change({
                            features,
                            actions,
                            algorithm,
                            mode: 'batch',
                            identityType: 'account_id',
                            audienceSync: true,
                          })
                        }}
                      />
                    </label>
                  </div>
                  <p>
                    {p.audienceSync
                      ? '批量决策后同步 TA 用户分群，Hermes 按分群匹配 Webhook 和 Email。'
                      : '每条路径对应 Hermes 中预先配置的一条分支，可包含发送、等待和后续步骤。当前服务只选路。'}
                  </p>
                  {dedicated && (
                    <div className="preview stack">
                      <strong>1772 · Coffeebar 召回</strong>
                      <p>
                        {s.env === 'test'
                          ? '白名单用户的订单数、会员进度、累计实付及近 30 天登录次数、活跃天数、距上次登录天数由 TA 自动读取。'
                          : '模拟环境使用输入的特征，不会查询 TA。'}{' '}
                        每轮独立训练，沿用 72 小时登录目标。
                      </p>
                      {previous && (
                        <small>发布新版本会停止原 0682 策略入组，保留历史记录与在途反馈。</small>
                      )}
                    </div>
                  )}
                  <ExperimentEditor p={p} set={(experiment) => change({ experiment })} />
                </>
              ) : step === 1 ? (
                <>
                  {p.brief &&
                    (['audience', 'constraints'] as const).map((field) => (
                      <label key={field}>
                        {field === 'audience' ? '上游人群备注' : '外部约束备注'}
                        <input
                          value={p.brief![field]}
                          maxLength={field === 'audience' ? 160 : 240}
                          onChange={(e) => change({ brief: { ...p.brief!, [field]: e.target.value } })}
                        />
                      </label>
                    ))}
                  {input('event', '目标事件')}
                  {isLearningMode(p.algorithm) && (
                    <>
                      <label>
                        优化目标
                        <Select
                          label="优化目标"
                          value={
                            p.revenue?.payGuard
                              ? 'combined'
                              : p.revenue?.costs
                                ? 'net'
                                : p.revenue
                                  ? 'amount'
                                  : 'conversion'
                          }
                          options={{
                            conversion: '转化率',
                            amount: '付费金额（连续奖励）',
                            net: '净收益（收入减成本）',
                            combined: '组合指标（净收益与付费率）',
                          }}
                          onChange={(v) =>
                            change({
                              revenue:
                                v === 'conversion'
                                  ? undefined
                                  : {
                                      capCents: p.revenue?.capCents ?? defaultCapCents,
                                      ...((v === 'net' || v === 'combined') && {
                                        costs: p.revenue?.costs ?? [],
                                        uplift: p.revenue?.uplift,
                                      }),
                                      ...(v === 'combined' && {
                                        payGuard: p.revenue?.payGuard ?? { maxDropBps: defaultDropBps },
                                      }),
                                    },
                            })
                          }
                        />
                      </label>
                      {p.revenue && (
                        <>
                          <label>
                            每次决策的训练金额上限（分）
                            <input
                              type="number"
                              min={1}
                              step={1}
                              max={1000000000}
                              value={p.revenue.capCents}
                              onChange={(e) =>
                                change({ revenue: { ...p.revenue!, capCents: Number(e.target.value) } })
                              }
                            />
                          </label>
                          <p>
                            请将目标事件设为实际支付事件，在事件反馈里提供
                            amount_cents（整数分）。同一决策窗口内的多笔付款合计后按{' '}
                            {money(p.revenue.capCents)}{' '}
                            封顶训练，收入报表保留全额。仅调整付费率约束可沿用相同成本和口径的历史样本。
                          </p>
                          {p.revenue.payGuard && (
                            <GuardEditor
                              guard={p.revenue.payGuard}
                              incremental={!!p.revenue.uplift}
                              set={(payGuard) => change({ revenue: { ...p.revenue!, payGuard } })}
                            />
                          )}
                          {p.revenue.costs && (
                            <UpliftEditor
                              p={p}
                              sources={s.bindings
                                .filter((b) => b.config.revenue?.uplift)
                                .map((b) => b.config)}
                              set={(uplift) => change({ revenue: { ...p.revenue!, uplift } })}
                            />
                          )}
                          {p.monitor && <p>路径预警和自动适应仍以付费率变化为依据。</p>}
                        </>
                      )}
                    </>
                  )}
                  {input('hours', '观察窗口（小时）', true)}
                  <RuleEditor p={p} set={(rules) => change({ rules })} />
                  <CostEditor p={p} set={(costs) => change({ revenue: { ...p.revenue!, costs } })} />
                  {input('source', '数据源')}
                  {dedicated ? <p>自动覆盖人群　{p.population}</p> : input('population', '覆盖人群')}
                  <p>
                    {unifiedWindow
                      ? '当前版本要求统一归因时长。V2.6.2 及以上版本支持分路径设置。'
                      : '可在「候选路径」单独设置归因时长。'}
                    {p.revenue?.uplift?.v250?.adaptive &&
                      '当关联订单与不触达对照充分时，可在配置时长内缩短未关联订单的渠道归因窗口。原结算窗口保持不变。'}
                    {!p.revenue && '窗口内至少发生一次即记 1。'}
                    默认窗口从 {format(s.now)} 到{' '}
                    {format(s.now + Math.min(8760, Math.max(0, p.hours)) * hour)}
                    ，不含终点。
                  </p>
                </>
              ) : step === 2 ? (
                <>
                  <p>依次填写路径 ID、Hermes 分支名称和资格条件。节点与内容在 Hermes 中维护。</p>
                  {p.actions.map((a, i) => {
                    const update = (value: Partial<typeof a>) =>
                      change({ actions: p.actions.map((q, j) => (i === j ? { ...a, ...value } : q)) })
                    return (
                      <div className="formline" key={i}>
                        <input
                          aria-label="路径 ID"
                          disabled={p.audienceSync || a.id === 'no_action'}
                          value={a.id}
                          onChange={(e) => update({ id: e.target.value })}
                        />
                        <input
                          aria-label="路径名称"
                          value={a.name}
                          onChange={(e) => update({ name: e.target.value })}
                        />
                        {a.id !== 'no_action' && (
                          <>
                            <Select
                              label={'路径资格条件 · ' + (a.name || a.id || i + 1)}
                              value={a.condition}
                              onChange={(condition) => update({ condition })}
                              options={{
                                '': '无条件',
                                ...Object.fromEntries(
                                  p.features
                                    .filter((f) => f.type === 'bool')
                                    .map((f) => [f.name, f.name]),
                                ),
                              }}
                            />
                            <button
                              disabled={p.audienceSync}
                              onClick={() => change({ actions: p.actions.filter((_, j) => j !== i) })}
                            >
                              删除
                            </button>
                          </>
                        )}
                      </div>
                    )
                  })}
                  <button
                    disabled={p.audienceSync}
                    onClick={() =>
                      change({
                        actions: [
                          ...p.actions,
                          {
                            id: 'action_' + p.actions.length,
                            name: '新路径',
                            condition: '',
                            ...(p.multiTouch ? { attributionFrom: 'delivered' as const } : {}),
                          },
                        ],
                      })
                    }
                  >
                    添加路径
                  </button>
                  <p>
                    {p.audienceSync
                      ? '只有两条渠道均不具备资格时才记为 no_action，不创建对应分群。'
                      : '条件字段须为真。no_action 表示模型主动选择不触达。'}
                  </p>
                  <strong>分路径归因窗口</strong>
                  {unifiedWindow ? (
                    <p>
                      所有路径统一从决策生效时起算。请在「转化目标」调整观察窗口，清空下方已有的路径时长即可跟随默认值。
                    </p>
                  ) : (
                    isLearningMode(p.algorithm) && (
                      <>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={!!p.multiTouch}
                            onChange={(e) =>
                              change(
                                e.target.checked
                                  ? {
                                      multiTouch: { lookbackHours: 168 },
                                      actions: p.actions.map((a) =>
                                        a.id !== 'no_action' &&
                                        (a.attributionFrom ?? 'decision') === 'decision'
                                          ? { ...a, attributionFrom: 'delivered' as const }
                                          : a,
                                      ),
                                    }
                                  : { multiTouch: undefined },
                              )
                            }
                          />
                          启用多触点上下文
                        </label>
                        {p.multiTouch && (
                          <>
                            <label>
                              触达回看时长（小时）
                              <input
                                type="number"
                                min={1}
                                max={720}
                                step={1}
                                value={p.multiTouch.lookbackHours}
                                onChange={(e) =>
                                  change({ multiTouch: { lookbackHours: Number(e.target.value) } })
                                }
                              />
                            </label>
                            <p>
                              同一数据源和身份下跨画布读取渠道回执。原先按决策起算的触达路径已切换为实际送达，也可选择实际发送。关闭后保留归因起点。
                            </p>
                            <p>
                              同一人群内的重叠转化优先按决策编号归因，否则归给最后一次触达。其余辅助触达不参与训练。更改回看时长或渠道标识会开启新的学习周期。
                            </p>
                          </>
                        )}
                      </>
                    )
                  )}
                  {!unifiedWindow && (
                    <p>
                      {!p.multiTouch && '默认从决策生效起算。'}
                      选择实际发送或送达后，需在「事件反馈」导入对应的渠道回执。未收到回执的用户暂不结算。
                    </p>
                  )}
                  <p>
                    留空沿用默认的 {p.hours}{' '}
                    小时。各路径独立结算，修改实际时长后会重新学习。窗口越短，越容易漏掉延迟转化。
                  </p>
                  <div className="fields">
                    {p.actions.map((a, i) =>
                      p.audienceSync && a.id === 'no_action' ? null : (
                        <div key={i} className="stack">
                          <label>
                            {a.name} 归因窗口（小时）
                            <input
                              type="number"
                              min={1}
                              max={8760}
                              step={1}
                              placeholder={String(p.hours)}
                              value={a.attributionHours ?? ''}
                              onChange={(e) => {
                                const v = e.target.value
                                change({
                                  actions: p.actions.map((q, j) =>
                                    i === j
                                      ? { ...q, attributionHours: v === '' ? undefined : Number(v) }
                                      : q,
                                  ),
                                })
                              }}
                            />
                          </label>
                          {a.id !== 'no_action' && !unifiedWindow && (
                            <label>
                              {a.name} 归因起点
                              <Select
                                label={a.name + ' 归因起点'}
                                options={
                                  p.multiTouch
                                    ? { sent: anchorNames.sent, delivered: anchorNames.delivered }
                                    : anchorNames
                                }
                                value={a.attributionFrom ?? 'decision'}
                                onChange={(value) =>
                                  change({
                                    actions: p.actions.map((q, j) =>
                                      i === j ? { ...q, attributionFrom: value as Anchor } : q,
                                    ),
                                  })
                                }
                              />
                            </label>
                          )}
                          {p.multiTouch && a.id !== 'no_action' && (
                            <label>
                              {a.name} 渠道标识
                              <input
                                placeholder={a.id}
                                value={a.channel ?? ''}
                                onChange={(e) =>
                                  change({
                                    actions: p.actions.map((q, j) =>
                                      i === j ? { ...q, channel: e.target.value || undefined } : q,
                                    ),
                                  })
                                }
                              />
                            </label>
                          )}
                        </div>
                      ),
                    )}
                  </div>
                </>
              ) : step === 3 ? (
                <>
                  <Select
                    value={p.algorithm}
                    label="决策方式"
                    options={
                      p.audienceSync
                        ? { thompson: modeNames.thompson, contextual: modeNames.contextual }
                        : modeNames
                    }
                    onChange={(algorithm) => change({ algorithm: algorithm as Policy['algorithm'] })}
                  />
                  {p.algorithm === 'llm' && <Settings p={p} s={s} post={post} change={change} />}
                  {independent ? (
                    <>
                      <p>
                        {p.experiment?.uplift
                          ? 'Uplift 增量建模仅使用本轮 AI 组内完成执行核对和结算的随机探测样本，按相同可选路径组合累计学习。'
                          : '1772 召回实验只学习本轮新入组的有效 AI 反馈。'}
                        不借用历史轮次或其他画布的数据。
                      </p>
                      {incompatibleLearning.length > 0 && (
                        <div className="row">
                          <span>本轮独立训练，请关闭{incompatibleLearning.join('、')}。</span>
                          <button
                            onClick={() =>
                              change({
                                learning: 'cumulative',
                                warmStart: undefined,
                                monitor: undefined,
                              })
                            }
                          >
                            关闭冲突设置
                          </button>
                        </div>
                      )}
                    </>
                  ) : p.revenue?.uplift ? (
                    <p>
                      因果增量决策使用累计学习。
                      {p.revenue.uplift.v250
                        ? '可用枚举或布尔特征分群，并添加最多 6 个决策前已知的数值特征估计个体差异。'
                        : p.revenue.uplift.individual
                          ? '每个分群内，使用 1 至 6 个决策前已知的数值特征估计个体差异。'
                          : '如需在分群内估计个体差异，请添加 1 至 6 个决策前已知的数值特征，再到「转化目标」开启「分群内个体增量」。'}
                    </p>
                  ) : (
                    isLearningMode(p.algorithm) && (
                      <>
                        <label>
                          历史学习方式
                          <Select
                            label="历史学习方式"
                            value={p.learning ?? 'cumulative'}
                            options={{ cumulative: '累计学习', recent: '近期优先' }}
                            onChange={(v) => change({ learning: v as Policy['learning'] })}
                          />
                        </label>
                        <p>
                          {p.learning === 'recent'
                            ? '按原决策时间计算，历史样本权重每 ' +
                              halfLifeDays +
                              ' 天减半。适合效果持续变化的策略，稳定期可能增加探索。'
                            : '同一学习周期的兼容轮次等权训练。切换方式不会清空历史。'}
                          {s.env === 'test' && '1772 专用共享模型仅支持累计学习，不能开启监测。'}
                        </p>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={!!p.warmStart}
                            onChange={(e) => change({ warmStart: e.target.checked ? {} : undefined })}
                          />
                          智能冷启动（借用其他画布的历史）
                        </label>
                        {p.warmStart && (
                          <>
                            <label>
                              预热来源
                              <Select
                                label="预热来源"
                                value={p.warmStart.from ?? ''}
                                options={{
                                  '': '自动匹配相似策略',
                                  ...Object.fromEntries(
                                    s.bindings
                                      .filter(
                                        (b) =>
                                          b.config.id !== p.id && isLearningMode(b.config.algorithm),
                                      )
                                      .map((b) => [b.config.id, b.config.name + ' · ' + b.config.id]),
                                  ),
                                }}
                                onChange={(from) => change({ warmStart: from ? { from } : {} })}
                              />
                            </label>
                            <p>
                              仅在新学习周期启动时借用兼容历史。每条路径至少需要 20 名有效用户。最多借用
                              28 个成熟日，积累 400
                              条有效反馈后仅用本策略数据。受众或优惠变化时，旧偏好可能降低转化。
                            </p>
                            <button disabled={trying} onClick={previewWarm}>
                              检查预热来源
                            </button>
                            {warm && (
                              <p role="status">
                                {warm.message}
                                {warm.source &&
                                  ' 来源为 ' +
                                    warm.source.name +
                                    '（' +
                                    warm.source.policy +
                                    '），初始有效样本 ' +
                                    warm.source.count +
                                    ' 条。'}
                                {warm.weight !== undefined &&
                                  ' 预热等效样本 ' + warm.weight.toFixed(1) + ' 条。'}
                                最终匹配以发布时为准。
                              </p>
                            )}
                          </>
                        )}
                        <MonitorEditor p={p} change={change} post={post} />
                      </>
                    )
                  )}
                  {p.algorithm === 'thompson' && (
                    <p>仅使用候选路径引用的资格条件。其他字段保留在配置中，调用时可省略。</p>
                  )}
                  {p.algorithm === 'contextual' && (
                    <p>至少保留一个用于评分的用户特征。勾选「仅资格」的字段只参与过滤。</p>
                  )}
                  {p.features.map((f, i) => {
                    const update = (v: Partial<typeof f>) =>
                      change({ features: p.features.map((q, j) => (j === i ? { ...q, ...v } : q)) })
                    return (
                      <div key={i} className="formline">
                        <input
                          aria-label="特征来源字段"
                          value={f.name}
                          onChange={(e) => update({ name: e.target.value })}
                        />
                        <Select
                          label={'特征类型 · ' + (f.name || i + 1)}
                          value={f.type}
                          options={{ bool: '布尔', enum: '枚举', number: '数值' }}
                          onChange={(v) => update({ type: v as typeof f.type, eligibilityOnly: false })}
                        />
                        {f.type === 'number' ? (
                          <input
                            title="数值上限"
                            type="number"
                            value={f.max}
                            onChange={(e) => update({ max: +e.target.value })}
                          />
                        ) : f.type === 'enum' ? (
                          <input
                            aria-label={'枚举值 · ' + (f.name || i + 1)}
                            placeholder="逗号分隔"
                            value={f.values.join(',')}
                            onChange={(e) => update({ values: e.target.value.split(',') })}
                          />
                        ) : null}
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={f.required}
                            onChange={(e) => update({ required: e.target.checked })}
                          />
                          必填
                        </label>
                        {p.algorithm === 'contextual' && f.type === 'bool' && (
                          <label className="row">
                            <input
                              type="checkbox"
                              checked={!!f.eligibilityOnly}
                              onChange={(e) => update({ eligibilityOnly: e.target.checked })}
                            />
                            仅资格
                          </label>
                        )}
                        <button
                          onClick={() => change({ features: p.features.filter((_, j) => j !== i) })}
                        >
                          删除
                        </button>
                      </div>
                    )
                  })}
                  <button
                    onClick={() =>
                      change({
                        features: [
                          ...p.features,
                          {
                            name: 'feature_' + p.features.length,
                            type: 'bool',
                            values: [],
                            max: 1,
                            required: false,
                          },
                        ],
                      })
                    }
                  >
                    添加特征
                  </button>
                  <p>字段名与来源列一致。数值从 0 到指定上限，非必填字段单独编码缺失状态。</p>
                </>
              ) : (
                <>
                  {input('run', '轮次 ID')}
                  {p.experiment && (
                    <div className="preview stack">
                      <strong>三组自动实验 · 发布后开始接收入组</strong>
                      <ExperimentPlan config={p.experiment} />
                      {p.experiment.adaptiveLearning ? (
                        <p>
                          V3.6 ·{' '}
                          {p.experiment.adaptiveLearning.objective === 'conversion'
                            ? '转化率增量'
                            : '增量净收益'}{' '}
                          ·{' '}
                          {p.experiment.confirmation?.mode === 'pilot'
                            ? '影子模型仅记录建议，探测上限'
                            : '冻结确认，固定探测'}{' '}
                          {p.experiment.coldStart?.explorePercent}%。
                        </p>
                      ) : p.experiment.uplift && p.experiment.coldStart ? (
                        <p>
                          Uplift 增量建模 · 随机探测 {p.experiment.coldStart.explorePercent}%，
                          同一可选路径组合至少 {p.experiment.coldStart.minSamples} 个有效随机样本，
                          每条路径至少 {p.experiment.uplift.minPerAction} 人。 预计提升须为正且至少达到{' '}
                          {p.experiment.uplift.minLiftPercent} 个百分点才按模型发送。
                        </p>
                      ) : (
                        p.experiment.coldStart && (
                          <p>
                            {p.experiment.coldStart.adaptive ? '自适应冷启动' : '固定冷启动保护'}　
                            {p.experiment.coldStart.minSamples} 个有效样本，
                            {p.experiment.coldStart.adaptive ? '探索上限' : '探索'}{' '}
                            {p.experiment.coldStart.explorePercent}%
                          </p>
                        )
                      )}
                      {!p.revenue && (
                        <p>
                          单次发送成本 {money(p.experiment.economics?.sendCostCents)}， 每位 AI
                          用户额外成本{' '}
                          {money(
                            p.experiment.economics?.aiCostCents ??
                              (p.experiment.confirmation ? undefined : 0),
                          )}
                          。
                          {p.experiment.economics?.sendCostCents == null &&
                            '发送成本未填，增量 ROI 可能不可用。'}
                        </p>
                      )}
                      <p>
                        AI {p.experiment.ai}%　人工策略 {p.experiment.manual}%　不触达{' '}
                        {p.experiment.holdout}%
                      </p>
                      <p>
                        人工顺序　
                        {p.experiment.priority
                          .map((id) => p.actions.find((a) => a.id === id)?.name)
                          .join(' → ')}
                      </p>
                      <p>
                        统一观察 {p.hours} 小时，主指标为{p.revenue ? '人均净收益' : p.event + ' 转化率'}
                        。发布后配置冻结。请将完整人群送到同一 Webhook，勿在 Hermes 重复分组。
                      </p>
                    </div>
                  )}
                  <p>归因窗口 · {windowSummary(p)}</p>
                  {p.revenue && (
                    <p>
                      {objectiveLabel(p.revenue)} · 目标事件 {p.event} · 每次决策训练上限{' '}
                      {money(p.revenue.capCents)} · 反馈需含 amount_cents
                    </p>
                  )}
                  {input('validHours', '有效时长（小时）', true)}
                  {input('identity', '玩家标识字段')}
                  <Select
                    label="玩家标识类型"
                    value={p.identityType}
                    options={
                      p.audienceSync
                        ? { account_id: '账号 ID' }
                        : { account_id: '账号 ID', distinct_id: '访客 ID' }
                    }
                    onChange={(v) => change({ identityType: v as Policy['identityType'] })}
                  />
                  {p.audienceSync ? (
                    <p>分群按策略和算法独立管理。同一算法的下一轮将替换对应分群成员。</p>
                  ) : (
                    <>
                      {input('property', 'TA 路由属性')}
                      <Tag>
                        {modeNames[p.algorithm]} · {p.mode === 'batch' ? '批量预计算' : '实时计算'}
                      </Tag>
                      <Table heads={['TA 完整值', 'Hermes 分支']}>
                        {p.actions.map((a, i) => (
                          <tr key={i}>
                            <td>{routeValue(p, a.id)}</td>
                            <td>{a.id === 'no_action' ? '正常结束' : a.name}</td>
                          </tr>
                        ))}
                      </Table>
                    </>
                  )}
                  {previous && (
                    <p>
                      相对 V{previous.version} 修改了{' '}
                      {Object.keys(p)
                        .filter(
                          (k) =>
                            JSON.stringify(p[k as keyof Policy]) !==
                            JSON.stringify(previous.config[k as keyof Policy]),
                        )
                        .join('、') || '0 个字段'}
                    </p>
                  )}
                  {isLearningMode(p.algorithm) && (
                    <div className="stack">
                      <strong>
                        {p.learning === 'recent'
                          ? '近期优先 · 半衰期 ' + halfLifeDays + ' 天'
                          : '累计学习'}
                      </strong>
                      {p.multiTouch && (
                        <p>多触点上下文 · 回看 {p.multiTouch.lookbackHours} 小时 · 需要执行回执</p>
                      )}
                      {p.warmStart && (
                        <p>
                          {impact
                            ? '调整学习起点将跳过跨画布预热。'
                            : '已开启智能冷启动。' +
                              (warm?.message ?? '发布时将检查兼容历史。') +
                              (warm?.source ? ' 来源 ' + warm.source.policy + '。' : '')}
                        </p>
                      )}
                      {p.monitor && (
                        <p>
                          发布后为 {p.monitor.pair.join(' / ')} 启用预警。固定候选集内 2%
                          的新决策随机分配，每日最多 {p.monitor.dailyLimit} 人次。
                          {p.monitor.autoAdapt &&
                            '确认反转后最多 7 天提高至 8%，同期半衰期缩短至 3.5 天。'}
                        </p>
                      )}
                      {independent && <p>本轮独立训练，不继承历史模型。</p>}
                      {previous && !impact && !independent && (
                        <>
                          <p>默认沿用兼容历史。更换优惠或素材后，可在本轮从空模型开始。</p>
                          <button disabled={trying} onClick={preview}>
                            本轮重新学习或恢复历史
                          </button>
                        </>
                      )}
                      {impact && (
                        <>
                          <Select
                            label="学习起点"
                            value={action}
                            options={
                              impact.restore
                                ? { reset: '本轮重新学习', restore: '恢复上一周期历史' }
                                : { reset: '本轮重新学习' }
                            }
                            onChange={(v) => {
                              setAction(v as typeof action)
                              confirm(false)
                            }}
                          />
                          <p>
                            {action === 'reset'
                              ? '不再继承 V' +
                                impact.epoch +
                                ' 起的 ' +
                                impact.samples +
                                ' 条训练样本和 ' +
                                impact.observing +
                                ' 条观察中决策。历史仍可查，旧反馈继续结算。'
                              : '学习起点回到 V' +
                                impact.restore?.epoch +
                                '，额外纳入 ' +
                                impact.restore?.samples +
                                ' 条训练样本和 ' +
                                impact.restore?.observing +
                                ' 条观察中决策。'}
                            数量截至 {format(impact.at)}，以发布时为准。本次设置不保存到草稿。
                          </p>
                          <label>
                            调整原因
                            <input
                              value={reason}
                              maxLength={160}
                              onChange={(e) => {
                                setReason(e.target.value)
                                confirm(false)
                              }}
                            />
                          </label>
                          {stale && <p role="alert">配置已变化，请刷新预览后再确认。</p>}
                          <label className="row">
                            <input
                              type="checkbox"
                              disabled={stale}
                              checked={confirmed}
                              onChange={(e) => confirm(e.target.checked)}
                            />
                            确认从 {p.run} 起{action === 'reset' ? '重新学习' : '恢复历史'}
                          </label>
                          <div className="row">
                            <button onClick={preview}>刷新预览</button>
                            <button onClick={() => setImpact(undefined)}>取消调整</button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  <p>
                    发布后旧轮次停止新激活。
                    {p.audienceSync
                      ? '在调试页执行批量决策后自动同步。'
                      : p.mode === 'batch'
                        ? '批量策略需在调试页绑定就绪批次。'
                        : '实时策略在首次有效调用时决策。'}
                  </p>
                </>
              )}
            </div>
            <div className="stack preview">
              <h3>测试玩家</h3>
              <Inputs
                p={p}
                row={sample}
                set={(v) => {
                  set(v)
                  show(undefined)
                }}
              />
              <button
                disabled={
                  trying || !!upliftIssue || !!issue || (p.algorithm === 'llm' && !p.llm?.confirmed)
                }
                onClick={attempt}
              >
                {trying ? '试算中…' : '单人试算'}
              </button>
              {result ? (
                <Ranking result={result} p={p} />
              ) : (
                <p>
                  {p.algorithm === 'llm'
                    ? '试算会实际调用所选模型。'
                    : independent
                      ? '草稿试算与正式发布均从空模型开始。'
                      : '草稿试算使用空模型，发布时再加载历史。'}
                  不写入路由，不参与训练。
                </p>
              )}
              {p.experiment && (
                <small>草稿仅预览分组逻辑，正式分组由发布后的版本和玩家标识确定。试算不计入报告。</small>
              )}
            </div>
          </fieldset>
          <div className="between">
            <button disabled={!!upliftIssue || !!issue} onClick={() => save()}>
              保存草稿
            </button>
            {step < 4 ? (
              <button className="primary" onClick={() => stepTo(step + 1)}>
                下一步
                <ChevronRight />
              </button>
            ) : (
              <button
                className="primary"
                disabled={!result || trying || (!!impact && (stale || !confirmed || !reason.trim()))}
                onClick={() => save(true)}
              >
                发布策略
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  )
}
