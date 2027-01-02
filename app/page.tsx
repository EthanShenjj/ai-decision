'use client'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import { useState, useEffect, useRef, useCallback } from 'react'
import {
  ChartNoAxesCombined,
  ChartColumnIncreasing,
  Split,
  Layers3,
  FlaskConical,
  ScrollText,
  RadioTower,
  Settings2,
  BrainCircuit,
  PanelLeftClose,
  PanelLeftOpen,
  Monitor,
  Menu,
  X,
  ChevronRight,
  ChevronDown,
  CircleHelp,
  RefreshCw,
  Plus,
  Play,
  Route,
  Check,
  TriangleAlert,
  Sparkles,
} from 'lucide-react'
import Agent from './agent'
import type { State, Draft } from '@/lib/domain'
import type { EvaluationRun } from '@/lib/evaluation'
import { Modal, type Filter, type Props } from './ui'
import { Models } from './models'
import Analytics from './analytics'
import Strategies from './strategies'
import { Debug, SimulatorPanel } from './debug'
import { sequentialCommercialExperiment } from '@/lib/coffeebar-v310'
import { Integration } from './integration'
import { Records, Feedback } from './operations'

const inEvaluation = () => /^#evaluation(?:-lifetime|-differences|-objective)?$/.test(location.hash)
const EvaluationCenter = dynamic(() => import('./evaluation'))
const Experiments = dynamic(() => import('./experiments'))

const pages = [
  '模型分析',
  '决策策略',
  '决策调试',
  '决策记录',
  '事件反馈',
  '接入配置',
  '大模型配置',
  '营销决策 Agent',
  '效果评估中心',
  '自动实验',
]
const pageIcons = [
  ChartNoAxesCombined,
  Layers3,
  FlaskConical,
  ScrollText,
  RadioTower,
  Settings2,
  BrainCircuit,
  Sparkles,
  ChartColumnIncreasing,
  Split,
]
const groups: Record<number, string> = { 7: '决策工作台', 3: '数据管理', 5: '系统设置' }

function Drawer({ children, close }: { children: React.ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const drawer = ref.current!
    const mobile = window.matchMedia('(max-width: 960px)')
    const dismiss = () => close()
    drawer.showModal()
    mobile.addEventListener('change', dismiss)
    return () => {
      mobile.removeEventListener('change', dismiss)
      drawer.close()
    }
  }, [close])
  return (
    <dialog
      ref={ref}
      id="navigation"
      aria-label="侧边导航"
      className="sidebar drawer"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget && e.clientX >= e.currentTarget.getBoundingClientRect().right)
          close()
      }}
    >
      {children}
    </dialog>
  )
}

