import { useEffect, useRef, useState } from 'react'
import { AudiencePanel } from './audience'
import { ModeInfo, ExampleSwitch } from './path-modes'
import { modeNames } from '@/lib/paths'
import {
  example,
  experimentArms,
  format,
  percent,
  predictionStatus,
  type Prediction,
  type Batch,
  type Evaluation,
} from '@/lib/domain'
import { journeyScenario, Simulator } from '@/lib/simulator'
import { csv, download, Empty, FileBox, parseCSV, Table, Tabs, Tag, type Props } from './ui'
import { Inputs, Ranking } from './strategies'

export function Debug({ s, b, post, notify, go, select: pick }: Props) {
  const p = b.config,
    initial = example(p)
  const [tab, set] = useState(p.mode === 'batch' ? 1 : 0),
    [row, edit] = useState(initial),
    [result, show] = useState<Evaluation>()
  const samples =
    p.audienceSync && s.env === 'simulation'
      ? Array.from({ length: 10 }, (_, i) => ({
          ...initial,
          [p.identity]: 'P' + (101 + i),
          segment: i % 2 ? 'A' : 'B',
          webhook_allowed: i !== 8,
          email_allowed: i !== 9,
        }))
      : p.audienceSync
        ? []
        : [initial]
  const locked = p.audienceSync && !!b.batch
  const bound = s.batches.find((a) => a.id === b.batch)
  const [text, update] = useState(
      csv([Object.keys(initial), ...samples.map((r) => Object.keys(initial).map((k) => r[k]))]),
    ),
    [batch, select] = useState<Batch | undefined>(bound ?? s.batches.at(-1)),
    [preview, mark] = useState(false)
  const token = useRef('')
  const [busy, working] = useState(false)
  const llm = p.algorithm === 'llm'
  const model = s.connections.find((c) => c.id === p.llm?.connection)?.model
  const decisions = new Map(s.decisions.map((d) => [d.prediction, d]))
  const rowStatus = (r: Prediction) =>
    predictionStatus(r, decisions.get(r.id), b.batch === batch?.id, s.now)
  async function run(preview: boolean) {
    try {
      const rows = parseCSV(text)
      if (
        llm &&
        !preview &&
        !window.confirm(
          '将向 ' + model + ' 请求最多 ' + rows.length + ' 次决策，可能产生费用。确认执行？',
        )
      )
        return
      if (
        !preview &&
        p.audienceSync &&
        s.env === 'test' &&
        !window.confirm(
          '将用 ' +
            rows.length +
            ' 行决策结果同步 TA 项目 ' +
            s.taProject +
            ' 的两个专用分群。请确保关联画布未运行。继续？',
        )
      )
        return
      working(true)
      token.current ||= crypto.randomUUID()
      const data = await post<Batch>(
        'decide/batch',
        { rows, binding_id: b.id, idempotency_key: token.current, preview },
        '',
        !preview,
      )
      if (data) {
        if (!preview && data.rows.some((r) => r.error)) token.current = ''
        select(data)
        mark(preview)
      }
    } catch (e) {
      notify(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <fieldset className="panel inner stack" disabled={busy}>
      <div className="between">
        <ModeInfo p={p} />
        <ExampleSwitch s={s} b={b} select={pick} />
      </div>
      <Tabs names={['单人试算', '批量预计算', '多轮学习模拟']} index={tab} set={set} />
      {tab === 0 ? (
        <div className="editor">
          <div className="stack">
            <h2>测试玩家</h2>
            <Inputs
              p={p}
              row={row}
              set={(r) => {
                edit(r)
                show(undefined)
              }}
            />
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                working(true)
                show(await post<Evaluation>('decide', { binding_id: b.id, features: row }, '', false))
                working(false)
              }}
            >
              {busy ? '试算中…' : '开始试算'}
            </button>
            <p>
              {llm ? '会实际调用 ' + model + '，可能产生费用。' : '使用当前已发布模型和固定种子。'}
              试算不会激活决策。
            </p>
          </div>
          <div className="preview stack">
            <h2>试算结果</h2>
            {result ? <Ranking p={p} result={result} /> : <Empty text="试算后展示候选排名与过滤依据" />}
          </div>
        </div>
      ) : tab === 1 ? (
        p.mode !== 'batch' ? (
          <Empty text="请选择批量模式的策略版本" />
        ) : (
          <>
            {p.audienceSync && <AudiencePanel {...{ s, b, post, go }} />}
            {locked ? (
              <div className="between">
                <p>本轮名单已锁定。下一轮请编辑同一策略，在「联调与发布」中更换轮次 ID 后发布。</p>
                {bound && (
                  <button
                    onClick={() => {
                      const fields = Object.keys(initial)
                      download(
                        bound.id + '-features',
                        csv([
                          fields,
                          ...bound.rows.map((r) =>
                            fields.map((key) => (key === p.identity ? r.player : r.eval?.features[key])),
                          ),
                        ]),
                      )
                    }}
                  >
                    导出本轮特征
                  </button>
                )}
              </div>
            ) : (
              <>
                <h2>导入玩家特征</h2>
                <p>
                  首行为字段名，最多 5,000 人。可选 expires_at 列指定单行有效期。
                  {p.audienceSync ? '两个分群均核对成功后开始观察。' : '预计算不启动观察。'}
                  {p.audienceSync && s.env === 'test' && '仅允许服务端白名单内的演示账号。'}
                </p>
                {llm && <p>预检不调用模型，执行预计算会逐行调用 {model}。建议先使用小批量样本。</p>}
                <FileBox
                  notify={notify}
                  reading={working}
                  value={text}
                  set={(v) => {
                    update(v)
                    select(undefined)
                    token.current = ''
                  }}
                />
                <div className="row">
                  <button disabled={busy} onClick={() => run(true)}>
                    预检 CSV
                  </button>
                  <button
                    className="primary"
                    disabled={!!b.batch || busy || (p.audienceSync && s.env === 'test' && !s.taProject)}
                    onClick={() => run(false)}
                  >
                    {busy
                      ? '处理中…'
                      : p.audienceSync
                        ? s.env === 'test'
                          ? '决策并同步 TA 分群'
                          : '决策并模拟同步'
                        : '执行预计算'}
                  </button>
                  {s.batches.length > 0 && (
                    <select
                      value={batch?.id ?? ''}
                      onChange={(e) => {
                        select(s.batches.find((a) => a.id === e.target.value))
                        mark(false)
                      }}
                    >
                      <option value="">历史批次</option>
                      {s.batches.map((a) => (
                        <option key={a.id}>{a.id}</option>
                      ))}
                    </select>
                  )}
                </div>
              </>
            )}
            {batch && (
              <>
                <div className="between">
                  <h3>
                    {preview ? '预检结果' : batch.id}　共 {batch.rows.length} 行，错误{' '}
                    {batch.rows.filter((r) => r.error).length} 行
                  </h3>
                  <div className="row">
                    {!preview && (
                      <button
                        onClick={() =>
                          download(
                            batch.id,
                            csv([
                              [
                                'line',
                                'player',
                                ...(p.experiment ? ['experiment_arm'] : []),
                                'action',
                                'model',
                                'state',
                                'error',
                              ],
                              ...batch.rows.map((r) => [
                                r.line,
                                r.player,
                                ...(p.experiment ? [r.eval?.arm] : []),
                                r.eval?.action,
                                r.eval?.model,
                                r.error ? '失败' : rowStatus(r),
                                r.error,
                              ]),
                            ]),
                          )
                        }
                      >
                        导出结果
                      </button>
                    )}
                    {p.audienceSync ? null : b.batch ? (
                      <button onClick={() => go(5)}>前往接入配置</button>
                    ) : (
                      <button
                        className="primary"
                        disabled={
                          preview ||
                          busy ||
                          batch.rows.some((r) => r.error) ||
                          batch.rows.every((r) => r.expires <= s.now)
                        }
                        onClick={() =>
                          post(
                            'batches/' + batch.id + '/activate',
                            { binding_id: b.id, version: b.version },
                            '已绑定，等待首次有效调用',
                          )
                        }
                      >
                        绑定本轮
                      </button>
                    )}
                  </div>
                </div>
                {!preview && p.id === 'coffeebar_0683' && (
                  <div className="stack">
                    <div className="row">
                      {p.actions.map((a) => (
                        <Tag key={a.id}>
                          {a.name} · {batch.rows.filter((r) => r.eval?.action === a.id).length} 人
                        </Tag>
                      ))}
                    </div>
                    <small>这里统计预计算名单。单节点邮件试发不计入画布触达或模型反馈。</small>
                  </div>
                )}
                <Table
                  heads={[
                    '行号',
                    '玩家',
                    ...(p.experiment ? ['预分组'] : []),
                    '路径',
                    '模型',
                    '有效期至',
                    '状态',
                  ]}
                >
                  {batch.rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.line}</td>
                      <td>{r.player}</td>
                      {p.experiment && <td>{r.eval?.arm ? experimentArms[r.eval.arm] : '未入组'}</td>}
                      <td>{r.eval?.action ?? '—'}</td>
                      <td>{r.eval?.model}</td>
                      <td>{format(r.expires)}</td>
                      <td>
                        {preview ? (r.error ?? '校验通过') : rowStatus(r)}
                        {r.eval?.usage &&
                          Object.entries(r.eval.excluded).map(([id, reason]) => (
                            <p key={id}>
                              {id} · {reason}
                            </p>
                          ))}
                      </td>
                    </tr>
                  ))}
                </Table>
              </>
            )}
          </>
        )
      ) : (
        <SimulatorPanel />
      )}
    </fieldset>
  )
}

