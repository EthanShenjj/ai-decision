import { useState } from 'react'
import {
  CheckCircle2,
  KeyRound,
  Network,
  PlugZap,
  ShieldCheck,
  LoaderCircle,
  Server,
} from 'lucide-react'
import { providers, connectionName, type Connection, type Policy, type Provider } from '@/lib/domain'
import { Modal, Select, Tag, type Props } from './ui'

type Test = { ok: boolean; ms: number }
type FormProps = Pick<Props, 'post'> & { onSave?: (c: Connection) => void }
export function ConnectionForm({ post, onSave }: FormProps) {
  const [kind, pick] = useState<Provider>('openai')
  const [url, setUrl] = useState(providers.openai.baseUrl)
  const [model, setModel] = useState(providers.openai.model)
  const [key, setKey] = useState('')
  const [timeout, seconds] = useState(30)
  const [busy, run] = useState(''),
    [tested, test] = useState<Test>()
  const ready = !!(key.trim() && model.trim() && url.trim() && timeout >= 2 && timeout <= 120)
  async function submit(save: boolean) {
    if (busy || !ready) return
    run(save ? 'save' : 'test')
    const body = {
      provider: kind,
      baseUrl: url.trim(),
      model: model.trim(),
      timeout,
      apiKey: key.trim(),
    }
    if (save) {
      const c = await post<Connection>('llm', body, '模型已保存，可在策略中选用')
      if (c) {
        setKey('')
        test(undefined)
        onSave?.(c)
      }
    } else test(await post<Test>('llm/test', body, '', false))
    run('')
  }
  return (
    <fieldset className="stack model-form" disabled={!!busy} onChange={() => test(undefined)}>
      <label>服务商</label>
      <div className="model-presets">
        {(Object.keys(providers) as Provider[]).map((id) => (
          <button
            key={id}
            aria-pressed={kind === id}
            onClick={() => {
              if (id === kind) return
              pick(id)
              setUrl(providers[id].baseUrl)
              setModel(providers[id].model)
              setKey('')
              test(undefined)
            }}
          >
            {id === 'custom' ? '自定义' : providers[id].name}
          </button>
        ))}
      </div>
      <label>
        Base URL
        <input
          aria-label="Base URL"
          readOnly={kind !== 'custom'}
          placeholder="https://api.example.com/v1"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setKey('')
          }}
        />
      </label>
      <div className="fields">
        <label>
          模型 ID
          <input
            value={model}
            placeholder="输入服务商模型名"
            onChange={(e) => setModel(e.target.value)}
          />
        </label>
        <label>
          超时（秒）
          <input
            type="number"
            min="2"
            max="120"
            value={timeout}
            onChange={(e) => seconds(+e.target.value)}
          />
        </label>
      </div>
      <label>
        API Key
        <input
          type="password"
          placeholder="输入该服务商的 API Key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          spellCheck="false"
        />
      </label>
      <p>
        使用 Chat Completions 协议。测试会发送一次不含玩家数据的请求，可能产生费用。保存不会调用模型。
      </p>
      {tested && (
        <Tag tone="green">
          <CheckCircle2 size={14} />
          　连接正常 · {tested.ms} ms
        </Tag>
      )}
      <div className="row">
        <button disabled={!ready} onClick={() => submit(false)}>
          {busy === 'test' ? <LoaderCircle /> : <PlugZap />}
          {busy === 'test' ? '测试中…' : '测试连接'}
        </button>
        <button className="primary" disabled={!ready} onClick={() => submit(true)}>
          保存模型
        </button>
      </div>
    </fieldset>
  )
}
function Saved({ c, post, s }: Pick<Props, 'post' | 's'> & { c: Connection }) {
  const [test, show] = useState<Test>(),
    [busy, run] = useState(false),
    [mode, open] = useState(''),
    [token, edit] = useState('')
  const count = s.bindings.filter(
    (b) => b.config.algorithm === 'llm' && b.config.llm?.connection === c.id && b.end > s.now,
  ).length
  function close() {
    open('')
    edit('')
  }
  async function change() {
    run(true)
    const result = await post(
      'llm/' + c.id + '/' + mode,
      mode === 'remove' ? {} : { apiKey: token },
      mode === 'remove' ? '已移除密钥' : '密钥已更新',
    )
    if (result) {
      show(undefined)
      close()
    }
    run(false)
  }
  return (
    <div className="saved-model stack">
      <div className="between">
        <h3>{connectionName(c)}</h3>
        <Tag tone={c.enabled ? 'green' : 'orange'}>{c.enabled ? '已配置' : '未设置密钥'}</Tag>
      </div>
      <p>
        {c.baseUrl}
        <br />
        超时 {c.timeout} 秒　·　{count} 个有效版本引用
        {test ? '　·　上次测试通过 ' + test.ms + ' ms' : ''}
      </p>
      <div className="row">
        {c.enabled && (
          <button
            className="text"
            disabled={busy}
            onClick={async () => {
              run(true)
              show(await post<Test>('llm/test', { id: c.id }, '', false))
              run(false)
            }}
          >
            {busy ? '测试中…' : '测试连接'}
          </button>
        )}
        <button className="text" disabled={busy} onClick={() => open('rotate')}>
          {c.enabled ? '更换密钥' : '设置密钥'}
        </button>
        {c.enabled && (
          <button className="text danger" disabled={busy} onClick={() => open('remove')}>
            移除密钥
          </button>
        )}
      </div>
      {mode && (
        <Modal title={mode === 'remove' ? '移除密钥' : '设置密钥'} close={close}>
          <h3>{connectionName(c)}</h3>
          <p>{c.baseUrl}</p>
          {mode === 'remove' ? (
            <p>
              此连接有 {count} 个有效版本。移除后，新模型调用将失败，已保存的决策与预计算结果会保留。
            </p>
          ) : (
            <label>
              新 API Key
              <input
                type="password"
                value={token}
                autoComplete="off"
                onChange={(e) => edit(e.target.value)}
              />
            </label>
          )}
          <button
            className="primary"
            disabled={busy || (mode === 'rotate' && !token.trim())}
            onClick={change}
          >
            确认{mode === 'remove' ? '移除' : '更新'}
          </button>
        </Modal>
      )}
    </div>
  )
}
export function Models({ s, post }: Props) {
  return (
    <div className="editor models">
      <section className="panel stack inner">
        <h2 className="row">
          <Network size={18} />
          添加模型
        </h2>
        <ConnectionForm post={post} />
      </section>
      <section className="panel stack inner">
        <div className="between">
          <h2>已保存模型</h2>
          <Tag>{s.env === 'test' ? '联调环境' : '模拟环境'}</Tag>
        </div>
        {s.connections.length ? (
          s.connections.map((c) => <Saved key={c.id} c={c} post={post} s={s} />)
        ) : (
          <div className="model-empty">
            <Server size={28} />
            <h3>还没有模型连接</h3>
            <p>保存后，在「决策策略 → 特征与算法」中选择 LLM 大模型。</p>
          </div>
        )}
        <p className="row">
          <ShieldCheck size={16} />
          密钥仅在服务端加密保存，两个环境独立配置。
        </p>
        <p>
          每个连接固定服务地址和模型。更换服务商或模型时，请添加新连接并发布新策略版本。自定义接口支持公网
          HTTPS 地址。
        </p>
      </section>
    </div>
  )
}
export function Settings({
  p,
  s,
  post,
  change,
}: { p: Policy; change: (v: Partial<Policy>) => void } & Pick<Props, 's' | 'post'>) {
  const list = s.connections.filter((c) => c.enabled)
  const selected = list.find((c) => c.id === p.llm?.connection)
  const [adding, add] = useState(false)
  const llm = p.llm ?? { connection: '', fields: [], instructions: '', confirmed: false }
  const update = (patch: Partial<typeof llm>) => change({ llm: { ...llm, confirmed: false, ...patch } })
  return (
    <div className="stack llm-options">
      <div className="between">
        <h3>模型连接</h3>
        <button className="text" onClick={() => add(true)}>
          <KeyRound />
          添加模型
        </button>
      </div>
      {adding && (
        <Modal title="添加模型" close={() => add(false)}>
          <ConnectionForm
            post={post}
            onSave={(c) => {
              update({ connection: c.id })
              add(false)
            }}
          />
        </Modal>
      )}
      <Select
        label="选择模型"
        value={selected?.id ?? ''}
        options={{
          '': '请选择模型',
          ...Object.fromEntries(list.map((c) => [c.id, connectionName(c) + ' · ' + c.id.slice(-5)])),
        }}
        onChange={(connection) => update({ connection })}
      />
      {selected && (
        <p>
          {selected.baseUrl} · 超时 {selected.timeout} 秒
        </p>
      )}
      <label>
        决策要求（可选）
        <textarea
          rows={3}
          maxLength={800}
          value={llm.instructions}
          placeholder="例如，优先使用低打扰动作，不合适时选不触达。"
          onChange={(e) => update({ instructions: e.target.value })}
        />
      </label>
      <h3>允许发送给模型的特征</h3>
      <div className="row">
        {p.features.map((f, i) => (
          <label className="row" key={i}>
            <input
              type="checkbox"
              checked={llm.fields.includes(f.name)}
              onChange={(e) =>
                update({
                  fields: e.target.checked
                    ? [...llm.fields, f.name]
                    : llm.fields.filter((n) => n !== f.name),
                })
              }
            />
            {f.name}
          </label>
        ))}
      </div>
      <p>
        请求包含目标事件、时长、合格动作、决策要求和勾选字段，不发送玩家
        ID。请勿填写敏感信息。失败时停止该项，不改用其他动作。
      </p>
      <label className="row">
        <input
          type="checkbox"
          disabled={!selected}
          checked={!!selected && llm.confirmed}
          onChange={(e) => update({ confirmed: e.target.checked })}
        />
        确认允许发送上述内容并承担模型调用费用
      </label>
    </div>
  )
}
