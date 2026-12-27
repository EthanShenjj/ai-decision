// Run against the portable HTML, or pass a local Next.js base URL.
const { chromium } = require('playwright')
const { pathToFileURL } = require('node:url')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const original = require('../docs/coffeebar-objective.json')
const data = require('../docs/coffeebar-objective-protected.json')
async function main() {
  const host = process.argv[2]
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, offline: !host })
    page.setDefaultTimeout(14000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (!host && r.url().startsWith('http')) errors.push('Unexpected network access')
    })
    await page.goto(
      host ? host + '/#evaluation-objective' : pathToFileURL('docs/coffeebar-objective.html').href,
    )
    const root = page.locator('.obj-report')
    const headline = root.locator('.ev-metrics')
    const shots = async (label) => {
      await page.screenshot({
        path: '/private/tmp/obj-ui-' + (host ? 'web-' : 'file-') + label + '.png',
      })
    }
    const check = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.doesNotMatch(await root.innerText(), /NaN|undefined|Infinity/)
    }
    const testView = async (view) => {
      const p = view.points.at(-1)
      const newNet = (p.groups.long.net / 100 / p.groups.long.n).toFixed(2)
      const width = p.groups.long.n.toLocaleString('en-US')
      const values = await headline.locator('strong').allInnerTexts()
      assert.ok(values[0].includes(newNet))
      assert.ok((await headline.innerText()).includes(width))
      for (const [i, key] of ['ai', 'rules'].entries()) {
        const n = p.vs[key].delta
        assert.equal(
          values[i + 1],
          (n === 0 ? '' : n > 0 ? '+' : '−') + '¥' + (Math.abs(n) / 100).toFixed(3),
        )
      }
    }
    await headline.waitFor()
    await check()
    await testView(data.overall)
    await shots('overview')
    const stage = root.getByLabel('入组阶段', { exact: true })
    const chart = root.locator('.obj-plot button')
    for (const [i, p] of data.overall.points.entries()) {
      await chart.nth(i).click()
      assert.equal(await chart.nth(i).getAttribute('aria-pressed'), 'true')
      const d = await root.locator('.obj-trend tr.ev-focus td').allInnerTexts()
      assert.ok(d[1].includes((Math.abs(p.vs.ai.delta) / 100).toFixed(3)))
      assert.ok(d[2].includes((Math.abs(p.vs.rules.delta) / 100).toFixed(3)))
    }
    for (const view of data.stages) {
      await stage.selectOption(view.stage)
      await testView(view)
    }
    const example = root.getByLabel('决策样本', { exact: true })
    for (const [index, s] of data.examples.entries()) {
      await example.selectOption(String(index))
      const rows = root.locator('.obj-case tbody tr')
      assert.equal(await rows.count(), s.scores.length)
      assert.match(await root.locator('.obj-case .ev-focus').innerText(), /选中/)
    }
    await root.locator('.obj-stage').first().click()
    assert.equal(await stage.inputValue(), data.overall.stage)
    const [d] = await Promise.all([
      page.waitForEvent('download'),
      root.getByRole('button', { name: '导出汇总', exact: true }).click(),
    ])
    const text = readFileSync(await d.path(), 'utf8')
    const expected = readFileSync('docs/coffeebar-objective-protected.csv', 'utf8')
    assert.equal(expected.startsWith(text.trimEnd() + '\n'), true)
    assert.doesNotMatch(text, /CB90-|NaN|undefined|Infinity/)
    assert.match(text, /人均净收益/)
    const toggle = (name) => root.getByRole('button', { name, exact: true }).click()
    await toggle('初版')
    await testView(original.overall)
    assert.equal(await root.getByText('去掉复购奖励', { exact: true }).count(), 0)
    assert.equal(await example.locator('option').count(), original.examples.length)
    assert.doesNotMatch(await root.locator('.obj-case').innerText(), /复购奖励/)
    await toggle('复购保护版')
    await testView(data.overall)
    assert.equal(await root.getByText('去掉复购奖励', { exact: true }).count(), 1)
    assert.match(await root.locator('.obj-case').innerText(), /复购奖励/)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => scrollTo(0, 0))
    await shots('mobile')
    for (const el of await root.locator('summary').all()) await el.click()
    await check()
    await stage.selectOption(data.stages[0].stage)
    await testView(data.stages[0])
    await check()
    await root.getByRole('button', { name: '查看评分', exact: true }).last().click()
    assert.equal(await example.inputValue(), String(data.examples.length - 1))
    await toggle('初版')
    await testView(original.stages[0])
    await check()
    assert.deepEqual(errors, [])
    console.log(
      'Passed',
      host || 'offline',
      data.stages.length,
      'cohorts, all windows,',
      data.examples.length,
      'examples, CSV, desktop and mobile',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
