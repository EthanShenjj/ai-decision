import { useMemo, useRef, useState } from 'react'
import { Download, FileUp, Plus, Shuffle, X } from 'lucide-react'
import type { EvaluationRun } from '@/lib/evaluation'
import {
  assignRoster,
  assignmentRows,
  evaluateSettlement,
  importBytes,
  readRoster,
  readSeed,
  restoreAllocation,
  rosterLimit,
  settlementTemplate,
  type Allocation,
} from '@/lib/evaluation-import'
import { count, csv, download } from './ui'
import './evaluation-import.css'

const defaults = ['因果增量策略', '分群最优策略']
const example = [['player_key'], ...Array.from({ length: 12 }, (_, i) => ['DEMO_' + (101 + i)])]
function UploadCSV({ title, read }: { title: string; read: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        aria-label={title}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) read(file)
        }}
      />
      <button type="button" onClick={() => input.current?.click()}>
        <FileUp />
        {title}
      </button>
    </>
  )
}

export default function EvaluationImport({ onResult }: { onResult: (v: EvaluationRun) => void }) {
  const [members, setMembers] = useState<string[]>([])
  const [labels, setLabels] = useState(defaults)
  const [seed, setSeed] = useState('42')
  const [allocation, setAllocation] = useState<Allocation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const sizes = useMemo(() => {
    if (!allocation) return []
    const values = allocation.names.map(() => 0)
    for (const group of allocation.groups.values()) values[group]++
    return values
  }, [allocation])

  function reset() {
    setAllocation(undefined)
    setMembers([])
    setDone(false)
    setError('')
  }
  function assign() {
    try {
      const result = assignRoster(members, labels, readSeed(seed))
      reset()
      setAllocation(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查策略与名单。')
    }
  }
  async function read(file: File, kind: 'roster' | 'assignment' | 'settlement') {
    setBusy(true)
    setDone(false)
    setError('')
    if (kind !== 'settlement') setMembers([])
    try {
      if (file.size > importBytes) throw Error('文件不能超过 64 MB。')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (kind === 'roster') setMembers(readRoster(text))
      else if (kind === 'assignment') setAllocation(restoreAllocation(text))
      else if (allocation) {
        const run = evaluateSettlement(allocation, text)
        onResult(run)
        setDone(true)
      }
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : '无法读取文件，请使用 UTF-8 编码的 CSV。',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <fieldset className="import-experiment model-form stack" disabled={busy} aria-label="自有实验">
      <div className="between">
        <div>
          <h2>{allocation ? '分组已确定' : '创建随机分组'}</h2>
          <p>文件只在当前浏览器中处理。离开前请下载分组文件，后续可用它恢复实验。</p>
        </div>
        {allocation ? (
          <button type="button" className="text" onClick={reset}>
            清除本次名单
          </button>
        ) : (
          <UploadCSV title="导入已有分组" read={(file) => read(file, 'assignment')} />
        )}
      </div>
      {!allocation ? (
        <div className="import-columns">
          <section className="panel inner stack">
            <h3>实验名单</h3>
            <p>
              每人一行，文件只保留 <code>player_key</code> 这一列。使用不重复的匿名编号，最多{' '}
              {count(rosterLimit)} 人。
            </p>
            <div className="row">
              <UploadCSV title="导入名单 CSV" read={(file) => read(file, 'roster')} />
              <button
                type="button"
                className="text"
                onClick={() => download('实验名单模板', csv(example))}
              >
                <Download />
                下载名单模板
              </button>
            </div>
            <small role="status">
              {members.length
                ? '已校验 ' + count(members.length) + ' 名成员'
                : '请使用 UTF-8 编码的 CSV，最大 64 MB。'}
            </small>
            <label>
              随机种子
              <input inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} />
            </label>
            <small>
              先按编号排序，再随机等分，每组人数最多相差 1 人。相同名单、策略顺序和种子会得到相同分组。
            </small>
          </section>
          <section className="panel inner stack">
            <h3>参与策略</h3>
            <p>
              输入 2 至 6 个策略名。第一组为主评估对象，第二组为参照。要比较自然购买，可另加不触达组。
            </p>
            {labels.map((name, i) => (
              <div key={i} className="import-strategy">
                <label>
                  {i === 0 ? '主评估策略' : i === 1 ? '参照策略' : '策略 ' + (i + 1)}
                  <input
                    value={name}
                    maxLength={32}
                    onChange={(e) => setLabels(labels.map((v, j) => (i === j ? e.target.value : v)))}
                  />
                </label>
                {i > 1 && (
                  <button
                    type="button"
                    className="icon"
                    aria-label={'移除策略 ' + (i + 1)}
                    onClick={() => setLabels(labels.filter((_, j) => i !== j))}
                  >
                    <X />
                  </button>
                )}
              </div>
            ))}
            <div className="between">
              <button
                type="button"
                className="text"
                disabled={labels.length === 6}
                onClick={() => setLabels([...labels, ''])}
              >
                <Plus />
                添加策略
              </button>
              <button type="button" className="primary" disabled={!members.length} onClick={assign}>
                <Shuffle />
                生成分组
              </button>
            </div>
          </section>
        </div>
      ) : (
        <div className="import-columns">
          <section className="panel inner stack">
            <h3>
              {count(allocation.groups.size)} 名成员 · 种子 {allocation.seed}
            </h3>
            {allocation.names.map((name, i) => (
              <div key={name} className="between import-group">
                <span>
                  {i + 1}　{name}
                </span>
                <strong>{count(sizes[i])} 人</strong>
              </div>
            ))}
            <p>下载后在实际投放平台按原分组执行，保持观察时间和计费口径一致。这里不会发送消息。</p>
            <div className="row">
              <button
                type="button"
                className="primary"
                onClick={() => download('实验分组-' + allocation.seed, csv(assignmentRows(allocation)))}
              >
                <Download />
                下载分组 CSV
              </button>
            </div>
          </section>
          <section className="panel inner stack">
            <h3>导入完整结算</h3>
            <p>
              等所有成员的观察期结束，再按原名单逐人汇总。零订单与未触达成员也要保留一行，金额用非负整数分填写，缺失不能留空。
            </p>
            <div className="import-sample">
              <code>
                player_key,gross_cents,cost_cents
                <br />
                DEMO_101,2500,20
                <br />
                DEMO_102,0,5
              </code>
              <small>第一位实收 25 元，花费 0.20 元。第二位没有下单，仍花费 0.05 元。</small>
            </div>
            <div className="row">
              <button
                type="button"
                className="text"
                onClick={() =>
                  download('结算模板-' + allocation.seed, csv(settlementTemplate(allocation)))
                }
              >
                <Download />
                下载结算模板
              </button>
              <UploadCSV title="导入结算 CSV" read={(file) => read(file, 'settlement')} />
            </div>
            {done && <p role="status">全部成员已核对，已生成分组汇总。</p>}
          </section>
        </div>
      )}
      {busy && <p role="status">正在核对文件…</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}
