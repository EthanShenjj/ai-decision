import { financials } from '@/lib/profit'
import { isCoffeebarExperiment } from '@/lib/coffeebar-v310'
import { breakdown } from './profit'
import { modeNames } from '@/lib/paths'
import { useState } from 'react'
import {
  format,
  experimentArms,
  hour,
  modelWindow,
  windowSummary,
  anchorNames,
  attributionStart,
  deliveryNames,
  windowHours,
  isEffective,
  predictionStatus,
  reward,
  converted,
  money,
  settledCents,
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
import { filteredRecords } from '@/lib/metrics'
import { Ranking } from './strategies'
const writes = {
  withheld: '已取消触达',
  pending: '待回写',
  accepted: '已接收',
  unknown: '待核对',
  rejected: '已拒绝',
}
function deliveryLabel(d: Decision) {
  if (d.delivery) return deliveryNames[d.delivery as keyof typeof deliveryNames] ?? '未知'
  if (d.eval.action === 'no_action' || d.eval.blocked) return '无需触达'
  if (!isEffective(d)) return '回写未确认'
  if (d.hermesAttempt) return '已尝试，未确认成功'
  return d.requiresExecution ? '待执行回执' : '未知'
}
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

export function CreditAudit({ audit }: { audit: NonNullable<Decision['creditAudit']> }) {
  return (
    <div>
      <strong>无关联标识的订单 · 渠道归因窗口 {audit.windowHours} 小时</strong>
      <small>
        历史关联订单 {audit.linked} 笔 · 不触达对照 {audit.controls} 条。有效的订单关联标识优先。
      </small>
      {!!audit.withheld.length && (
        <details>
          <summary>{audit.withheld.length} 笔实际支付保留在财务记录中，未计入渠道响应</summary>
          {!!audit.ambiguousTiming && (
            <small>
              其中 {audit.ambiguousTiming} 笔同价订单的成交时延与自然付费或早前触达重叠，无法确定来源。
            </small>
          )}
          {audit.withheld.map(({ event, reason }) => (
            <small key={event}>
              {event} ·{' '}
              {reason === 'late'
                ? '超过动态归因窗口'
                : audit.ambiguousTiming
                  ? '疑似自然付费或同价订单来源不明'
                  : '疑似自然付费'}
            </small>
          ))}
        </details>
      )}
    </div>
  )
}
export function Records({ s, b, filter, go, post }: Props & { filter: Filter }) {
  const p = b.config
  const [tab, switchTo] = useState(filter.status === '异常' ? 2 : 0),
    [arm, pickArm] = useState<string>(filter.arm ?? ''),
    [q, search] = useState(''),
    [action, choose] = useState(filter.action ?? ''),
    [kind, select] = useState(filter.status === '异常' ? '' : (filter.status ?? '')),
    [code, setCode] = useState(''),
    [page, paginate] = useState(0),
    [id, open] = useState('')
  const [from, left] = useState(filter.from ?? ''),
    [to, right] = useState(filter.to ?? '')
  const match = (...v: string[]) => v.join(' ').toLowerCase().includes(q.trim().toLowerCase())
  const records = filteredRecords(s, from, to, action)
  const rows = (p.experiment ? records.generated : records.rows)
    .filter(
      (d) =>
        match(d.id, d.player, p.run) &&
        (!arm || d.eval.arm === arm) &&
        (!kind ||
          (kind === '已转化'
            ? converted(d)
            : kind === '已结算'
              ? reward(d) != null
              : status(d, s.now) === kind)),
    )
    .reverse()
  const items = records.requests
    .filter((r) => match(r.run, r.player, r.request) && (!code || r.error === code))
    .reverse()
  const issues = items.filter((r) => r.error)
  const errors = Array.from(new Set(records.requests.map((r) => r.error).filter(Boolean)))
  const preds = records.predictions.filter((r) => match(r.player, r.id)).reverse()
  const n = [rows, preds, issues, items][tab].length
  const slice = <T,>(v: T[]) => v.slice(page * 20, (page + 1) * 20)
  const d = s.decisions.find((r) => r.id === id)
  const predictionId = d?.prediction
  const prediction = predictionId
    ? s.batches
        .find((batch) => predictionId.startsWith(batch.id + '-'))
        ?.rows.find((row) => row.id === predictionId)
    : undefined
  return (
    <section className="panel inner stack">
      <Tabs
        names={[p.experiment ? '全部决策' : '生效决策', '预计算', '异常请求', '全部请求']}
        index={tab}
        set={(v) => {
          switchTo(v)
          paginate(0)
          setCode('')
        }}
      />
      {p.experiment && tab === 0 && (
        <div className="between">
          <small>实验包括回写失败的入组用户。下表为路径归因，增量报告按统一窗口统计原始事件。</small>
          <button className="text" onClick={() => go(9)}>
            返回增量报告
          </button>
        </div>
      )}
      <div className="row" onChange={() => paginate(0)}>
        <input
          aria-label="搜索玩家、轮次或编号"
          placeholder="搜索玩家、轮次或编号"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        {p.experiment && tab === 0 && (
          <Select
            label="实验组"
            value={arm}
            onChange={pickArm}
            options={{ '': '全部实验组', ...experimentArms }}
          />
        )}
        <Select
          label="路径"
          value={action}
          onChange={(value) => {
            choose(value)
            setCode('')
          }}
          options={{ '': '全部路径', ...Object.fromEntries(p.actions.map((a) => [a.id, a.name])) }}
        />
        {tab === 0 ? (
          <Select
            label="决策状态"
            value={kind}
            onChange={select}
            options={{
              '': '全部状态',
              ...Object.fromEntries(
                [
                  '已结算',
                  '已转化',
                  '观察中',
                  '已命中',
                  '待执行回执',
                  '辅助触达',
                  '发送失败',
                  '被拦截',
                  '待补数据',
                  ...(p.revenue ? ['待补金额'] : []),
                  '待核对',
                  '待更正',
                ].map((v) => [v, v]),
              ),
            }}
          />
        ) : tab >= 2 ? (
          <Select
            label="异常原因"
            value={code}
            onChange={setCode}
            options={{
              '': '全部原因',
              ...Object.fromEntries(
                errors.map((e) => [
                  e,
                  e + ' (' + records.requests.filter((r) => r.error === e).length + ')',
                ]),
              ),
            }}
          />
        ) : null}
        <input
          aria-label="开始日期"
          type="date"
          value={from}
          max={to}
          onChange={(e) => {
            left(e.target.value)
            setCode('')
          }}
        />
        至
        <input
          aria-label="结束日期"
          type="date"
          value={to}
          min={from}
          onChange={(e) => {
            right(e.target.value)
            setCode('')
          }}
        />
      </div>
      {!n ? (
        <Empty />
      ) : tab === 0 ? (
        <Table
          heads={[
            '玩家',
            ...(p.experiment ? ['实验组'] : []),
            '决策编号',
            '路径',
            p.experiment ? '决策时间' : '生效时间',
            '回写',
            ...(p.experiment?.verification ? ['Hermes 执行'] : []),
            '状态',
            p.revenue ? '收入' : '奖励',
            ...(p.revenue?.costs ? ['净收益'] : []),
            '操作',
          ]}
        >
          {slice(rows).map((v) => (
            <tr key={v.id}>
              <td>{v.player}</td>
              {p.experiment && <td>{v.eval.arm ? experimentArms[v.eval.arm] : '未入组'}</td>}
              <td>{v.id}</td>
              <td>
                {v.eval.action}
                {v.eval.uplift?.exploring && <small>随机探索</small>}
              </td>
              <td>{format(v.at)}</td>
              <td>
                {p.audienceSync
                  ? v.eval.action === 'no_action'
                    ? '已跳过'
                    : '已核对'
                  : writes[v.write]}
              </td>
              {p.experiment?.verification && (
                <td>{v.executionInvalid ? '执行异常' : deliveryLabel(v)}</td>
              )}
              <td>
                <Tag tone={status(v, s.now) === '已结算' ? 'green' : 'orange'}>{status(v, s.now)}</Tag>
              </td>
              <td>{p.revenue ? money(settledCents(v)) : (reward(v) ?? '—')}</td>
              {p.revenue?.costs && <td>{isEffective(v) ? money(financials(p, v).netCents) : '—'}</td>}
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
            {isEffective(d) ? '生效' : '生成'} {format(d.at)}　
            {anchorNames[d.attributionFrom ?? 'decision']}起算 {windowHours(p, d.eval.action)} 小时
            <br />
            {attributionStart(d) === undefined
              ? status(d, s.now)
              : (d.creditAudit ? '结算 ' : '归因 ') +
                format(attributionStart(d)) +
                ' 至 ' +
                format(d.end) +
                '（不含）'}
            <br />
            预计算编号 {d.prediction ?? '无'}
            {d.prediction && ' · 计算时间 ' + (prediction ? format(prediction.at) : '未记录')}　重试{' '}
            {p.audienceSync ? d.attempts - 1 : s.requests.filter((r) => r.decision === id).length - 1} 次
          </p>
          <p>
            {p.audienceSync
              ? (b.sync?.groups.find((g) => g.action === d.eval.action)?.display ?? '未入群')
              : p.property + ' = ' + d.route}
            <br />
            回写 {writes[d.write]}　接收 {format(d.accepted)}　分群可见 {format(d.visible)}　渠道执行{' '}
            {deliveryLabel(d)}
          </p>
          {d.executionInvalid && <p role="alert">Hermes 执行异常，请在增量报告中核对该决策编号。</p>}
          {d.hermesAttempt && !d.hermes && (
            <p>
              Hermes 流程 {d.hermesAttempt.flow}　节点 {d.hermesAttempt.node}　推送日期{' '}
              {d.hermesAttempt.day}，尚无明确结果。
            </p>
          )}
          {d.hermes && (
            <p>
              Hermes 流程 {d.hermes.flow}　节点 {d.hermes.node}　消息 {d.hermes.message ?? '—'}
              <br />
              核对时间 {format(d.hermes.observed)}
            </p>
          )}
          {d.executions?.map((e) => (
            <p key={e.delivery}>
              {deliveryNames[e.delivery]} · 发生 {format(e.at)} · 收到 {format(e.received)}　{e.id}
            </p>
          ))}
          <Ranking p={p} result={d.eval} />
          {!p.experiment && (
            <small>等待对照数据。这里只记录本策略的决策，未执行路径的结算不可观测。</small>
          )}
          {p.revenue?.costs && isEffective(d) && (
            <p>
              净收益 {money(financials(p, d).netCents)} · {breakdown(financials(p, d).costs)}
              {financials(p, d).pending && ' · 待确认，仅计已发生费用'}
              {p.revenue.uplift?.v250?.balanced && (
                <small>
                  此处保留原结算金额。后续对账的退款、履约及其他费用在训练时扣减，可在模型版本中查看汇总。
                </small>
              )}
            </p>
          )}
          <h3>
            {status(d, s.now)} · 奖励 {reward(d) ?? '—'}
          </h3>
          {p.revenue && d.revenue && (
            <p>
              {d.creditAudit ? '实际支付' : '归属事件'} {d.revenue.eventIds.length} 条 · 当前汇总{' '}
              {d.revenue.missing ? '缺少金额' : money(d.revenue.amountCents)} · 训练上限{' '}
              {money(p.revenue.capCents)}
              <br />
              {d.revenue.eventIds.join('、')}
            </p>
          )}
          {d.creditAudit && <CreditAudit audit={d.creditAudit} />}
          {d.attribution && (
            <p>
              {
                {
                  direct: '事件指定决策',
                  last: '最后一次触达',
                  unique: '唯一窗口',
                  assisted: '其他决策获得归因，本次不训练',
                  unresolved:
                    d.creditAudit?.withheld.length && !d.ambiguous
                      ? '未计入渠道响应'
                      : '无法确定归属，暂不训练',
                }[d.attribution.method]
              }
              {' · 事件 ' + d.attribution.event}
              {d.attribution.owner && ' · 归属 ' + d.attribution.owner}
            </p>
          )}
          <p>
            {d.creditAudit ? '渠道响应事件' : '匹配事件'} {d.event ?? '无'}　目标 {p.event}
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
              修订 {i + 1}　奖励 {r.value}　{r.model}　{format(r.at)}{' '}
              {r.amountCents !== undefined && ' · 收入 ' + money(r.amountCents)}
              {r.costs && ' · 成本 ' + money(r.costs.totalCents) + ' · 净收益 ' + money(r.netCents)}
              {i === d.rewards.length - 1 && reward(d) === undefined && ' · 已停用'}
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
function HermesReceipts({ s, b }: Pick<Props, 's' | 'b'>) {
  return (
    <details className="panel inner">
      <summary>Hermes 执行回执接入 · 本轮已关闭手工导入</summary>
      <p>
        {s.env === 'test'
          ? '服务端需配置 HERMES_EXECUTION_MAP，并通过 Authorization 请求头携带 Bearer FEEDBACK_TOKEN。'
          : '仅限当前模拟工作区，回执不会触发实际发送。'}
        回执编号用于去重。请按实际记录填写流程、节点和消息标识，发生时间须采用带时区的 ISO 格式。
        可用状态为 sent、delivered、failed、blocked。
      </p>
      <p>
        仅在确认已包含所有执行记录（包括错发、重复发送及不触达误发）时，才可在请求体顶层附上
        complete_through，填写带时区的 ISO 覆盖截止时间。零发送区间可提交空 receipts 数组和覆盖截止时间。
      </p>
      <pre>
        POST /api/v1/experiments/{b.id}/hermes?env={s.env}
      </pre>
      <pre>
        {JSON.stringify(
          {
            receipts: [
              {
                receipt_id: '<回执编号>',
                decision_id: '<决策编号>',
                run_id: b.config.run,
                player_key: '<玩家标识>',
                action_id: '<决策路径>',
                route: '<路由值>',
                flow_uuid: '<流程 UUID>',
                node_id: '<节点 ID>',
                message_id: '<消息 ID>',
                delivery: '<执行状态>',
                occurred_at: '<实际发生时间>',
              },
            ],
          },
          null,
          2,
        )}
      </pre>
    </details>
  )
}

function ExecutionImport({ s, b, post, notify }: Pick<Props, 's' | 'b' | 'post' | 'notify'>) {
  const header = 'receipt_id,player_key,action_id,delivery,occurred_at'
  const [text, set] = useState(header)
  const [busy, working] = useState(false)
  const [summary, show] = useState('')
  const waiting = s.decisions.filter((d) => status(d, s.now) === '待执行回执')
  function update(value: string) {
    set(value)
    show('')
  }
  async function send() {
    working(true)
    try {
      const receipts = parseCSV(text)
      if (!receipts.length) throw Error('请填写至少一条渠道回执')
      const r = await post<{ accepted: number; duplicate: number; settled: number }>(
        'executions/import',
        { binding_id: b.id, receipts },
        '已核对渠道回执',
      )
      if (r)
        show('新增 ' + r.accepted + ' 条，重复 ' + r.duplicate + ' 条，本次结算 ' + r.settled + ' 条')
    } catch (e) {
      notify(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <details className="panel inner">
      <summary>导入渠道执行回执 · 待回执 {waiting.length} 人</summary>
      <fieldset disabled={busy} className="stack">
        <p>
          只导入当前版本的实际渠道结果。sent 已发送，delivered 已送达，failed 发送失败，blocked
          被拦截。每条回执需有唯一编号，时间填写带时区的实际发生时间。
        </p>
        <code>{header}</code>
        <FileBox label="渠道执行回执" value={text} set={update} notify={notify} reading={working} />
        <div className="row">
          {s.env === 'simulation' && waiting.length > 0 && (
            <button
              onClick={() =>
                update(
                  csv([
                    header.split(','),
                    ...waiting
                      .slice(0, 500)
                      .map((d) => [
                        'demo_' + d.id,
                        d.player,
                        d.eval.action,
                        d.attributionFrom!,
                        iso(s.now),
                      ]),
                  ]),
                )
              }
            >
              模拟当前时刻执行成功
            </button>
          )}
          <button className="primary" onClick={send}>
            导入执行回执
          </button>
          {summary && <span role="status">{summary}</span>}
        </div>
      </fieldset>
    </details>
  )
}
export function Feedback({ s, b, post, notify, go }: Props) {
  const p = b.config,
    payments = !!(p.experiment?.uplift || p.experiment?.economics),
    eventHeader = 'event_id,player_key,event_name,occurred_at' + (p.revenue ? ',amount_cents' : ''),
    first = s.coverage.at(-1)?.[1] ?? s.decisions[0]?.at ?? s.now - hour
  const [start, left] = useState(local(first)),
    [end, right] = useState(local(s.now)),
    [text, set] = useState(eventHeader),
    [full, confirm] = useState(false),
    [hours, setHours] = useState(p.experiment ? Math.max(p.hours, modelWindow(p)) : modelWindow(p))
  const [receipt, show] = useState<Receipt & { settled: number; current: number }>()
  const [batch, rename] = useState('import_' + Date.now())
  const [busy, working] = useState(false)
  const from = Date.parse(start + '+08:00')
  const to = Date.parse(end + '+08:00')
  const validRange = from < to && to <= s.now
  function changed() {
    confirm(false)
    show(undefined)
  }
  function updateCSV(value: string) {
    set(value)
    changed()
  }
  const pending = s.decisions.filter((d) => status(d, s.now) === '待补数据')
  const corrections = s.decisions.filter((d) => d.conflict)
  const latest = s.decisions.findLast(
    (d) => !d.rewards.length && d.write === 'accepted' && attributionStart(d) !== undefined,
  )
  function sample(d: Decision) {
    const anchor = attributionStart(d)!
    if (s.now <= anchor) return notify('请先推进模拟时间')
    const t = Math.min(anchor + hour, d.end - 1, s.now - 1)
    updateCSV(
      csv([
        eventHeader.split(','),
        [
          'demo_' + d.id,
          d.player,
          p.event,
          iso(t),
          ...(p.revenue ? [Math.min(1000, p.revenue.capCents)] : []),
        ],
      ]),
    )
    left(local(anchor))
    right(local(s.now))
  }
  async function send() {
    if (busy || !validRange) return
    working(true)
    try {
      const events = parseCSV(text)
      const header = text.trim().split(',')
      const optional = [
        'decision_id',
        ...(p.experiment && !p.revenue ? ['amount_cents'] : []),
        ...(p.revenue?.costs ? ['coupon_cost_cents', 'gift_cost_cents'] : []),
      ]
      const base = eventHeader.split(',').length
      if (
        !events.length &&
        (header.slice(0, base).join(',') !== eventHeader ||
          new Set(header).size !== header.length ||
          header.slice(base).some((k) => !optional.includes(k)))
      )
        throw Error('零事件批次请保留标准表头')
      const res = await post<Receipt & { settled: number; current: number }>('feedback/import', {
        binding_id: b.id,
        batch_id: batch,
        source_id: p.source,
        population_id: p.population,
        event_name: p.event,
        coverage_start: iso(from),
        coverage_end: iso(to),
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
    } finally {
      working(false)
    }
  }
  const execution = p.experiment?.verification ? (
    <HermesReceipts s={s} b={b} />
  ) : (
    <ExecutionImport key={b.id} s={s} b={b} notify={notify} post={post} />
  )
  if (s.env === 'test' && isCoffeebarExperiment(p))
    return (
      <div className="stack">
        <div className="panel inner stack">
          <h2>1772 · 自动登录{payments && '与支付'}反馈</h2>
          <p>
            按首次入组查询三组的 72 小时登录。无登录样本需等待数据推进到窗口结束后再确认，7
            天内回查迟到事件。此实验不接受手工覆盖登录。
            {payments &&
              '收入独立查询同一窗口内的 order_payment_succeeded，按订单去重后汇总人民币实付金额。'}
          </p>
          <div className="row">
            <button onClick={() => go(9)}>查看增量报告与同步状态</button>
            <button onClick={() => go(3)}>查看决策记录</button>
          </div>
        </div>
        {execution}
      </div>
    )
  return (
    <div className="stack">
      {s.login1772 && <LoginFeedback report={s.login1772} b={b} now={s.now} />}
      {p.experiment && (
        <div className="panel inner between">
          <p>
            三组实验统一观察 {p.hours} 小时。请覆盖所有入组玩家，包含未触达或回写失败玩家的自然转化。
          </p>
          <button onClick={() => go(9)}>查看增量报告</button>
        </div>
      )}
      {s.env === 'simulation' && (
        <div className="panel inner row">
          <Tag>虚拟时间</Tag>
          {format(s.now)}
          <input
            type="number"
            className="num"
            aria-label="推进虚拟时间（小时）"
            min={1}
            max={8760}
            value={hours}
            onChange={(e) => setHours(+e.target.value)}
          />
          小时
          <button
            disabled={busy || !Number.isInteger(hours) || hours < 1 || hours > 8760}
            onClick={async () => {
              working(true)
              try {
                const data = await post<{ now: number }>('advance', { hours }, '已推进模拟时间')
                if (data) {
                  right(local(data.now))
                  changed()
                }
              } finally {
                working(false)
              }
            }}
          >
            推进时间
          </button>
        </div>
      )}
      {execution}
      <div className="editor">
        <fieldset disabled={busy} className="panel inner stack">
          <h2>导入原始事件</h2>
          <p>
            {p.source} / {p.population}　目标 {p.event}
          </p>
          <p>归因窗口 · {windowSummary(p)}。到期且数据覆盖完整的路径可先结算。</p>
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
                onChange={(e) => {
                  left(e.target.value)
                  changed()
                }}
              />
            </label>
            <label>
              覆盖截止（不含）
              <input
                type="datetime-local"
                step="1"
                value={end}
                onChange={(e) => {
                  right(e.target.value)
                  changed()
                }}
              />
            </label>
          </div>
          {!validRange && <small>覆盖起点须早于截止时间，截止时间不能晚于当前环境时间。</small>}
          {s.env === 'simulation' && latest && (
            <div className="row">
              <button onClick={() => sample(latest)}>填入 {latest.player} 的模拟事件</button>
              <button onClick={() => updateCSV(eventHeader)}>仅保留表头</button>
            </div>
          )}
          <FileBox value={text} set={updateCSV} notify={notify} reading={working} />
          {p.experiment && !p.revenue && !isCoffeebarExperiment(p) && (
            <p>
              若转化事件含收入，请为每条事件追加 amount_cents 列，填人民币整数分。
              未提供完整金额时仅统计转化，增量收入和 ROI 留空。
            </p>
          )}
          {p.revenue && (
            <p>
              每笔支付一行，用唯一 event_id 去重。amount_cents 填人民币整数分，例如 1990 表示
              ¥19.90。同一窗口多笔合计后按 {money(p.revenue.capCents)}{' '}
              封顶训练。无支付时请提交完整覆盖的空批次。
              {p.revenue.costs &&
                '可追加 coupon_cost_cents 和 gift_cost_cents 两列，填每笔支付实际承担的补贴分值，未核销填 0。同一决策某项全空时按配置计一次，有明细时只合计明细。按触达计费的礼包以配置为准。'}
            </p>
          )}
          {p.revenue?.uplift?.v250?.adaptive ? (
            <p>
              可追加 decision_id
              列标明来源，优先使用可核验的关联标识。历史证据充足时，系统会在配置的窗口内对未关联订单调整归因范围。
              {p.revenue.uplift.v250.balanced
                ? '同价订单会结合历史成交时延、同渠道重复触达及相近时段的自然支付判断来源。'
                : p.revenue.uplift.v250.intelligent &&
                  '同价订单还会参考历史成交时延和同渠道触达记录，来源不明时只保留实际支付。'}
              疑似自然付费和超过动态窗口的订单仍保留在实际支付与净收益中，未计入渠道响应。
            </p>
          ) : (
            p.multiTouch && (
              <p>
                可在表头末尾添加 decision_id
                列指定实际转化来源。留空时按窗口内最后一次触达归因，无法匹配的编号将待核对。
              </p>
            )
          )}
          <p>零事件批次只保留表头。未确认完整时仅接收事件，不推进覆盖。</p>
          <label className="row">
            <input type="checkbox" checked={full} onChange={(e) => confirm(e.target.checked)} />
            确认此人群在该时间段的数据完整
          </label>
          <button className="primary" disabled={!validRange} onClick={send}>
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
        </fieldset>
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
