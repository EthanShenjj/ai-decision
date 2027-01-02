import { useState } from 'react'
import { count, Tag, Table, CSVFileButton, parseCSV, download, csv, type Props } from './ui'
import { format, money, percent, experimentArms, type Row } from '@/lib/domain'
import type { operations41 } from '@/lib/operations41'
import type { commercialCenter } from '@/lib/commercial-center'
type Ops = ReturnType<typeof operations41>
type Center = ReturnType<typeof commercialCenter>
const stages = ['人工与先验', '全局', '分群', '个性化']
const display = (n: number | null | undefined) => (n == null ? '—' : count(Math.round(n * 100) / 100))
function jsonFile(name: string, value: unknown) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
  )
  link.download = name + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
}
export function AdaptivePlan({ plan: v }: { plan: Ops['plan'] }) {
  return (
    <details className="exp-interim" open>
      <summary>智能冷启动 4.0 · 分级学习</summary>
      <p>
        最多保留 {v.k} 个候选，含不触达。
        {v.active
          ? '实际探索不超过 AI 组的 ' + v.active + '%。'
          : '当前暂停探索，请先核实单价、流量与授权。'}
      </p>
      <Table heads={['阶段', '所需探测', '所需流量', '最少天数']}>
        {v.steps.map((x) => (
          <tr key={x.level}>
            <td>
              L{x.level} {stages[x.level]}
            </td>
            <td>{display(x.need)}</td>
            <td>{display(x.people)}</td>
            <td>{display(x.days)}</td>
          </tr>
        ))}
      </Table>
      <small>
        按历史目标率和各动作均匀覆盖估算。前两级只调整探索，模型接管需要保留样本验证和独立确认。
      </small>
    </details>
  )
}
function Setup({ v, b, post }: { v: Ops } & Pick<Props, 'b' | 'post'>) {
  const [rows, update] = useState<Row[]>([])
  const [ref, set] = useState(''),
    [error, show] = useState(''),
    [busy, wait] = useState(false)
  const [result, checked] = useState<string>()
  const p = b.config
  const auto = p.experiment?.optimization?.intelligence?.program?.autopilot
  const fields = auto?.journey
    ? [
        'send_hour',
        'active_hour',
        'utc_offset',
        'gap_hours',
        'weekly_max',
        ...(auto.journey.sequence ? ['next_action', 'next_hour', 'third_action', 'third_hour'] : []),
      ]
    : []
  const path = 'experiments/' + b.id + '/'
  const run = async (fn: () => Promise<void>) => {
    wait(true)
    try {
      await fn()
    } finally {
      wait(false)
    }
  }
  const check = () =>
    run(async () => {
      checked('')
      const data = await post<{ intake: boolean; blocked: string[]; scanned?: number }>(
        path + 'preflight',
        {},
      )
      if (data)
        checked(
          (data.scanned == null ? '' : '扫描 ' + data.scanned + ' 个流程。') +
            (data.intake ? '入组条件已满足。' : '待处理 · ' + data.blocked.join('、')),
        )
    })
  return (
    <div className="stack">
      <div className="between">
        <strong>实验启动检查</strong>
        <div className="row">
          <button disabled={busy} onClick={check}>
            {busy ? '处理中…' : '检查入组条件'}
          </button>
          <button onClick={() => jsonFile(p.run + '-draft', v.draft)}>下载画布草稿</button>
        </div>
      </div>
      {result && <p role="status">{result}</p>}
      <small>
        仅生成本地编排草稿。授权信息、素材和发送计划需在 Hermes 核准。失败、不匹配与静默均结束流程。
      </small>
      {v.scan && (
        <small>
          最近核验 {format(v.scan.checked)} · 扫描 {v.scan.scanned} 个流程 · 匹配 {v.scan.matched} 个
        </small>
      )}
      <details>
        <summary>
          入组检查通过 {v.checks.filter((x) => x.ok).length} / {v.checks.length}
        </summary>
        <Table heads={['检查项', '状态', '说明']}>
          {v.checks.map((x) => (
            <tr key={x.name}>
              <td>{x.name}</td>
              <td>{x.ok ? '通过' : '待处理'}</td>
              <td>{x.detail}</td>
            </tr>
          ))}
        </Table>
      </details>
      {!v.manual?.locked && (
        <details open>
          <summary>导入逐人策略</summary>
          <div className="stack">
            <small>
              使用分组前的运营名单。每位用户一行，包含原计划不触达的用户。锁定后本轮不可覆盖。单次上传最多
              10,000 人，分批文件请走接口。
            </small>
            {auto?.journey && (
              <small>
                联系用户必填 send_hour（北京时间 {auto.hours.join('、')} 点）。可选 active_hour
                为当地常用小时，utc_offset 默认为 8。gap_hours 和 weekly_max 记录原策略频控。
              </small>
            )}
            {auto?.journey?.sequence && (
              <small>
                原策略有后续触达时，成对填写 next_action、next_hour 和
                third_action、third_hour。未填时只执行首次。
              </small>
            )}
            {v.manual ? (
              <p>
                已接收 {v.manual.count} / {v.manual.total} 人，请继续提交剩余批次。
              </p>
            ) : (
              <>
                <div className="row">
                  <button
                    onClick={() =>
                      download('manual-template', csv([['player_key', 'action_id', ...fields]]))
                    }
                  >
                    下载名单模板
                  </button>
                  <CSVFileButton
                    title="选择人工策略 CSV"
                    disabled={busy}
                    onFile={async (file) => {
                      show('')
                      update([])
                      try {
                        if (file.size > 1500000) throw Error('文件过大，请分批导入')
                        const list = parseCSV(await file.text())
                        if (
                          !list.length ||
                          list.length > 10000 ||
                          list.some(
                            (x) =>
                              Object.keys(x).some(
                                (k) => !['player_key', 'action_id', ...fields].includes(k),
                              ) ||
                              typeof x.player_key !== 'string' ||
                              !x.player_key ||
                              !p.actions.some((a) => a.id === x.action_id),
                          )
                        )
                          throw Error('请核对表头、人数、用户标识和路径')
                        if (new Set(list.map((x) => x.player_key)).size !== list.length)
                          throw Error('名单中存在重复用户')
                        update(
                          list.map(
                            ({
                              player_key,
                              action_id,
                              next_action,
                              next_hour,
                              third_action,
                              third_hour,
                              ...hours
                            }) => {
                              const followups = [
                                [next_action, next_hour],
                                [third_action, third_hour],
                              ].flatMap(([id, h], i) => {
                                if (!id && !h) return []
                                if (
                                  !id ||
                                  !h ||
                                  !auto?.journey?.sequence ||
                                  i + 2 > auto.journey.sequence.maxSteps ||
                                  !auto.hours.includes(Number(h)) ||
                                  !p.actions.some((a) => a.id === id && id !== 'no_action') ||
                                  action_id === 'no_action' ||
                                  (i === 1 && !next_action)
                                )
                                  throw Error('请核对后续路径、发送小时与最大次数')
                                return [{ action_id: id, send_hour: Number(h) }]
                              })
                              if (
                                !auto?.journey ||
                                (action_id === 'no_action' && !Object.values(hours).some(Boolean))
                              )
                                return { player_key, action_id }
                              const schedule = Object.fromEntries(
                                Object.entries(hours)
                                  .filter(([, v]) => v !== '')
                                  .map(([k, v]) => [k, Number(v)]),
                              )
                              if (
                                !auto.hours.includes(schedule.send_hour) ||
                                Object.values(schedule).some((x) => !Number.isInteger(x))
                              )
                                throw Error('请核对 send_hour 及可选排期字段')
                              return {
                                player_key,
                                action_id,
                                schedule: { ...schedule, ...(followups.length && { followups }) },
                              }
                            },
                          ),
                        )
                      } catch (e) {
                        show(String(e))
                      }
                    }}
                  />
                </div>
                <small>可选路径 · {p.actions.map((a) => a.id).join('、')}</small>
                {error && <p role="alert">{error}</p>}
                {rows.length > 0 && (
                  <>
                    <p>
                      {p.actions
                        .map((a) => a.id + ' ' + rows.filter((r) => r.action_id === a.id).length + ' 人')
                        .join(' · ')}
                    </p>
                    <label>
                      运营导出批次号
                      <input maxLength={100} value={ref} onChange={(e) => set(e.target.value)} />
                    </label>
                    <button
                      disabled={busy || !ref.trim()}
                      onClick={() =>
                        run(async () => {
                          const ok = await post(
                            path + 'manual',
                            {
                              run_id: p.run,
                              source_id: p.source,
                              origin: 'csv',
                              reference: ref.trim(),
                              part: 1,
                              final: true,
                              total: rows.length,
                              rows,
                            },
                            '已锁定本轮人工策略',
                          )
                          if (ok) {
                            update([])
                            checked('')
                          }
                        })
                      }
                    >
                      锁定 {count(rows.length)} 人的策略
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

export function OperationPanel({
  center: v,
  b,
  post,
  arm,
}: {
  center: Center
  b?: Props['b']
  post?: Props['post']
  arm: string
}) {
  const d = v.operations!
  const [size, scale] = useState('1000')
  const projected = d.intervals?.find((x) => x.right === arm)
  const n = Number(size)
  const contrast = v.pairs.find((x) => x.against === arm)
  return (
    <div className="stack">
      <div className="between">
        <strong>逐人策略对照</strong>
        <Tag tone={d.manual?.locked ? 'green' : 'orange'}>
          {d.manual?.locked ? '已锁定 ' + count(d.manual.count) + ' 人' : '待锁定'}
        </Tag>
      </div>
      {d.manual?.locked && (
        <small>
          来源 {d.manual.origin} · 版本 {d.manual.version.slice(0, 12)} · 已匹配 {count(d.matched)} 人
        </small>
      )}
      {b && post && <Setup v={d} b={b} post={post} key={b.id} />}
      {d.arms.some((x) => x.n > 0) && (
        <>
          <Table heads={['实验组', '入组', '已发送', '转化', '收入', '成本', '净收益']}>
            {d.arms.map((x) => (
              <tr key={x.arm}>
                <td>{experimentArms[x.arm]}</td>
                <td>{count(x.n)}</td>
                <td>{count(x.sent)}</td>
                <td>{display(x.converted)}</td>
                <td>{money(x.revenue)}</td>
                <td>{money(x.cost)}</td>
                <td>{money(x.net)}</td>
              </tr>
            ))}
          </Table>
          {arm === 'manual' && (
            <p>
              按 AI 组人数折算，少发送 {display(d.avoided)} 次，节约成本{' '}
              {money(contrast?.cost == null ? null : -contrast.cost)}。负值表示增加。
            </p>
          )}
          <details open={v.simulation}>
            <summary>AI 如何改变人工决策</summary>
            <Table heads={['原计划', 'AI 实际选择', '人数', '随机探测', '模型改选']}>
              {d.transitions.map((x) => (
                <tr key={x.from + '>' + x.to}>
                  <td>{x.from}</td>
                  <td>{x.to}</td>
                  <td>{x.n}</td>
                  <td>{x.explored}</td>
                  <td>{x.changed}</td>
                </tr>
              ))}
            </Table>
            <small>改选与免触达只描述分配变化。增量根据全组随机对照估算。</small>
          </details>
        </>
      )}
      <details>
        <summary>模型层级与运行记录</summary>
        <p>{stages.map((t, i) => 'L' + i + ' ' + t + ' ' + d.tiers[i] + ' 人').join(' · ')}</p>
        {d.layers.map((l) => (
          <div className="stack" key={l.candidates.join('/')}>
            <small>
              {l.candidates.join(' / ')} · {l.samples} 条样本 · {l.passed ? '通过留出验证' : '待验证'}
            </small>
            {!!l.weights.length && (
              <Table heads={['动作', '层级', '全局', '分群', '单路径', '联合', '校准误差']}>
                {l.weights.map((x) => (
                  <tr key={x.action}>
                    <td>{x.action}</td>
                    <td>L{x.tier}</td>
                    {x.weights.map((w, i) => (
                      <td key={i}>{percent(w)}</td>
                    ))}
                    <td>{display(x.error)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        ))}
        {d.history.map((x, i) => (
          <small key={i}>
            {format(x.at)} · {x.model} · L{x.tier} · {x.trained} 条 · {x.status} · 连续异常 {x.failures}{' '}
            次
          </small>
        ))}
      </details>
      <small>
        逾期回执 {d.missing} 条 · 意外触达 {d.unexpected} 条 · 上轮待补查 {v.cycle?.recovery ?? '—'} 项 ·{' '}
        {d.status}
      </small>
      {projected?.low != null && projected.high != null && (
        <details>
          <summary>按新规模试算收益</summary>
          <label>
            预计 AI 组人数
            <input
              type="number"
              min={1}
              max={10000000}
              value={size}
              onChange={(e) => scale(e.target.value)}
            />
          </label>
          {Number.isInteger(n) && n > 0 && n <= 1e7 ? (
            <p>
              按当前人群结构和单价，分层净收益差区间 {money(projected.low * n)} 至{' '}
              {money(projected.high * n)}，当前区间置信水平 {percent(d.confidence ?? null)}。
            </p>
          ) : (
            <small>请填写 1 至 10,000,000 的整数。</small>
          )}
          <small>按本轮人均差异线性折算，不含放量后人群、成本和流量变化，不能代替放量验证。</small>
        </details>
      )}
    </div>
  )
}
export function operationsRows(d: Ops) {
  return [
    ['逐人策略', d.manual?.origin, d.manual?.version, d.manual?.count, '入组匹配', d.matched],
    ['少发送次数（按 AI 人数）', d.avoided],
    ['对照组', '入组', '已发送', '转化', '收入（分）', '成本（分）', '净收益（分）'],
    ...d.arms.map((x) => [experimentArms[x.arm], x.n, x.sent, x.converted, x.revenue, x.cost, x.net]),
    ['人工原计划', 'AI 选择', '人数', '随机探测', '模型改选'],
    ...d.transitions.map((x) => [x.from, x.to, x.n, x.explored, x.changed]),
    ['模型层级', '全局权重', '分群权重', '单路径权重', '联合权重', '动作', '校准误差', '候选集'],
    ...d.layers.flatMap((l) =>
      l.weights.map((x) => ['L' + x.tier, ...x.weights, x.action, x.error, l.candidates.join('/')]),
    ),
  ]
}
