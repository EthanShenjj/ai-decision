import { useEffect, useRef, useState, type ReactNode } from 'react'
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
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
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
    // The newest item in the top layer wins, even over an already visible status message.
    const toast = document.querySelector<HTMLElement>('.toast[popover]')
    if (toast?.hidePopover && toast.matches(':popover-open')) {
      toast.hidePopover()
      toast.showPopover()
    }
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
export function ScrollArea({
  children,
  className = 'scroll',
  label,
}: {
  children: ReactNode
  className?: string
  label?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Keep static reports keyboard-scrollable. In the app only overflowing regions need a tab stop.
  const [overflow, setOverflow] = useState(true)
  useEffect(() => {
    const box = ref.current!
    const observer = new ResizeObserver(() => setOverflow(box.scrollWidth > box.clientWidth))
    observer.observe(box)
    if (box.firstElementChild) observer.observe(box.firstElementChild)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={ref}
      className={className}
      role={label ? 'group' : undefined}
      aria-label={label}
      tabIndex={overflow ? 0 : undefined}
    >
      {children}
    </div>
  )
}
export function Table({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    <ScrollArea>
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
    </ScrollArea>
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
export function CSVFileButton({
  title = '选择 CSV 文件',
  disabled,
  onFile,
}: {
  title?: string
  disabled?: boolean
  onFile: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        aria-label={title}
        accept=".csv,text/csv"
        disabled={disabled}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) onFile(file)
        }}
      />
      <button
        type="button"
        className="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Upload />
        {title}
      </button>
    </>
  )
}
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
      <CSVFileButton
        onFile={async (f) => {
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
      <textarea aria-label={label} rows={5} value={value} onChange={(e) => set(e.target.value)} />
    </>
  )
}
export function Tag({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={'tag ' + tone}>{children}</span>
}
