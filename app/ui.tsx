import { useEffect, useRef, type ReactNode } from 'react'
import { X, ChevronDown, Upload } from 'lucide-react'
import type { Binding, State, ExperimentArm } from '@/lib/domain'

export type Filter = {
  action?: string
  from?: string
  to?: string
  status?: string
  arm?: ExperimentArm
}
export type Props = {
  s: State
  b: Binding
  go: (page: number, filter?: Filter) => void
  select: (id: string) => void
  post: <T>(path: string, body: unknown, message?: string, refresh?: boolean) => Promise<T | undefined>
  notify: (msg: string) => void
}
export const colors = [
  '#8a3a6f',
  '#ff9365',
  '#ffe15b',
  '#c9abc1',
  '#c93b00',
  '#563046',
  '#e97690',
  '#ba8216',
  '#674779',
  '#ffbe9d',
  '#ac5271',
  '#ffea8f',
]
export const count = (n: number) => n.toLocaleString('en-US')
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog aria-label={title} ref={ref} className={wide ? 'wide' : ''} onCancel={close}>
      <div className="between modalhead">
        <h2>{title}</h2>
        <button className="icon" onClick={close} aria-label="关闭">
          <X />
        </button>
      </div>
      <div className="stack inner">{children}</div>
    </dialog>
  )
}
export function Select({
  value,
  onChange,
  options,
  icon,
  label,
}: {
  value: string
  onChange: (v: string) => void
  options: Record<string, string>
  icon?: ReactNode
  label?: string
}) {
  return (
    <div className="select">
      {icon}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {Object.entries(options).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </div>
  )
}
export function Table({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {heads.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}
export function Empty({ text = '暂无数据' }: { text?: string }) {
  return <div className="empty">{text}</div>
}
export function Tabs({
  names,
  index,
  set,
}: {
  names: string[]
  index: number
  set: (n: number) => void
}) {
  return (
    <div className="tabs">
      {names.map((name, i) => (
        <button
          key={name}
          aria-pressed={i === index}
          className={i === index ? 'active' : ''}
          onClick={() => set(i)}
        >
          {name}
        </button>
      ))}
    </div>
  )
}
export function csv(rows: unknown[][]) {
  return rows
    .map((r) =>
      r
        .map(
          (x) =>
            '"' +
            String(x ?? '')
              // Computed negative amounts must remain summable. Keep guarding untrusted text.
              .replace(/^(?=\s*[=+@\-\t\r])/, Number.isFinite(x) ? '' : "'")
              .replaceAll('"', '""') +
            '"',
        )
        .join(','),
    )
    .join('\n')
}
export function download(name: string, content: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8' }))
  link.download = name + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
}
export { parseCSV } from '@/lib/csv'
export function FileBox({
  label = 'CSV 内容',
  value,
  set,
  notify,
  reading,
}: {
  label?: string
  value: string
  set: (s: string) => void
  notify: Props['notify']
  reading: (busy: boolean) => void
}) {
  return (
    <>
      <label className="button">
        <Upload />
        选择 CSV 文件
        <input
          hidden
          type="file"
          accept=".csv"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            e.target.value = ''
            if (f.size > 1500000) return notify('文件不能超过 1.5 MB')
            reading(true)
            try {
              set(await f.text())
            } catch {
              notify('无法读取 CSV 文件，请重新选择')
            } finally {
              reading(false)
            }
          }}
        />
      </label>
      <textarea aria-label={label} rows={5} value={value} onChange={(e) => set(e.target.value)} />
    </>
  )
}
export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={'tag ' + tone}>{children}</span>
}
