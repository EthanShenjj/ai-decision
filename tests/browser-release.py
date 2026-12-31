"""V3.7 release rehearsal and traffic planning on a disposable local DB."""
import os
from pathlib import Path

from browser_audit import BrowserAudit
from playwright.sync_api import sync_playwright

url = os.environ['EXPERIMENT_TEST_URL']
assert url == 'http://127.0.0.1:3277'
shots = Path(os.environ['EXPERIMENT_TEST_DIR'])
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 960})
    page.set_default_timeout(20000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    audit = BrowserAudit(page)

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    def field(name):
        return page.get_by_label(name, exact=True).first

    try:
        page.goto(url + '/#experiments', wait_until='networkidle')
        sandbox = page.locator('.exp-guard').filter(has_text='V3.7 · 发布沙箱').first
        before = field('实验版本').input_value()
        with page.expect_response(lambda r: '/experiments/rehearse' in r.url, timeout=180000) as event:
            button('演练模型竞争与回滚').click()
        assert event.value.ok, event.value.status
        data = event.value.json()
        assert data['restored'] and data['source'] == 'synthetic'
        rollout = data['rounds'][1]['release']
        assert [row['percent'] for row in rollout['history']] == [5, 20, 50, 100, 0]
        assert rollout['loss'] >= rollout['terms']['lossCents']
        sandbox.get_by_text('已验证自动止损并恢复上一冠军', exact=True).wait_for()
        assert field('实验版本').input_value() == before
        assert '恢复' in sandbox.inner_text() and '100%' in sandbox.inner_text()
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 930})
            audit.check('v370-rehearsal-' + str(width))
            sandbox.screenshot(path=shots / ('v370-rehearsal-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('1772 召回模板').click()
        assert field('V3.7 自适应探索与模型竞争').is_checked()
        field('全轮预计合格人数').fill('3171')
        field('历史付费率（%）').fill('0.25')
        forecast = page.locator('.preview').filter(has_text='低流量冷启动评估').last
        assert '样本不足' in forecast.inner_text() and '428' in forecast.inner_text()
        forecast.screenshot(path=shots / 'v370-supply.png')
        field('全轮预计合格人数').fill('50000')
        assert '可开始采样' in forecast.inner_text()
        field('预计资格层数').fill('2')
        assert '样本不足' in forecast.inner_text()
        field('学习目标').select_option('conversion')
        assert not field('历史转化率（%）').input_value()
        assert not field('全轮预计合格人数').input_value()
        page.set_viewport_size({'width':390,'height':844})
        audit.check('v370-editor-mobile')
        audit.verify()
        assert not errors, errors
        print('V3.7 champion, rollout, rollback, protected traffic plan and mobile layout passed')
    except Exception:
        print(page.locator('body').inner_text()[:1000], errors)
        page.screenshot(path=shots/'v370-browser-error.png')
        raise
    finally:
        browser.close()
