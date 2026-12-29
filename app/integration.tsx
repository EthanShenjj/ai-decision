import { useEffect, useRef, useState } from 'react'
import { Copy, ArrowRight, CircleCheck, Route } from 'lucide-react'
import { experimentArms, format, type Decision } from '@/lib/domain'
import { isCoffeebarExperiment } from '@/lib/coffeebar-v310'
import { examplePayload, routeValue, simulatedBranch, split } from '@/lib/paths'
import { ExampleSwitch, ModeInfo } from './path-modes'
import { Select, Table, Tag, type Props } from './ui'

type Receipt = { return_code: number; data: { fail_list: { index: number; message: string }[] } }
type Result = { preview: boolean; receipt: Receipt; players: string[] }
import { AudiencePanel } from './audience'
export function Integration(props: Props) {
  if (props.b.config.audienceSync) return <AudiencePanel {...props} full />
  return <WebhookPanel {...props} />
}
function WebhookPanel(props: Props) {
  const { s, b, post, go, notify } = props
  const p = b.config,
    path = 'webhooks/hermes/' + b.id
  const dedicated = s.env === 'test' && isCoffeebarExperiment(p)
  const sample = JSON.stringify(
    dedicated
      ? [
          {
            params: { run_id: p.run },
            custom_params: {
              player_key: 'demo-REPLACE',
              menu_allowed: true,
              member_allowed: true,
              cart_allowed: true,
            },
          },
        ]
      : examplePayload(p),
    null,
    2,
  )
  const [input, set] = useState(sample)
  const [result, show] = useState<Result>()
  const branches = useRef<HTMLElement>(null)
  useEffect(() => {
    if (result && !result.preview) branches.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  const [visibility, view] = useState<'current' | 'old' | 'missing'>('current')
  const [busy, working] = useState(false)
  const [subject, identify] = useState(''),
    [observed, enter] = useState('')
  const lookup = new Map(s.decisions.map((d) => [d.player, d]))
  const current = lookup.get(subject)
  async function call(preview: boolean) {
    show(undefined)
    try {
      const rows = JSON.parse(input)
      working(true)
      const reply = await post<Receipt>(
        preview ? 'preflight' : path,
        preview ? { rows, binding_id: b.id } : rows,
        '',
        !preview,
      )
      if (reply) {
        view('current')
        show({
          preview,
          receipt: reply,
          players: rows.map((r: { custom_params?: Record<string, unknown> }) =>
            String(r.custom_params?.[p.identity] ?? ''),
          ),
        })
      }
    } catch {
      notify('请检查 JSON 格式')
    } finally {
      working(false)
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      notify('已复制')
    } catch {
      notify('请手动复制配置')
    }
  }
  return (
    <div className="stack">
      <div className="panel inner between">
        <ModeInfo p={p} />
        <ExampleSwitch {...props} />
        {p.experiment && (
          <>
            <p>
              由工作台分组，请将目标人群全部送入本节点，勿在 Hermes 预先分组。no_action 分支直接结束。
            </p>
            <button onClick={() => go(9)}>查看增量报告</button>
          </>
        )}
      </div>
      <div className="editor">
        <section className="panel inner stack">
          <div className="between">
            <h2>Hermes Webhook</h2>
            <button className="text" onClick={() => copy('/api/v1/' + path + '?env=' + s.env)}>
              <Copy />
              复制路径
            </button>
          </div>
          <pre>
            POST /api/v1/{path}?env={s.env}
          </pre>
          <div className="row flow-steps">
            <span>逐项回执</span>
            <ArrowRight />
            <span>等待属性可见</span>
            <ArrowRight />
            <span>特征分流</span>
          </div>
          <p>
            用户标识　{p.identity} → {p.identityType}
            <br />
            决策点　{p.point}　轮次 {p.run}　到期 {format(b.end)}
          </p>
          <h3>TA 路由属性 · {p.property}</h3>
          {dedicated && (
            <p>
              使用 1772 专用入口接收完整白名单。人工组与 AI
              组共用已授权路径。不触达、回写失败、过期或未匹配均直接结束。旧版 0682 的 A/B
              节点不应串联到本实验。
            </p>
          )}
          <Table heads={['特征分流精确匹配值', '资格条件', 'Hermes 分支']}>
            {p.actions.map((a) => (
              <tr key={a.id}>
                <td>
                  <button className="text" title="复制匹配值" onClick={() => copy(routeValue(p, a.id))}>
                    {routeValue(p, a.id)}
                  </button>
                </td>
                <td>{a.condition || '无条件'}</td>
                <td>{a.id === 'no_action' ? '正常结束' : a.name}</td>
              </tr>
            ))}
          </Table>
          <p>
            请求决策的 Webhook 与下游业务 Webhook
            分开配置。先判断逐项成功，再等待并按表中顺序匹配。失败或未匹配均结束，不发送。
          </p>
          <div className="between">
            <button className="text" onClick={() => go(1)}>
              管理策略与路径
            </button>
            <details>
              <summary>版本操作记录</summary>
              {s.audit.map((a, i) => (
                <p key={i}>
                  {format(a.at)}　{a.message}
                </p>
              ))}
            </details>
          </div>
        </section>
        <section className="panel inner stack">
          <div className="between">
            <h2>测试请求</h2>
            <button
              className="text"
              disabled={busy}
              onClick={() => {
                set(sample)
                show(undefined)
              }}
            >
              恢复示例
            </button>
          </div>
          {dedicated && (
            <p>
              将 demo-REPLACE 换成已授权的演示账号。预检使用本机 TA
              快照，请求中的六项数值画像不会覆盖它。渠道资格须按实际授权填写。
            </p>
          )}
          {p.algorithm === 'llm' && p.mode === 'realtime' && (
            <p>预检仅校验本地字段。新玩家的有效调用会实际请求外部模型并可能计费。</p>
          )}
          {p.mode === 'batch' && !b.batch && (
            <div className="row">
              <Tag tone="orange">本轮未绑定预计算批次</Tag>
              <button onClick={() => go(2)}>前往绑定</button>
            </div>
          )}
          <textarea
            aria-label="Webhook 请求数组"
            rows={result ? 7 : 14}
            disabled={busy}
            value={input}
            onChange={(e) => {
              set(e.target.value)
              show(undefined)
            }}
          />
          <div className="row">
            <button disabled={busy} onClick={() => call(true)}>
              预检载荷
            </button>
            {s.env === 'simulation' && (
              <button className="primary" disabled={busy} onClick={() => call(false)}>
                {busy ? '处理中…' : '模拟调用'}
              </button>
            )}
            <button className="text" onClick={() => go(3)}>
              查看记录
            </button>
          </div>
          {!result && (
            <p>
              预检不写入。模拟调用会保存决策并开启观察，重复请求复用原路径。
              {!p.experiment && '仅在 Hermes 的 AI 组内调用。'}
            </p>
          )}
          {result && (
            <>
              <div className="row">
                <Tag tone="green">
                  <CircleCheck size={14} />
                  {result.preview ? '预检结果（未写入）' : '模拟回执'}
                </Tag>
                成功 {result.players.length - result.receipt.data.fail_list.length} 项　失败{' '}
                {result.receipt.data.fail_list.length} 项
              </div>
              <pre>{JSON.stringify(result.receipt, null, 2)}</pre>
            </>
          )}
        </section>
      </div>
      {result && !result.preview && (
        <section className="panel inner stack" ref={branches}>
          <div className="between">
            <h2 className="row">
              <Route size={18} />
              特征分流验证 <Tag>本地模拟</Tag>
            </h2>
            <Select
              label="等待后可见值"
              options={{ current: '本轮值可见', old: '仍为旧轮次', missing: '属性不可见' }}
              value={visibility}
              onChange={(v) => view(v as typeof visibility)}
            />
          </div>
          <Table
            heads={[
              '序号',
              '玩家',
              ...(p.experiment ? ['实验组'] : []),
              'Webhook 回执',
              '本轮写入值',
              '等待后可见值',
              '模拟出口',
            ]}
          >
            {result.players.map((player, i) => {
              const error = result.receipt.data.fail_list.find((f) => f.index === i + 1)?.message
              const d = lookup.get(player)
              const branch = simulatedBranch(p, d, error, visibility)
              return (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{player || '—'}</td>
                  {p.experiment && <td>{d?.eval.arm ? experimentArms[d.eval.arm] : '未入组'}</td>}
                  <td>{error || '成功'}</td>
                  <td>{!error && d?.write === 'accepted' ? d.route : '—'}</td>
                  <td>{branch.visible || '—'}</td>
                  <td>
                    <Tag
                      tone={
                        branch.outcome === 'route'
                          ? 'green'
                          : branch.outcome === 'skip'
                            ? 'blue'
                            : 'orange'
                      }
                    >
                      {branch.label}
                    </Tag>
                  </td>
                </tr>
              )
            })}
          </Table>
          <p>
            改变可见值只模拟等待后的分群结果，不重算、不改写记录、不触发渠道。实际分群延迟和画布出口需在测试项目核对。
          </p>
        </section>
      )}
      {s.env === 'test' && (
        <section className="panel inner stack">
          <h2>核对分群可见值</h2>
          <div className="row">
            <input
              placeholder="测试玩家标识"
              value={subject}
              onChange={(e) => {
                identify(e.target.value)
                enter('')
              }}
            />
            <input
              placeholder="实测 TA 属性完整值"
              value={observed}
              onChange={(e) => enter(e.target.value)}
            />
            <button
              disabled={
                !current ||
                current.write !== 'accepted' ||
                observed !== current.route ||
                !!current.visible
              }
              onClick={() =>
                post(
                  'observations',
                  { binding_id: b.id, player_key: subject, route: observed },
                  '已记录首次可见上报时间',
                )
              }
            >
              确认本轮已可见
            </button>
          </div>
          {subject && <Observation d={current} observed={observed} b={b} />}
        </section>
      )}
    </div>
  )
}
function Observation({ d, observed, b }: { d?: Decision; observed: string; b: Props['b'] }) {
  if (!d || d.write !== 'accepted') return <p>没有已确认写入的决策，请检查逐项失败记录。</p>
  const branch = split(b.config, false, observed)
  return (
    <p>
      预期 {d.route}　按实测值推演的出口为 {branch.label}。
      {observed !== d.route ? '与预期不符，请检查轮次与属性映射。' : '首次可见上报 ' + format(d.visible)}
    </p>
  )
}
