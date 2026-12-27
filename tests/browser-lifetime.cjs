// Run after npm run evaluate:lifetime. Pass a localhost URL to test the Next.js worker as well.
const { chromium } = require('playwright')
const { pathToFileURL } = require('node:url')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
async function main() {
  const host = process.argv[2]
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, offline: !host })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(15000)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const label = (name) => page.getByLabel(name, { exact: true })
    const headline = page.locator('.lt-report .ev-metrics').first()
    const screen = (name) =>
      page.screenshot({ path: '/private/tmp/cb90-' + (host ? 'web' : 'file') + '-' + name + '.png' })
    const overflow = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.goto(
      host ? host + '/#evaluation-lifetime' : pathToFileURL('docs/coffeebar-lifetime.html').href,
    )
    await headline.waitFor()
    assert.match(await headline.innerText(), /建议回退/)
    assert.match(await headline.innerText(), /0.674/)
    await overflow()
    await screen('main')
    await page.locator('.lt-slices button').first().click()
    assert.match(await headline.innerText(), /0.247/)
    await btn('决策差异').click()
    const matrix = page.locator('.dv').last()
    await matrix.waitFor()
    assert.match(await matrix.innerText(), /27,266/)
    assert.match(await matrix.innerText(), /22,503.20/)
    await screen('compare')
    await label('回放数据').selectOption('original')
    await page.getByText(/最大损失/).click()
    await btn('查看 90 天价值').click()
    await page.waitForFunction(
      () => document.querySelector('select[aria-label="入组阶段"]')?.value === '加购未付',
    )
    assert.match(await headline.innerText(), /2.849/)
    await btn('查看全部').click()
    await btn('导入会员追踪').click()
    const files = [
      'meta.json',
      'roster.csv',
      ...[3, 7, 30, 60, 90].map((d) => 'period-' + d + '.csv'),
    ].map((f) => join(process.cwd(), '.data/coffeebar/lifetime', f))
    await page.locator('input[multiple][type=file]').setInputFiles(files)
    await btn('核对并导入').click()
    await btn('返回内置模拟').waitFor({ timeout: 90000 })
    assert.equal(await page.locator('.lt-audit').count(), 0)
    assert.match(await headline.innerText(), /0.674/)
    const [d] = await Promise.all([page.waitForEvent('download'), btn('导出长期汇总').click()])
    const body = readFileSync(await d.path(), 'utf8')
    assert.match(body, /建议回退/)
    assert.doesNotMatch(body, /CB90-00000/)
    await btn('决策差异').click()
    await btn('长期价值').click()
    await btn('返回内置模拟').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await overflow()
    await screen('mobile')
    for (const el of await page.locator('.lt-audit summary').all()) await el.click()
    await overflow()
    assert.doesNotMatch(await page.locator('main').innerText(), /NaN|undefined|Infinity/)
    await btn('决策差异').click()
    await overflow()
    if (host) {
      assert.match(page.url(), /#evaluation-differences/)
      await page.reload()
      await label('回放数据').waitFor()
      await btn('长期价值').click()
      assert.match(page.url(), /#evaluation-lifetime/)
      await page.setViewportSize({ width: 1440, height: 1050 })
      await btn('模型分析').click()
      await btn('决策差异').click()
      await btn('查看决策记录').waitFor()
      assert.equal(await label('回放数据').count(), 0)
      await btn('查看独立的 CoffeeBar 模拟').click()
      await label('回放数据').waitFor()
      await btn('查看决策记录').click()
      await page.getByRole('heading', { level: 1, name: '决策记录' }).waitFor()
    }
    assert.deepEqual(errors, [])
    console.log(host || 'Offline', 'passed 100k import, export, segment jump, desktop, mobile')
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