export default function Home() {
  const [s, set] = useState<State>(),
    [page, setPage] = useState(0),
    [menuOpen, toggle] = useState(false),
    [collapsed, collapse] = useState(false),
    [dialog, show] = useState(''),
    [toast, msg] = useState(''),
    [filter, filters] = useState<Filter>({}),
    [busy, loading] = useState(false)
  const [error, setError] = useState(''),
    [token, auth] = useState(''),
    [newDraft, create] = useState<'experiment' | 'policy' | null>(null)
  const [agentDraft, setAgentDraft] = useState<Draft>()
  const [reports, setReports] = useState<EvaluationRun[]>([])
  const timer = useRef<number>(0),
    seq = useRef(0),
    selection = useRef(0)
  const b = s?.bindings.find((v) => v.id === s.id)
  const notify = (text: string) => {
    msg(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => msg(''), 4200)
  }
  async function api(path: string, body?: unknown, env = s?.env ?? 'simulation', secret = token) {
    const res = await fetch('/api/v1/' + path + (path.includes('?') ? '&' : '?') + 'env=' + env, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(env === 'test' ? { Authorization: 'Bearer ' + secret } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = await res.json()
    if (!res.ok) {
      const errors: Record<string, string> = {
        AGENT_RESPONSE: '模型没有返回有效策略，请确认连接支持工具调用，或简化需求再试',
        AGENT_CONSENT: '请确认允许将需求发送给所选模型',
        AGENT_AUDIENCE: 'TA 分群仅支持 CSV 批量和 Webhook、邮件双渠道，请改用属性分流或调整渠道',
        AGENT_FEATURES: '个性化策略需要评分特征，全局模式只使用渠道资格',
        AGENT_DUPLICATE: '候选渠道或评分特征重复，请调整后重试',
        AGENT_WINDOWS: '请仅为当前可选路径配置归因窗口',
        LOGIN_WINDOW_FIXED: '1772 专用登录任务固定从决策生效起算 72 小时',
        EXECUTION_TIME_INVALID: '回执时间应在决策生效后且不晚于当前时间',
        EXECUTION_TIME_REQUIRED: '请填写执行发生时间和回执状态',
        EXECUTION_ID_CONFLICT: '同一回执编号已用于其他内容，本批未导入',
        EXECUTION_CONFLICT: '回执与已记录的执行结果冲突，本批未导入',
        EXECUTION_ORDER: '发送时间不能晚于送达或失败时间',
        EXECUTION_NO_ACTION: '不触达路径无需执行回执',
        HERMES_RECEIPT_REQUIRED: '本轮仅接收 Hermes 执行回执，请在事件反馈中查看接入说明',
        HERMES_HISTORY_INVALID: '未找到可核对的 0692、0693 历史决策，或本地记录与原实验不一致',
        V440_MANUAL_SEQUENCE: '后续动作、发送时段或次数不符合本轮策略',
        V440_SCHEDULE: '请复核心跳、名单、远端状态与预授权版本',
        V440_STALE: '等待触达、转化和风险数据追平',
        V430_MANUAL_TIME: '请补齐人工策略发送小时',
        V430_MANUAL_SLOT: '人工策略发送小时不在候选时段内',
        V430_MATERIAL_REQUIRED: '尚未在服务端配置本轮的已审素材',
        V430_CHANNEL_DISABLED: '请核实本项目的 Webhook 和营销邮件渠道',
        V430_START_REVIEW: '启动条件已变更，请核实心跳和授权版本',
        V430_INTAKE_BLOCKED: '入组条件未满足，请先完成检查',
        V430_PAUSE_UNVERIFIED: '本地授权已撤销，远端停止状态待复查',
        V430_WRITE_DISABLED: '远端操作未启用或尚未授权',
        HERMES_MAP_REQUIRED: '请在服务端为本轮配置 HERMES_EXECUTION_MAP',
        HERMES_MAP_INVALID: '请核对 Hermes 流程与各发送节点的路径映射',
        HERMES_FLOW_REUSED: '该 Hermes 流程已绑定其他实验轮次，请为本轮使用独立流程',
        NOT_ACCEPTED: '未找到已确认回写的决策，请检查版本与玩家标识',
        ACTION_MISMATCH: '回执渠道与决策路径不符',
        DECISION_MISMATCH: '回执的决策编号与玩家记录不符',
        TA_NOT_CONFIGURED: '未启用 TA 分群同步，请检查服务端配置',
        TA_ACCOUNT_DENIED: '导入名单含演示范围外的账号，已停止同步',
        TA_BUSY: '另一批分群正在同步，请稍后刷新',
        TA_TARGET_CHANGED: '同步目标已变化，请核对项目和用户实体',
        PRECOMPUTE_EXPIRED: '预计算已过期，请检查有效期并重新决策',
        AUTH_REQUIRED: '管理员令牌无效或服务端尚未配置，请核对后重试',
        SESSION_REQUIRED: '请允许本站使用 Cookie 并刷新页面后重试',
        WORKSPACE_CONFLICT: '其他页面已更新模拟数据，请刷新后重试',
        WORKSPACE_UNAVAILABLE: '暂时无法加载模拟工作区，请稍后重试',
        RUN_EXPIRED: '当前轮次已过期，请发布新轮次',
        RUN_REUSED: '该轮次 ID 已使用，请在「联调与发布」填写新的轮次 ID',
        LEARNING_PREVIEW_STALE: '配置或版本已变化，请刷新学习预览后重新确认',
        NO_COMPATIBLE_HISTORY: '没有可调整的兼容历史，发布后将自动从空模型开始',
        SHARED_LEARNING: '1772 专用共享模型沿用累计学习，暂不支持衰减、重置或监测',
        EXPERIMENT_OVERLAP: '用户已参加候选轮或仍处于其他实验观察期',
        SAFETY_STOP: '风控已停止本轮，请核查异常并新建轮次',
        RISK_BATCH_LIMIT: '本批请求人数超过风险限制',
        SAFETY_STALE: '等待投诉与退订反馈水位更新',
        RISK_UNCONFIRMED: '请在实验中确认风险限额',
        KNOWLEDGE_STALE: '先验来源发生变化，需重新建轮',
        SHADOW_NOT_READY: '旁路版本已变化或未完成验证，请刷新实验报告',
        RELEASE_NOT_ELIGIBLE: '需使用未修订且通过验证的正式商业确认快照',
        RELEASE_STALE: '模型或快照已变化，请重新验证',
        RELEASE_CONFLICT: '已有发布授权或存在未结束的轮次',
        RELEASE_LIMIT: '请检查每档预算、总预算和有效期，有效期需长于观察及退款窗口',
        CHAMPION_CHANGED: '原冠军或其验证依据已变更，需重新核验',
        CHAMPION_IDENTICAL: '挑战者与冠军为同一版本，请使用独立候选',
        LEARNING_PAUSED: '学习数据待复核，已暂停新用户入组，请查看对账及反馈任务',
        CONFIRMATION_CANDIDATE: '正式确认需指定同一策略已结束、对账通过且具备有效模型的探索轮绑定 ID',
        CONFIRMATION_TRAFFIC: '计划入组期不足以收齐样本',
        CONFIRMATION_PLAN: '请核对统计计划和分组比例',
        EXPERIMENT_PROFILE: '请从自动实验打开 1772 召回模板，保留原有登录目标、特征及冷启动保护',
        TA_PROFILE_INACTIVE: '请核对 1772 独立入口的启用开关和轮次 ID',
        LEARNING_PRICE_REQUIRED: '净收益学习需先确认发送和 AI 单价，免费请填 0',
        FEEDBACK_TOKEN_REQUIRED: '请先为回执和账单入口配置独立的 FEEDBACK_TOKEN，当前仅允许预检',
        TA_PROFILE_ACCOUNTS: '请配置 1772 专用回写白名单',
        LOGIN_FEEDBACK_MANAGED: '本实验由 1772 登录反馈自动结算，请在自动实验中同步',
        TA_CLI_FAILED: 'TA 查询失败，请检查本机 ae-cli 登录和项目权限',
        EXPERIMENT_NOT_ENABLED: '此版本未开启自动实验',
        LEARNING_UNAVAILABLE: '当前模型不支持调整学习起点',
        PROPERTY_CONFLICT: '该路由属性已被其他生效策略使用，请更换属性',
        REVISION_CONFLICT: '草稿已发生变化，请刷新数据后重新编辑',
        PAYLOAD_LIMIT: '请求内容超过 2 MB，请减少数据量后重试',
        LLM_URL_INVALID: '请输入公网 HTTPS Base URL，地址不能包含凭证、查询参数或 IP',
        LLM_PROVIDER_URL: '请使用服务商预设地址，其他地址请选择自定义接口',
        LLM_AUTH_FAILED: '鉴权失败，请检查 API Key 和模型权限',
        LLM_TIMEOUT: '模型请求超时，请检查服务或增加超时时间',
        LLM_RATE_LIMIT: '请求限流或额度不足，请检查服务商账户',
        LLM_NETWORK: '连接失败，请检查网络与服务地址',
        LLM_NOT_FOUND: '未找到接口或模型，请检查 Base URL 和模型 ID',
        LLM_BAD_REQUEST: '服务商不接受当前请求，请检查模型 ID 和接口兼容性',
        LLM_HTTP_ERROR: '模型服务暂时不可用，请检查服务商状态',
        LLM_ADDRESS_BLOCKED: '自定义地址必须指向公网服务',
        LLM_NOT_CONFIGURED: '模型未配置或密钥已移除',
        LLM_KEY_UNAVAILABLE: '无法读取密钥，请重新设置 API Key',
        LLM_INVALID_RESPONSE: '模型未返回符合约定的 JSON 动作',
        LLM_ACTION_INVALID: '模型选择了不可用动作，已终止该项',
        LLM_IN_PROGRESS: '相同请求正在计算，请稍后重试',
      }
      throw Error(errors[json.code] ?? [json.field, json.code].filter(Boolean).join(' · '))
    }
    return json
  }
  async function load(id = s?.id, env = s?.env ?? 'simulation', secret = token) {
    const nr = ++seq.current
    if (env !== s?.env || id !== s?.id) selection.current++
    loading(true)
    try {
      const next: State = await api('state?binding_id=' + (id ?? ''), undefined, env, secret)
      if (seq.current === nr) {
        set(next)
        setError('')
        if (next.id !== s?.id || next.env !== s?.env) filters({})
        if (id === '' || next.env !== s?.env) {
          auth(secret)
          show('')
        }
        if (next.env !== s?.env) {
          setAgentDraft(undefined)
          setPage(inEvaluation() ? 8 : location.hash === '#experiments' ? 9 : next.id ? 0 : 1)
        }
      }
    } catch (e) {
      if (seq.current !== nr) return
      if (s) notify(String(e))
      else setError(String(e))
    } finally {
      if (seq.current === nr) loading(false)
    }
  }
  useEffect(() => {
    const followHash = () => {
      if (inEvaluation()) setPage(8)
      else if (location.hash === '#experiments') setPage(9)
      else setPage((current) => (current === 8 || current === 9 ? 0 : current))
    }
    followHash()
    window.addEventListener('hashchange', followHash)
    void load()
    return () => window.removeEventListener('hashchange', followHash)
  }, [])
  const post: Props['post'] = async (path, body, message, refresh = true) => {
    const current = selection.current
    try {
      const data = await api(path, body)
      // A delayed response must never reload a previously selected environment or version.
      if (selection.current !== current) return
      if (refresh) await load()
      if (selection.current !== current) return
      if (message) notify(message)
      return data
    } catch (e) {
      if (selection.current === current) notify(String(e))
    }
  }
  function go(n: number, f?: Filter) {
    if (n === 8 || n === 9 || inEvaluation() || location.hash === '#experiments') {
      history.replaceState(
        history.state,
        '',
        location.pathname +
          location.search +
          (n === 9
            ? '#experiments'
            : n === 8
              ? f?.from != null
                ? '#evaluation-differences'
                : '#evaluation'
              : ''),
      )
    }
    setPage(n)
    filters(f ?? {})
    show('')
    toggle(false)
    window.scrollTo(0, 0)
  }
  const props: Props = { b: b!, s: s!, select: (id) => load(id), post, go, notify }
  const closeMenu = useCallback(() => toggle(false), [])
  const environment = s?.env === 'test' ? '联调环境' : '模拟数据'
  const brand = (
    <button className="brand" aria-label="Looptavi 首页" onClick={() => go(0)}>
      <Image src="/icon.svg" width={32} height={32} alt="" unoptimized />
      Looptavi
    </button>
  )
  const tools = (
    <div className="tools">
      <button
        className="environment"
        title={environment}
        aria-label={environment}
        onClick={() => show('env')}
      >
        <Monitor className="environment-icon" />
        <i />
        <span>{environment}</span>
        <ChevronDown />
      </button>
      <button aria-label="帮助" title="使用指南" className="icon" onClick={() => show('guide')}>
        <CircleHelp />
      </button>
    </div>
  )
  const navigation = (
    <nav aria-label="决策工作台">
      {[7, 0, 9, 8, 1, 2, 3, 4, 5, 6].map((i) => {
        const name = pages[i]
        const Icon = pageIcons[i]
        return (
          <div key={name}>
            {groups[i] && <small>{groups[i]}</small>}
            <button
              title={name}
              aria-label={name}
              aria-current={page === i ? 'page' : undefined}
              onClick={() => go(i)}
            >
              <Icon />
              <span>{name}</span>
            </button>
          </div>
        )
      })}
    </nav>
  )
  return (
    <div className={collapsed ? 'workspace collapsed' : 'workspace'}>
      <header className="mobile-tools">
        <button
          className="icon menu"
          aria-label="切换导航"
          aria-expanded={menuOpen}
          aria-controls="navigation"
          onClick={() => toggle(true)}
        >
          <Menu />
        </button>
        {brand}
        {tools}
      </header>
      {menuOpen ? (
        <Drawer close={closeMenu}>
          <div className="sidebar-top">
            {brand}
            <button className="icon" aria-label="关闭导航" onClick={closeMenu}>
              <X />
            </button>
          </div>
          {navigation}
        </Drawer>
      ) : (
        <aside id="navigation" className="sidebar">
          <div className="sidebar-top">
            {brand}
            <button
              className="icon"
              aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
              title={collapsed ? '展开侧栏' : '收起侧栏'}
              aria-expanded={!collapsed}
              onClick={() => collapse(!collapsed)}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
          </div>
          {navigation}
          {tools}
        </aside>
      )}
      <main>
        {page === 8 ? (
          <EvaluationCenter
            history={reports}
            observed={b && s && filter.from != null ? { b, s, filter, go } : undefined}
            save={(run) => setReports((all) => [run, ...all].slice(0, 5))}
          />
        ) : (
          <>
            <div className="between heading">
              <div className="row">
                <h1>{pages[page]}</h1>
                {page !== 0 && page !== 6 && page !== 7 && page !== 9 && b && (
                  <select
                    aria-label="策略版本"
                    className="compact"
                    value={b.id}
                    onChange={(e) => load(e.target.value)}
                  >
                    {s?.bindings.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.config.name} · V{v.version} · {v.config.run}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="row">
                <button
                  aria-label="刷新数据"
                  title="刷新数据"
                  className={'square ' + (busy ? 'spin' : '')}
                  onClick={() => load()}
                >
                  <RefreshCw />
                </button>
                {page === 0 && (
                  <>
                    <button className="route-link" onClick={() => go(5)}>
                      <Route />
                      验证特征分流
                    </button>
                    <button className="primary" onClick={() => show('sim')}>
                      <Play size={15} />
                      运行模拟
                    </button>
                  </>
                )}
                {page === 1 && (
                  <>
                    <button className="route-link" onClick={() => go(7)}>
                      <Sparkles />用 Agent 创建
                    </button>
                    <button className="primary" onClick={() => create('policy')}>
                      <Plus />
                      新建策略
                    </button>
                  </>
                )}
              </div>
            </div>
            {!s ? (
              <div className="empty">{error || '正在加载工作台…'}</div>
            ) : page === 9 ? (
              <Experiments
                {...props}
                key={s.env}
                busy={busy}
                openCandidate={(config) => {
                  setAgentDraft({
                    revision: s.drafts.find((d) => d.config.id === config.id)?.revision ?? 0,
                    config,
                  })
                  go(1)
                }}
                newCoffeebar={() => {
                  const existing = s.drafts.find((d) => d.config.id === 'coffeebar_0682')
                  let i = 1,
                    config = sequentialCommercialExperiment()
                  while (s.bindings.some((v) => v.config.run === config.run))
                    config = sequentialCommercialExperiment(
                      'CB0682_V44_R' + String(++i).padStart(2, '0'),
                    )
                  setAgentDraft({ revision: existing?.revision ?? 0, config })
                  go(1)
                }}
                newExperiment={() => {
                  create('experiment')
                  go(1)
                }}
                demoExperiment={async (confirmation = false, learning = false) => {
                  const demo = await post<{ binding: string }>(
                    'experiments/demo',
                    { confirmation, learning },
                    '',
                    false,
                  )
                  if (demo) await load(demo.binding)
                }}
              />
            ) : !b && page !== 1 && page !== 6 && page !== 7 ? (
              <button onClick={() => go(1)}>先创建并发布策略</button>
            ) : (
              <div inert={busy} key={s.env + page + (page === 1 ? '' : s.id)}>
                {page === 0 ? (
                  <Analytics {...props} />
                ) : page === 1 ? (
                  <Strategies
                    {...props}
                    initial={agentDraft}
                    create={newDraft}
                    reset={() => {
                      create(null)
                      setAgentDraft(undefined)
                    }}
                  />
                ) : page === 7 ? (
                  <Agent
                    {...props}
                    onSaved={(draft) => {
                      setAgentDraft(draft)
                      go(1)
                    }}
                  />
                ) : page === 2 ? (
                  <Debug {...props} />
                ) : page === 3 ? (
                  <Records {...props} filter={filter} />
                ) : page === 4 ? (
                  <Feedback {...props} />
                ) : page === 6 ? (
                  <Models {...props} />
                ) : (
                  <Integration {...props} />
                )}
              </div>
            )}
          </>
        )}
      </main>
      {dialog && (
        <Modal
          title={
            dialog === 'sim'
              ? '多轮学习模拟'
              : dialog === 'env'
                ? '项目与环境'
                : 'Looptavi 工作台使用指南'
          }
          close={() => show('')}
          wide={dialog === 'sim'}
        >
          {dialog === 'sim' ? (
            <SimulatorPanel />
          ) : dialog === 'env' ? (
            <>
              <h3>演示项目 · demo_game</h3>
              {process.env.NEXT_PUBLIC_NETLIFY_SIMULATION === '1' ? (
                <p>
                  在线版仅提供模拟环境。数据按浏览器独立保存，清除本站 Cookie
                  后将无法找回原工作区。请仅使用脱敏数据。
                </p>
              ) : (
                <>
                  <p>模拟环境使用虚拟时间，所有路由写入均在本机模拟。切换环境后数据独立保存。</p>
                  <button
                    onClick={() => (s?.env === 'simulation' ? show('') : load('', 'simulation', ''))}
                  >
                    进入模拟环境
                  </button>
                  <h3>Hermes 测试联调</h3>
                  <p>仅限已配置服务端凭证的测试项目。测试网关需另外启用。</p>
                  <form
                    className="row"
                    onSubmit={(e) => {
                      e.preventDefault()
                      load('', 'test', String(new FormData(e.currentTarget).get('token')))
                    }}
                  >
                    <input
                      name="token"
                      aria-label="管理员令牌"
                      type="password"
                      required
                      placeholder="管理员令牌"
                    />
                    <button>进入联调环境</button>
                  </form>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                时间统一按北京时间显示。模拟环境不会触达玩家。选用 LLM
                时，试算、实时调用和预计算会使用外部模型并可能计费。
              </p>
              {[
                '选择智能流量分配或个性化路径选择，配置目标和候选路径。',
                '上传特征 CSV。TA 分群模式自动同步，普通批量模式需要绑定。',
                '在接入配置中核对 TA 分群，或预检 Webhook 载荷并模拟分流。',
                '在决策记录中核对逐人回执、路由和窗口。',
                '推进时间并提交完整事件覆盖，回到模型分析查看奖励。',
              ].map((v, i) => (
                <button key={v} className="guide" onClick={() => go([1, 2, 5, 3, 4][i])}>
                  {i + 1}. {v}
                  <ChevronRight />
                </button>
              ))}
              <button className="guide" onClick={() => go(9)}>
                配置三组自动实验，比较 AI 和人工策略的增量效果。
                <ChevronRight />
              </button>
              <p>开启自动实验时，Hermes 将全量目标人群送入同一决策节点。未开启时仍由 Hermes 分组。</p>
            </>
          )}
        </Modal>
      )}
      {toast && (
        <div
          ref={(el) => {
            if (el && !el.matches(':popover-open')) el.showPopover?.()
          }}
          popover="manual"
          role="status"
          className="toast"
        >
          {toast.startsWith('Error') ? <TriangleAlert /> : <Check />}
          {toast}
        </div>
      )}
    </div>
  )
}
