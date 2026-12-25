'use client'
import Image from 'next/image'
import { useState, useEffect, useRef, useCallback } from 'react'
import {
  ChartNoAxesCombined,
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
import { Modal, type Filter, type Props } from './ui'
import { Models } from './models'
import Analytics from './analytics'
import Strategies from './strategies'
import { Debug, SimulatorPanel } from './debug'
import { Integration } from './integration'
import { Records, Feedback } from './operations'

const pages = [
  '模型分析',
  '决策策略',
  '决策调试',
  '决策记录',
  '事件反馈',
  '接入配置',
  '大模型配置',
  '营销决策 Agent',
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
    [newDraft, create] = useState(0)
  const [agentDraft, setAgentDraft] = useState<Draft>()
  const timer = useRef<number>(0),
    seq = useRef(0)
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
        TA_NOT_CONFIGURED: '未启用 TA 分群同步，请检查服务端配置',
        TA_ACCOUNT_DENIED: '导入名单含演示范围外的账号，已停止同步',
        TA_BUSY: '另一批分群正在同步，请稍后刷新',
        TA_TARGET_CHANGED: '同步目标已变化，请核对项目和用户实体',
        PRECOMPUTE_EXPIRED: '批次已过期，请在新轮次重新决策',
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
    loading(true)
    try {
      const next: State = await api('state?binding_id=' + (id ?? ''), undefined, env, secret)
      if (seq.current === nr) {
        set(next)
        setError('')
        if (next.env !== s?.env) {
          setAgentDraft(undefined)
          auth(secret)
          show('')
          setPage(next.id ? 0 : 1)
          filters({})
        }
      }
    } catch (e) {
      if (s) notify(String(e))
      else setError(String(e))
    } finally {
      if (seq.current === nr) loading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const post: Props['post'] = async (path, body, message, refresh = true) => {
    try {
      const data = await api(path, body)
      if (refresh) await load()
      if (message) notify(message)
      return data
    } catch (e) {
      notify(String(e))
    }
  }
  function go(n: number, f?: Filter) {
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
      {[7, 0, 1, 2, 3, 4, 5, 6].map((i) => {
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
        <div className="between heading">
          <div className="row">
            <h1>{pages[page]}</h1>
            {page !== 0 && page !== 6 && page !== 7 && b && (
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
                <button className="primary" onClick={() => create(newDraft + 1)}>
                  <Plus />
                  新建策略
                </button>
              </>
            )}
          </div>
        </div>
        {!s ? (
          <div className="empty">{error || '正在加载工作台…'}</div>
        ) : !b && page !== 1 && page !== 6 && page !== 7 ? (
          <button onClick={() => go(1)}>先创建并发布策略</button>
        ) : (
          <div key={s.env + page + (page === 1 ? '' : s.id)}>
            {page === 0 ? (
              <Analytics {...props} />
            ) : page === 1 ? (
              <Strategies
                {...props}
                initial={agentDraft}
                create={newDraft}
                reset={() => {
                  create(0)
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
              <p>模拟环境使用虚拟时间，所有路由写入均在本机模拟。切换环境后数据独立保存。</p>
              <button onClick={() => load('', 'simulation', '')}>进入模拟环境</button>
              <h3>Hermes 测试联调</h3>
              <p>仅限已配置服务端凭证的测试项目。测试网关需另外启用。</p>
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  load('', 'test', String(new FormData(e.currentTarget).get('token')))
                }}
              >
                <input name="token" type="password" required placeholder="管理员令牌" />
                <button>进入联调环境</button>
              </form>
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
              <p>三组随机实验在 Hermes 核对，人工策略为唯一主对照。工作台仅分析 AI 组已分配的路径。</p>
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
