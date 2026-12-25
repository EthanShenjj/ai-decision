import './style.css'
export const metadata = {
  applicationName: 'Looptavi',
  title: 'Looptavi · AI 决策工作台',
  description: '策略配置、决策调试与模型分析',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
