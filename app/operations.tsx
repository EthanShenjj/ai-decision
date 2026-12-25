import { modeNames } from '@/lib/paths'
import { useState } from 'react'
import {
  format,
  hour,
  isEffective,
  predictionStatus,
  reward,
  status,
  type Decision,
  type Interval,
  type LoginMonitor,
  type Receipt,
} from '@/lib/domain'
import {
  csv,
  Empty,
  FileBox,
  Modal,
  parseCSV,
  Select,
  Table,
  Tabs,
  Tag,
  type Filter,
  type Props,
} from './ui'
import { metrics } from '@/lib/metrics'
import { Ranking } from './strategies'
const writes = { pending: '待回写', accepted: '已接收', unknown: '待核对', rejected: '已拒绝' }
const hints: Record<string, string> = {
  PRECOMPUTE_MISSING: '检查批次绑定与玩家标识',
  PRECOMPUTE_EXPIRED: '预计算已过期，请新开轮次',
  ACTION_INELIGIBLE: '授权缺失或已变化，检查资格字段',
  IDENTITY_INVALID: '检查玩家身份映射',
  RUN_MISMATCH: '核对模板中的轮次',
  WRITE_TIMEOUT: '先核对 TA 接收情况',
  WRITE_REJECTED: '检查测试网关和权限',
  LLM_TIMEOUT: '检查模型响应时长和服务可用性',
  LLM_NOT_CONFIGURED: '在大模型配置中设置 API Key',
  LLM_ACTION_INVALID: '模型返回了不合格路径，检查决策要求',
  LLM_INVALID_RESPONSE: '模型输出格式错误，检查协议兼容性',
  LLM_IN_PROGRESS: '本轮正在推理，稍后重试',
  LLM_AUTH_FAILED: '请检查密钥和模型权限',
  LLM_RATE_LIMIT: '请检查服务商额度和限流',
  PAUSED: '策略已暂停',
  FEATURE_MISSING: '补充必填特征',
}
const range = ([a, b]: Interval) => format(a) + ' 至 ' + format(b)
export function Records({ s, b, filter, go, post }: Props & { filter: Filter }) {
  const p = b.config
  const [tab, switchTo] = useState(filter.status === '异常' ? 2 : 0),
    [q, search] = useState(''),
    [action, choose] = useState(filter.action ?? ''),
    [kind, select] = useState(
      filter.status === '异常' ? '' : (filter.status ?? (filter.settled ? '已结算' : '')),
    ),
    [code, setCode] = useState(''),
    [page, paginate] = useState(0),
    [id, open] = useState('')
  const [from, left] = useState(filter.from ?? ''),
    [to, right] = useState(filter.to ?? '')
  const match = (...v: string[]) => v.join(' ').toLowerCase().includes(q.trim().toLowerCase())
  const rows = metrics(s, from, to, action)
    .rows.filter(
      (d) =>
        match(d.id, d.player, p.run) &&
        (!kind ||
          (kind === '已转化'
            ? reward(d) === 1
            : kind === '已结算'
              ? reward(d) != null
              : status(d, s.now) === kind)),
    )
    .reverse()
  const items = s.requests
    .filter((r) => match(r.run, r.player, r.request) && (!code || r.error === code))
    .reverse()
  const issues = items.filter((r) => r.error)
  const errors = Array.from(new Set(s.requests.map((r) => r.error).filter(Boolean)))
  const preds = s.batches
    .flatMap((v) => v.rows)
    .filter((r) => match(r.player, r.id))
    .reverse()
  const n = [rows, preds, issues, items][tab].length
  const slice = <T,>(v: T[]) => v.slice(page * 20, (page + 1) * 20)
  const d = s.decisions.find((r) => r.id === id)
  return (
    <section className="panel inner stack">
      <Tabs
        names={['生效决策', '预计算', '异常请求', '全部请求']}
        index={tab}
        set={(v) => {
          switchTo(v)
          paginate(0)
          setCode('')
        }}
      />
      <div className="row" onChange={() => paginate(0)}>
        <input placeholder="搜索玩家、轮次或编号" value={q} onChange={(e) => search(e.target.value)} />
        {tab === 0 ? (
          <>
            <Select
              value={action}
              onChange={choose}
              options={{ '': '全部路径', ...Object.fromEntries(p.actions.map((a) => [a.id, a.name])) }}
            />
            <Select
              value={kind}
              onChange={select}
              options={{
                '': '全部状态',
                ...Object.fromEntries(
                  ['已结算', '已转化', '观察中', '已命中', '待补数据', '待核对', '待更正'].map((v) => [
                    v,
                    v,
                  ]),
                ),
              }}
            />
            <input type="date" value={from} onChange={(e) => left(e.target.value)} />至
            <input type="date" value={to} onChange={(e) => right(e.target.value)} />
          </>
        ) : tab >= 2 ? (
          <Select
            value={code}
            onChange={setCode}
            options={{
              '': '全部原因',
              ...Object.fromEntries(
                errors.map((e) => [e, e + ' (' + s.requests.filter((r) => r.error === e).length + ')']),
              ),
            }}
          />
        ) : null}
      </div>
      {!n ? (
        <Empty />
      ) : tab === 0 ? (
        <Table heads={['玩家', '决策编号', '路径', '生效时间', '回写', '状态', '奖励', '操作']}>
          {slice(rows).map((v) => (
            <tr key={v.id}>
              <td>{v.player}</td>
              <td>{v.id}</td>
              <td>{v.eval.action}</td>
              <td>{format(v.at)}</td>
              <td>
                {p.audienceSync
                  ? v.eval.action === 'no_action'
                    ? '已跳过'
                    : '已核对'
                  : writes[v.write]}
              </td>
              <td>
                <Tag tone={v.rewards.length ? 'green' : 'orange'}>{status(v, s.now)}</Tag>
              </td>
              <td>{reward(v) ?? '—'}</td>
              <td>
                <button className="text" onClick={() => open(v.id)}>
                  详情
                </button>
              </td>
            </tr>
          ))}
        </Table>
      ) : tab === 1 ? (
        <Table heads={['玩家', '预计算编号', '计算时间', '路径', '生效时间', '状态']}>
          {slice(preds).map((v) => {
            const d = s.decisions.find((d) => d.prediction === v.id)
            return (
              <tr key={v.id}>
                <td>{v.player}</td>
                <td>{v.id}</td>
                <td>{format(v.at)}</td>
                <td>{v.eval?.action}</td>
                <td>{format(d && isEffective(d) ? d.at : undefined)}</td>
                <td>{predictionStatus(v, d, v.id.startsWith(b.batch + '-'), s.now)}</td>
              </tr>
            )
          })}
        </Table>
      ) : (
        <Table heads={['请求批次 / 序号', '玩家', '轮次', '请求时间', '回执', '建议', '决策']}>
          {slice(tab === 2 ? issues : items).map((r) => (
            <tr key={r.id}>
              <td>
                <details>
                  <summary>
                    {r.request} / {r.index}
                  </summary>
                  <pre>{JSON.stringify(r.signals, null, 2)}</pre>
                </details>
              </td>
              <td>{r.player || '—'}</td>
              <td>{r.run}</td>
              <td>{format(r.at)}</td>
              <td>{r.error ?? (r.write === 'accepted' ? '成功' : '待核对')}</td>
              <td>{hints[r.error ?? ''] ?? '—'}</td>
              <td>
                {r.decision ? (
                  <button className="text" onClick={() => open(r.decision!)}>
                    详情
                  </button>
                ) : (
                  '未生效'
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <div className="row">
        共 {n} 条
        <button disabled={!page} onClick={() => paginate(page - 1)}>
          上一页
        </button>
        {page + 1}
        <button disabled={(page + 1) * 20 >= n} onClick={() => paginate(page + 1)}>
          下一页
        </button>
      </div>
      {d && (
        <Modal title={'决策详情 · ' + d.player} close={() => open('')}>
          <h3>
            {modeNames[p.algorithm]} · {d.id} · V{b.version} · {p.run} · {d.eval.model}
          </h3>
          <p>
            {isEffective(d) ? '生效' : '生成'} {format(d.at)}　截止 {format(d.end)}
            <br />
            预计算编号 {d.prediction ?? '无'}　重试{' '}
            {p.audienceSync ? d.attempts - 1 : s.requests.filter((r) => r.decision === id).length - 1} 次
          </p>
          <p>
            {p.audienceSync
              ? (b.sync?.groups.find((g) => g.action === d.eval.action)?.display ?? '未入群')
              : p.property + ' = ' + d.route}
            <br />
            回写 {writes[d.write]}　接收 {format(d.accepted)}　分群可见 {format(d.visible)}　渠道执行{' '}
            {d.delivery ?? '未知'}
          </p>
          <Ranking p={p} result={d.eval} />
          <h3>
            {status(d, s.now)} · 奖励 {reward(d) ?? '—'}
          </h3>
          <p>
            匹配事件 {d.event ?? '无'}　目标 {p.event}
            {d.event && (
              <>
                <br />
                发生 {format(d.eventAt)}　接收 {format(d.eventReceived)}
              </>
            )}
          </p>
          {d.gaps.map((g) => (
            <p key={g[0]}>未覆盖 {range(g)}</p>
          ))}
          {d.rewards.map((r, i) => (
            <p key={i}>
              修订 {i + 1}　奖励 {r.value}　{r.model}　{format(r.at)}
            </p>
          ))}
          <details>
            <summary>调用与重试快照</summary>
            <pre>
              {JSON.stringify(
                s.requests.filter((r) => r.decision === id),
                null,
                2,
              )}
            </pre>
          </details>
          {d.conflict ? (
            <button onClick={() => post('feedback/correct', { decision_id: id }, '已更正并重建')}>
              确认更正并重建模型
            </button>
          ) : (
            <button onClick={() => go(4)}>查看事件反馈</button>
          )}
        </Modal>
      )}
    </section>
  )
}
const iso = (n: number) => new Date(n).toISOString()
const local = (n: number) => format(n).replace(' ', 'T')
const eventHeader = 'event_id,player_key,event_name,occurred_at'
function LoginFeedback({ report: r, b, now }: { report: LoginMonitor; b: Props['b']; now: number }) {
  const stale = !r.checked || now - r.checked > hour / 2
  const action = (id: string) =>
    b.config.actions.find((a) => a.id === id)?.name ?? (id === 'tie' ? '并列' : id)
  return (
    <section className="panel inner stack">
      <div className="row">
        <h2>1772 · 自动登录反馈</h2>
        <Tag tone={r.error || stale ? 'orange' : 'green'}>
          {r.error ? '查询失败' : stale ? '同步延迟' : '最近同步成功'}
        </Tag>
        <Tag>
          共享模型 {r.model} · {r.samples} 条样本
        </Tag>
      </div>
      <p>
        上次成功 {format(r.checked || undefined)}　查询时项目最新 login {format(r.latest ?? undefined)}
        　北京时间
      </p>
      {r.error && (
        <p role="alert">
          {format(r.failedAt)}　{r.error}，下次同步自动重试。下表保留上次成功的结果。
        </p>
      )}
      <p>每 15 分钟检查各轮次的决策。72 小时内首次登录记 1，未登录需等数据更新后记 0。无需重复导入。</p>
      {r.progressCheck ? (
        <p>
          固定订单数、实付金额和渠道资格，比较 {r.progressCheck.actions.map(action).join('、')}{' '}
          的模型均值。会员进度 15 时首选{action(r.progressCheck.low)}，进度 85 时首选
          {action(r.progressCheck.high)}。该试算仅检查模型偏好。
        </p>
      ) : (
        <p>个性化检查等待样本。至少两条路径都需有会员进度 ≤ 15 和 ≥ 85 的已结算记录。</p>
      )}
      {r.rows.length > 0 && (
        <Table heads={['轮次', '决策路径', '决策时间', '窗口截止', '首次登录', '结算状态']}>
          {r.rows
            .slice(-50)
            .reverse()
            .map((row) => (
              <tr key={row.id}>
                <td title={row.id}>{row.run}</td>
                <td>{action(row.action)}</td>
                <td>{format(row.at)}</td>
                <td>{format(row.end)}</td>
                <td>{format(row.first)}</td>
                <td>
                  <Tag tone={row.reward != null && !row.conflict ? 'green' : 'orange'}>
                    {row.conflict
                      ? '待复核'
                      : row.reward != null
                        ? '奖励 ' + row.reward
                        : row.first != null
                          ? '已登录，待结算'
                          : now < row.end
                            ? '观察中'
                            : '等待数据更新'}
                  </Tag>
                </td>
              </tr>
            ))}
        </Table>
      )}
      <p>
        共 {r.rows.length} 条{r.rows.length > 50 ? '，展示最近 50 条' : ''}　已排除演示账号{' '}
        {r.skipped.demo} 条、投递异常 {r.skipped.delivery} 条、窗口重叠 {r.skipped.overlap} 条
      </p>
    </section>
  )
}
export function Feedback({ s, b, post, notify, go }: Props) {
  const p = b.config,
    first = s.coverage.at(-1)?.[1] ?? s.decisions[0]?.at ?? s.now - hour
  const [start, left] = useState(local(first)),
    [end, right] = useState(local(s.now)),
    [text, set] = useState(eventHeader),
    [full, confirm] = useState(false),
    [hours, setHours] = useState(p.hours)
  const [receipt, show] = useState<Receipt & { settled: number; current: number }>()
  const [batch, rename] = useState('import_' + Date.now())
  const pending = s.decisions.filter((d) => status(d, s.now) === '待补数据')
  const corrections = s.decisions.filter((d) => d.conflict)
  const latest = s.decisions.findLast((d) => !d.rewards.length && d.write === 'accepted')
  function sample(d: Decision) {
    if (s.now <= d.at) return notify('请先推进模拟时间')
    const t = Math.min(d.at + hour, d.end - 1, s.now - 1)
    set(csv([eventHeader.split(','), ['demo_' + d.id, d.player, p.event, iso(t)]]))
    left(local(d.at))
    right(local(s.now))
    confirm(false)
  }
  async function send() {
    try {
      const events = parseCSV(text)
      if (!events.length && text.trim() !== eventHeader) throw Error('零事件批次请保留标准表头')
      const res = await post<Receipt & { settled: number; current: number }>('feedback/import', {
        binding_id: b.id,
        batch_id: batch,
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        coverage_start: iso(Date.parse(start + '+08:00')),
        coverage_end: iso(Date.parse(end + '+08:00')),
        is_complete: full,
        events,
      })
      if (res) {
        show(res)
        rename('import_' + Date.now())
        confirm(false)
      }
    } catch (e) {
      notify(String(e))
    }
  }
  return (
    <div className="stack">
      {s.login1772 && <LoginFeedback report={s.login1772} b={b} now={s.now} />}
      {s.env === 'simulation' && (
        <div className="panel inner row">
          <Tag>虚拟时间</Tag>
          {format(s.now)}
          <input
            type="number"
            className="num"
            value={hours}
            onChange={(e) => setHours(+e.target.value)}
          />
          小时
          <button
            onClick={async () => {
              const data = await post<{ now: number }>('advance', { hours }, '已推进模拟时间')
              if (data) right(local(data.now))
            }}
          >
            推进时间
          </button>
        </div>
      )}
      <div className="editor">
        <section className="panel inner stack">
          <h2>导入原始事件</h2>
          <p>
            {p.source} / {p.population}　目标 {p.event}
          </p>
          <label>
            数据批次
            <input value={batch} onChange={(e) => rename(e.target.value)} />
          </label>
          <div className="fields">
            <label>
              覆盖起点（北京时间）
              <input
                type="datetime-local"
                step="1"
                value={start}
                onChange={(e) => left(e.target.value)}
              />
            </label>
            <label>
              覆盖截止（不含）
              <input
                type="datetime-local"
                step="1"
                value={end}
                onChange={(e) => right(e.target.value)}
              />
            </label>
          </div>
          {s.env === 'simulation' && latest && (
            <div className="row">
              <button onClick={() => sample(latest)}>填入 {latest.player} 的模拟事件</button>
              <button onClick={() => set(eventHeader)}>仅保留表头</button>
            </div>
          )}
          <FileBox value={text} set={set} notify={notify} />
          <p>零事件批次只保留表头。未确认完整时仅接收事件，不推进覆盖。</p>
          <label className="row">
            <input type="checkbox" checked={full} onChange={(e) => confirm(e.target.checked)} />
            确认此人群在该时间段的数据完整
          </label>
          <button className="primary" onClick={send}>
            提交反馈
          </button>
          {receipt && (
            <div>
              已接收 {receipt.accepted}　重复 {receipt.duplicate}　当前版本新结算 {receipt.current}
              　全部版本新结算 {receipt.settled}
              {receipt.errors.map((e) => (
                <p key={e}>{e}</p>
              ))}
            </div>
          )}
        </section>
        <section className="panel inner stack">
          <h2>覆盖与结算</h2>
          <p>已覆盖区间</p>
          {s.coverage.map((g) => (
            <Tag key={g[0]} tone="green">
              {range(g)}
            </Tag>
          ))}
          {!s.coverage.length && <p>尚未确认完整覆盖</p>}
          <div className="row">
            待补数据 {pending.length} 人
            <button className="text" onClick={() => go(3, { status: '待补数据' })}>
              查看记录
            </button>
          </div>
          {[...new Set(pending.flatMap((d) => d.gaps.map(range)))].slice(0, 8).map((v) => (
            <p key={v}>缺口 {v}</p>
          ))}
          <div className="row">
            迟到待更正 {corrections.length} 人
            <button className="text" onClick={() => go(3, { status: '待更正' })}>
              前往复核
            </button>
          </div>
          <h3>近期反馈</h3>
          {s.receipts
            .slice(-6)
            .reverse()
            .map((v) => (
              <details key={v.batch_id}>
                <summary>
                  {v.batch_id}　{v.errors.length ? '校验失败' : v.is_complete ? '已覆盖' : '仅接收'}
                </summary>
                <p>
                  {range([v.coverage_start, v.coverage_end])}　接收 {v.accepted}　重复 {v.duplicate}
                </p>
                {v.errors.map((e) => (
                  <p key={e}>{e}</p>
                ))}
              </details>
            ))}
        </section>
      </div>
    </div>
  )
}
