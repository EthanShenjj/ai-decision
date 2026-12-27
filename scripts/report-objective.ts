import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'

import { csv } from '../app/ui'
import { objectiveRows } from '../app/objective-results'
import type { ObjectiveReport } from '../lib/objective-contract'
async function main() {
  for (const suffix of ['', '-protected']) {
    const base = 'docs/coffeebar-objective' + suffix
    const report: ObjectiveReport = JSON.parse(readFileSync(base + '.json', 'utf8'))
    writeFileSync(
      base + '.csv',
      '\ufeff' +
        csv(
          [report.overall, ...report.stages].flatMap((v, i) =>
            objectiveRows(report, v).slice(i ? 1 : 0),
          ),
        ),
    )
  }
  const result = await build({
    bundle: true,
    write: false,
    outfile: 'coffeebar-objective.js',
    jsx: 'automatic',
    format: 'iife',
    minify: true,
    platform: 'browser',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
 import './app/style.css'
 import './app/evaluation.css'
 import {createRoot} from 'react-dom/client'
 import Objective from './app/evaluation-objective'
 createRoot(document.getElementById('report')).render(<Objective/>)
 `,
    },
  })
  const asset = (ext: string) => result.outputFiles.find((f) => f.path.endsWith(ext))!.text
  writeFileSync(
    'docs/coffeebar-objective.html',
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>CoffeeBar · 新旧 AI 与运营规则对比</title>
 <style>${asset('.css')} .heading h1{margin-top:10px;text-wrap:balance}.heading small{letter-spacing:.04em;color:#8a3a6f}.heading{padding-bottom:20px;border-bottom:1px solid var(--line)}</style>
 </head><body><main class="ev-center"><div class="heading"><small>CoffeeBar　/　同一批 100,000 名合成会员　/　13 轮</small><h1>AI 目标优化的 90 天效果</h1></div>
 <div id="report"><noscript>请启用 JavaScript 查看离线报告。</noscript></div></main>
 <script>${asset('.js').replace(/<\/script/gi, '<\\/script')}</script></body></html>\n`,
  )
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
