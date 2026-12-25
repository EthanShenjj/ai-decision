import { RuleEditor, RuleSummary } from './constraints'
import { useState, useEffect } from 'react'
import { DecisionPicker } from './path-modes'
import { audiencePolicy, isLearningMode, journeyPolicy, modeNames, routeValue } from '@/lib/paths'
import { Settings } from './models'
import { Copy, ChevronRight } from 'lucide-react'
import {
  algos,
  inputFeatures,
  providers,
  example,
  format,
  hour,
  percent,
  template,
  type Policy,
  type Row,
  type Evaluation,
  type Draft,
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
export function Ranking({ p, result }: { p: Policy; result: Evaluation }) {
  const name = (id: string) => p.actions.find((a) => a.id === id)?.name
  if (result.blocked)
    return (
      <div className="stack">
        <Tag>选中 {name(result.action)} · 无可执行触达路径</Tag>
        <RuleSummary p={p} usage={result.usage} />
        {Object.entries(result.excluded).map(([id, reason]) => (
          <p key={id}>
            {name(id)} 已过滤 · {reason}
          </p>
        ))}
      </div>
    )
  if (result.llm) {
    const v = result.llm
    return (
      <div className="stack">
        <div className="row">
          <Tag>选中 {name(result.action)}</Tag>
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
        <Tag>选中 {name(result.action)}</Tag>
        {modeNames[p.algorithm]} · {result.model} ·{' '}
        {p.algorithm === 'random' ? '合格路径均匀抽取' : '合格路径中抽样分数最高'}
      </div>
      <RuleSummary p={p} usage={result.usage} />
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
      <Table heads={['候选路径', '估计转化率', '本次抽样分数']}>
        {result.scores.map((v) => (
          <tr key={v.id}>
            <td>{name(v.id)}</td>
            <td>{v.mean === null ? '—' : percent(v.mean)}</td>
            <td>{v.draw.toFixed(4)}</td>
          </tr>
        ))}
      </Table>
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
export default function Strategies(
  props: Props & { initial?: Draft; create: number; reset: () => void },
) {
  const { s, post, select, go, create, reset } = props
  const [draft, edit] = useState<Draft>(),
    [step, stepTo] = useState(0),
    [sample, set] = useState<Row>({}),
    [result, show] = useState<Evaluation>()
  const p = draft?.config ?? template
  const [trying, busy] = useState(false)
  const attempt = async () => {
    busy(true)
    show(undefined)
    const r = await post<Evaluation>('decide', { config: p, features: sample }, '', false)
    show(r)
    busy(false)
  }
  function open(d: Draft) {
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
          name: '多渠道召回 ' + (s.drafts.length + 1),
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
    const config = { ...p, ...patch }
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
        { revision: saved.revision, sample },
        '已发布新版本',
      )
      if (next) {
        select(next.id)
        edit(undefined)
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
                {isLearningMode(q.algorithm) && <small>{algos[q.algorithm]}</small>}
                {q.algorithm === 'llm' && (
                  <small>{s.connections.find((c) => c.id === q.llm?.connection)?.model}</small>
                )}
              </td>
              <td>
                {q.event} · {q.hours} h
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
        <Modal title={draft.revision ? '编辑策略' : '新建策略'} close={() => edit(undefined)} wide>
          <div className="steps">
            {steps.map((name, i) => (
              <button key={name} onClick={() => stepTo(i)} className={step === i ? 'selected' : ''}>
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
                  {input('hours', '观察窗口（小时）', true)}
                  <RuleEditor p={p} set={(rules) => change({ rules })} />
                  {input('source', '数据源')}
                  {input('population', '覆盖人群')}
                  <p>
                    首次生效后至少发生一次即记 1。示例窗口从 {format(s.now)} 到{' '}
                    {format(s.now + Math.min(8760, Math.max(0, p.hours)) * hour)}，不含终点。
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
                          { id: 'action_' + p.actions.length, name: '新路径', condition: '' },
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
                  {input('validHours', '有效时长（小时）', true)}
                  {input('identity', '玩家标识字段')}
                  <Select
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
                  <p>
                    发布后旧轮次停止新激活。
                    {p.audienceSync
                      ? '在调试页执行批量决策后自动同步。'
                      : '批量策略需在调试页绑定就绪批次。'}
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
                disabled={trying || (p.algorithm === 'llm' && !p.llm?.confirmed)}
                onClick={attempt}
              >
                {trying ? '试算中…' : '单人试算'}
              </button>
              {result ? (
                <Ranking result={result} p={p} />
              ) : (
                <p>
                  {p.algorithm === 'llm' ? '试算会实际调用所选模型。' : '试算使用冷启动模型。'}
                  不写入路由，不参与训练。
                </p>
              )}
            </div>
          </fieldset>
          <div className="between">
            <button onClick={() => save()}>保存草稿</button>
            {step < 4 ? (
              <button className="primary" onClick={() => stepTo(step + 1)}>
                下一步
                <ChevronRight />
              </button>
            ) : (
              <button className="primary" disabled={!result} onClick={() => save(true)}>
                发布策略
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  )
}
