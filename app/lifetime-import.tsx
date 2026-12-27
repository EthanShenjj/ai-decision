import { useEffect, useRef, useState } from 'react'
import { Download, FileUp } from 'lucide-react'
import { trackingExample } from '@/lib/member-tracking'
import { count, download, Modal } from './ui'
import {
  prepareTrackingBatch,
  readText,
  readTrackingBatch,
  restoreTemplate,
  type TrackingBatch,
} from './lifetime-files'
import { segment } from './lifetime-results'

function downloadMeta(text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = 'meta.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
}

function FromWorkbench() {
  const [value, setValue] = useState<ReturnType<typeof restoreTemplate>>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function read(file: File) {
    setValue(undefined)
    fail('')
    setBusy(true)
    try {
      setValue(restoreTemplate(await readText(file)))
    } catch (e) {
      fail(e instanceof Error ? e.message : '无法恢复原分组。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <details>
      <summary>用「自有实验」原分组生成名单模板</summary>
      <p>选择原始三组分配文件，按匿名编号和种子核对分组。请确认三组的实际策略与下方顺序一致。</p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="恢复三组分配"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void read(file)
        }}
      />
      {error && <p role="alert">{error}</p>}
      {value && (
        <>
          <p>
            AI 组为「{value.names[0]}」，人工组为「{value.names[1]}」，不触达组为「{value.names[2]}
            」。请补齐每人的首次入组时间、阶段、购买史与授权。实验定义中使用 id 为 {value.id}，source 为
            workbench，seed 为 {value.seed}，n 为 {value.n}，revision 为 1。
          </p>
          <button onClick={() => download('roster-' + value.id, value.roster)}>
            <Download />
            确认并下载含匿名编号的名单
          </button>
        </>
      )}
    </details>
  )
}

export default function LifetimeImport({
  close,
  apply,
}: {
  close: () => void
  apply: (batch: TrackingBatch) => void
}) {
  const [example] = useState(() => trackingExample())
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const worker = useRef<Worker | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      worker.current?.terminate()
    }
  }, [])
  function finish({ batch, error }: { batch?: TrackingBatch; error?: string }) {
    if (!mounted.current) return
    worker.current?.terminate()
    worker.current = null
    setBusy(false)
    if (!batch) return fail(error || '读取失败，请检查文件格式。')
    try {
      apply(batch)
    } catch (e) {
      fail(e instanceof Error ? e.message : '无法应用本次导入。')
    }
  }
  async function start(demo = false) {
    setBusy(true)
    fail('')
    try {
      if (demo) finish({ batch: await prepareTrackingBatch(example) })
      // An embedded, single-file report has no worker asset.
      else if (location.protocol === 'file:' || typeof Worker === 'undefined' || !import.meta.url)
        finish({ batch: await readTrackingBatch(files) })
      else {
        const w = new Worker(new URL('./lifetime.worker.ts', import.meta.url), { type: 'module' })
        worker.current = w
        w.onmessage = ({ data }) => finish(data)
        w.onerror = () => finish({ error: '本地校验任务未能启动，请刷新后重试。' })
        w.postMessage(files)
      }
    } catch (e) {
      finish({ error: e instanceof Error ? e.message : '无法读取导入文件。' })
    }
  }
  return (
    <Modal title="导入会员追踪" close={close} wide>
      <div className="lt-import">
        <p>
          一次选中实验定义、完整名单和已采集的分段文件。仅在本机核对，同一实验按修订号整批替换。刷新页面会清除导入结果。
        </p>
        <div className="lt-upload">
          <label>
            选择 JSON 和 CSV 文件
            <input
              type="file"
              multiple
              accept=".json,.csv,application/json,text/csv"
              disabled={busy}
              onChange={(e) => {
                setFiles(Array.from(e.target.files ?? []))
                fail('')
              }}
            />
          </label>
          <button className="primary" disabled={busy || files.length === 0} onClick={() => start()}>
            <FileUp />
            {busy ? '正在核对…' : '核对并导入'}
          </button>
        </div>
        {files.length > 0 && <small>{files.map((f) => f.name).join(' · ')}</small>}
        {error && <p role="alert">{error}</p>}
        <div className="between">
          <h3>下载分段模板</h3>
          <button disabled={busy} onClick={() => start(true)}>
            用模板演练
          </button>
        </div>
        <p>
          实验定义限 1 MB。CSV 使用 UTF-8 编码，每份最多 20 万行、64 MB。金额填整数分，时间用 UTC 并以 Z
          结尾。每段从起点开始，到终点前结束。
        </p>
        <div className="lt-templates">
          <button onClick={() => downloadMeta(JSON.stringify(example.meta, null, 2))}>
            <Download />
            实验定义 JSON
          </button>
          <button onClick={() => download('roster', example.roster)}>
            <Download />
            入组名单 CSV
          </button>
          {example.periods.map((s, i) => (
            <button key={i} onClick={() => download('period-' + (i + 1), s)}>
              <Download />
              {segment(i)}
            </button>
          ))}
        </div>
        <details>
          <summary>查看模板字段与对账要求</summary>
          <p>
            <b>实验定义。</b> version、scope 分别注明策略与指标版本、费用范围。source 选
            simulation、workbench 或 external，分别表示模拟、工作台或仅描述的外部分组。n
            为完整名单人数，asOf 为截止时间，graceDays 为退款宽限天数。minGain 用分，maxOptout、minLate
            用小数比例，safe 为是否未触发安全红线。ledger 按分段终点列出去重总数与金额。
          </p>
          <pre>{JSON.stringify(example.meta, null, 2)}</pre>
          <p>
            <b>入组名单。</b> arm 依次用 ai、rules、none。t0 是首次随机入组时刻，stage
            取入组时的会员阶段，prior、push、email、sms 用 1 或 0 标明此前是否已购、是否授权。
          </p>
          <p>
            <b>修订核对。</b>{' '}
            本次页面打开期间，同一实验沿用首次导入的会员编号、T0、分组、人数、来源、种子、
            版本、费用范围、评审门槛和退款宽限天数。截止时间只能保持或延后。页面刷新后需重新导入原批次才能核对修订。
          </p>
          <pre>{example.roster.split('\n').slice(0, 2).join('\n')}</pre>
          <p>
            <b>分段流水。</b> end_day 可取 3、7、30、60、90。gross、refund、channel、subsidy
            对应实付、退款、渠道费、另计补贴与赠品。orders 与 organic
            为有效订单数和其中无补贴单数。按订单、退款与费用流水去重，迟到退款追溯原段，修订时同步更新全部文件的
            revision。
          </p>
          <p>
            每个到期会员一行。*_sent、*_delivered 填发送、送达次数，*_out
            填本段首次撤权时间，无撤权留空。已核对的零记录也要填，complete 为 1。缺账单或送达回执时标 0
            待补。
          </p>
          <pre>{example.periods[0]?.split('\n').slice(0, 2).join('\n')}</pre>
        </details>
        <FromWorkbench />
      </div>
    </Modal>
  )
}
