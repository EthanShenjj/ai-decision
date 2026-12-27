// Bundle the same components used in the evaluation center, including local
// imports and CSV exports. No network, server, or raw member data required.
import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'

async function main() {
  const result = await build({
    bundle: true,
    write: false,
    outfile: 'coffeebar-lifetime.js',
    jsx: 'automatic',
    format: 'iife',
    minify: true,
    platform: 'browser',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': 'undefined' },
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
    import './app/style.css'
    import './app/evaluation.css'
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import Decisions, {LongValue} from './app/evaluation-value'
    import {Tabs} from './app/ui'
    function Report(){
     const [page,select]=useState(location.hash==='#differences'?1:0)
     const [jump,open]=useState()
     function go(i){select(i);window.scrollTo(0,0)}
     return <>
       <div className="between heading">
         <div>
           <small>CoffeeBar　/　合成会员实验　/　100,000 人 · 13 轮</small>
           <h1>AI 决策的 90 天效果</h1>
         </div>
         <Tabs names={['长期价值','决策差异']} index={page} set={go}/>
       </div>
       <div hidden={page!==0}><LongValue jump={jump}/></div>
       <div hidden={page!==1}><Decisions onLongTerm={stage=>{open({stage});go(0)}}/></div>
     </>
    }
    createRoot(document.getElementById('report')).render(<Report/>)
  `,
    },
  })
  const asset = (ext: string) => result.outputFiles.find((f) => f.path.endsWith(ext))!.text
  writeFileSync(
    'docs/coffeebar-lifetime.html',
    `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoffeeBar · 10 万会员的 90 天决策评估</title>
<style>${asset('.css')} .heading h1{margin-top:12px}.heading>div>small{letter-spacing:.05em;color:#8a3a6f}.heading{padding-bottom:24px;border-bottom:1px solid var(--line)}[hidden]{display:none!important}</style>
</head><body><main id="report" class="ev-center"><noscript>请启用 JavaScript 查看离线报告。</noscript></main>
<script>${asset('.js').replace(/<\/script/gi, '<\\/script')}</script></body></html>\n`,
  )
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
