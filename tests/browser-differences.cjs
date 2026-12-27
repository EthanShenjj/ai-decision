// Local Playwright + Chrome smoke test. Bundle into memory and disable all HTTP.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { build } = require('esbuild')
const { chromium } = require('playwright')

async function main() {
  const bundle = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
    import {createRoot} from 'react-dom/client'
    import Differences from './app/evaluation-differences'
    import cohort from './docs/coffeebar-lifetime-actions.json'
    import {runCoffee} from './lib/evaluation-run'
    const app=createRoot(document.getElementById('app'))
    const onLongTerm=stage=>document.title='stage/'+stage
    window.fresh=()=>app.render(<Differences run={runCoffee({seed:20261226,scenario:'base',rounds:1,ids:['uplift','rules','none']})} cohort={cohort}/>)
    window.independent=()=>app.render(<Differences run={{kind:'import',arms:[{id:'A',name:'A',sum:222,n:2,paid:1},{id:'B',name:'B',sum:999,n:3,paid:3}]}} cohort={cohort}/>)
    app.render(<Differences cohort={cohort} onLongTerm={onLongTerm}/>)
   `,
    },
    bundle: true,
    write: false,
    outdir: 'out',
    jsx: 'automatic',
    minify: true,
  })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 940 }, offline: true })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.setContent(
      '<main style="max-width:1120px;padding:16px;margin:auto" class="ev-center" id="app"></main>',
    )
    for (const file of ['style', 'evaluation'])
      await page.addStyleTag({ content: readFileSync('app/' + file + '.css', 'utf8') })
    await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text })
    await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text })
    const pick = (label, value) => page.getByLabel(label, { exact: true }).selectOption(value)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const text = () => page.locator('.dv').innerText()
    const save = async (name) => {
      const [download] = await Promise.all([page.waitForEvent('download'), button(name).click()])
      return readFileSync(await download.path(), 'utf8')
    }
    const check = async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      assert.doesNotMatch(await text(), /NaN|undefined|Infinity/)
    }
    assert.match(await text(), /100,000/)
    await check()
    await pick('回放数据', 'original')
    await check()
    assert.match(await text(), /5,888/)
    assert.match(await text(), /\+¥5,857\.75/)
    await button('交换评估与参照策略').click()
    assert.match(await text(), /−¥5,857\.75/)
    await button('交换评估与参照策略').click()
    await page.getByText(/13 条分群变更明细/).click()
    const data = await save('导出变更明细')
    assert.equal(data.trim().split('\n').length, 14)
    assert.doesNotMatch(data, /SIMCB/)
    await page.getByText(/最大损失/).click()
    const detail = page.locator('.dv-detail')
    assert.match(await detail.innerText(), /SIMCB081077/)
    assert.match(await detail.innerText(), /¥10.43/)
    await page.getByText('生成下一轮实验草稿').click()
    await page.getByPlaceholder('填写同类历史会员数据').fill('10')
    assert.match(await detail.innerText(), /1,154 名模拟会员/)
    const plan = await save('导出实验草稿')
    assert.match(plan, /未付款购物车且 Push 已授权/)
    assert.doesNotMatch(plan, /SIMCB/)
    await button('查看 90 天价值').click()
    assert.equal(await page.title(), 'stage/加购未付')
    await button('清除阶段筛选').click()
    await pick('矩阵指标', 'net')
    await page.getByText(/最大收益/).click()
    await page.getByText('生成下一轮实验草稿').click()
    assert.match(await detail.innerText(), /425 名模拟会员/)
    await page.setViewportSize({ width: 390, height: 844 })
    await check()
    await pick('参照策略', '2')
    await check()
    await page.evaluate(() => window.fresh())
    await page.getByText(/本轮模拟种子/).waitFor()
    assert.equal(await page.getByLabel('回放数据', { exact: true }).inputValue(), 'current')
    assert.match(await text(), /预计增量净收益/)
    await check()
    await page.evaluate(() => window.independent())
    await page.getByText(/当前实验没有同人双算记录/).waitFor()
    assert.doesNotMatch(await text(), /SIMCB|回放数据|动作变化率|实验草稿/)
    assert.match(await text(), /¥1.110/)
    assert.equal(errors.length, 0, errors.join('\n'))
    console.log('Offline replay, export, missing counterfactual and mobile layout passed')
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
