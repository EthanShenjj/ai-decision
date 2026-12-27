import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'

export function coffeeDocument(children: ReactNode) {
  const styles = ['style', 'evaluation']
    .map((name) => readFileSync('app/' + name + '.css', 'utf8'))
    .join('\n')
  return renderToStaticMarkup(
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>CoffeeBar 模拟实验 · AI 决策效果评估</title>
        <style>
          {styles +
            `
        main {max-width:1160px}
        .report-title {margin:52px 0 24px; font-size:28px}
        .report-title span {color:#8a3a6f; font-size:20px; margin-right:14px}
        .report-lead {font-size:17px; margin:18px 0 0}
        .report-summary {background:#faf6f9; padding:20px; margin:28px 0; border-radius:6px}
        .report-summary p + p {margin-top:12px}
        .report-sub {font-size:17px;margin:12px 0 20px}
        @media print { main {width:100%;padding:0} tr, .ev-metrics {break-inside:avoid} .scroll {overflow:visible} .ev-center :is(td,th) {font-size:10px;padding:8px 4px} }
      `}
        </style>
      </head>
      <body>
        <main className="ev-center">{children}</main>
      </body>
    </html>,
  )
}