export function SimulatorPanel() {
  const [c, config] = useState(structuredClone(journeyScenario)),
    [sim, reset] = useState(() => new Simulator(c)),
    [auto, play] = useState(false),
    [turn, change] = useState(0)
  const data = sim.report(),
    rounds = data[0].rewards.length
  function next() {
    if (rounds < 50) {
      sim.step()
      change((v) => v + 1)
    }
  }
  useEffect(() => {
    if (!auto) return
    if (rounds >= 20) {
      play(false)
      return
    }
    const t = setTimeout(next, 260)
    return () => clearTimeout(t)
  }, [auto, turn])
  const update = (patch: Partial<typeof c>) => {
    const cfg = { ...c, ...patch }
    config(cfg)
    reset(new Simulator(cfg))
  }
  return (
    <div className="stack">
      <div className="row">
        <Tag>模拟数据</Tag>第 {rounds} 轮　虚拟时间 {format(sim.now)}
      </div>
      <p>
        独立多渠道示例，目标为 24
        小时内登录。两种决策模式和随机基准使用相同玩家与潜在结果。离开面板后结束，不影响已发布策略。
      </p>
      <div className="fields four">
        {(['size', 'seed', 'share', 'delay'] as const).map((k, i) => (
          <label key={k}>
            {['每轮人数', '随机种子', 'A 组占比 (%)', '反馈延迟 (h)'][i]}
            <input
              type="number"
              value={c[k]}
              disabled={auto || !!rounds}
              onChange={(e) =>
                update({
                  [k]: Math.min(
                    [1000, 999999, 100, 720][i],
                    Math.max(i === 0 ? 1 : 0, Math.floor(+e.target.value)),
                  ),
                })
              }
            />
          </label>
        ))}
      </div>
      <Table heads={['模拟转化率', ...sim.actions.map((a) => a.name + ' (%)')]}>
        {c.rates.map((r, i) => (
          <tr key={i}>
            <td>{i ? 'B' : 'A'} 组</td>
            {r.map((v, j) => (
              <td key={j}>
                <input
                  type="number"
                  value={v}
                  disabled={auto || !!rounds}
                  onChange={(e) => {
                    const rates = structuredClone(c.rates)
                    rates[i][j] = Math.max(0, Math.min(100, +e.target.value))
                    update({ rates })
                  }}
                />
              </td>
            ))}
          </tr>
        ))}
      </Table>
      <div className="row">
        <button className="primary" disabled={rounds >= 20} onClick={() => play(!auto)}>
          {auto ? '暂停' : '连续运行至 20 轮'}
        </button>
        <button disabled={auto || rounds >= 50} onClick={next}>
          运行单轮
        </button>
        <button
          disabled={auto}
          onClick={() => {
            sim.advance(24)
            change(turn + 1)
          }}
        >
          推进 24 小时
        </button>
        <button
          onClick={() => {
            play(false)
            reset(new Simulator(c))
            change(0)
          }}
        >
          重置当前场景
        </button>
      </div>
      <h3>累计表现</h3>
      <Table heads={['决策模式', '已结算', '平均奖励', ...sim.actions.map((a) => a.name)]}>
        {data.map((d) => (
          <tr key={d.algorithm}>
            <td>{modeNames[d.algorithm]}</td>
            <td>{d.n}</td>
            <td>{percent(d.mean)}</td>
            {sim.actions.map((a, i) => (
              <td key={a.id}>
                {percent(rounds ? (d.counts[0][i] + d.counts[1][i]) / (rounds * c.size) : null)}
              </td>
            ))}
          </tr>
        ))}
      </Table>
      {!!rounds && (
        <>
          <h3>本轮路径分配</h3>
          <Table heads={['决策模式', '人群', ...sim.actions.map((a) => a.name)]}>
            {sim.report(1).flatMap((d) =>
              d.counts.map((counts, i) => {
                const n = counts.reduce((total, v) => total + v, 0)
                return (
                  <tr key={d.algorithm + i}>
                    <td>{modeNames[d.algorithm]}</td>
                    <td>
                      {i ? 'B' : 'A'} 组 · {n} 人
                    </td>
                    {counts.map((v, j) => (
                      <td key={j}>{percent(n ? v / n : null)}</td>
                    ))}
                  </tr>
                )
              }),
            )}
          </Table>
        </>
      )}
      {!!rounds && (
        <details>
          <summary>逐轮平均奖励</summary>
          <Table heads={['轮次', ...data.map((a) => modeNames[a.algorithm])]}>
            {data[0].rewards.map((_, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                {data.map((a) => (
                  <td key={a.algorithm}>{percent(a.rewards[i])}</td>
                ))}
              </tr>
            ))}
          </Table>
        </details>
      )}
    </div>
  )
}
