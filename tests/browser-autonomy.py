"""V3.8 learning, risk and capacity checks on a disposable local DB."""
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
        sandbox = page.locator('.exp-guard').filter(has_text='V3.8 · 学习与风控演练').first
        before = field('实验版本').input_value()
        with page.expect_response(lambda r: '/experiments/rehearse' in r.url, timeout=180000) as event:
            button('演练迁移与熔断').click()
        assert event.value.ok, event.value.status
        data = event.value.json()
        assert data['source'] == 'synthetic' and data['parallel']['frozen']
        assert data['transfer']['priorAsLocal'] == data['transfer']['adopted'] == 0
        assert data['parallel']['versions'] > 1 and data['parallel']['draft']
        assert data['risk']['status'] == 'rolled_back' and data['risk']['remainingCoverage'] == 0
        sandbox.get_by_text('已验证在途拦截与投诉熔断', exact=True).wait_for()
        assert field('实验版本').input_value() == before
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 930})
            audit.check('v380-rehearsal-' + str(width))
            sandbox.screenshot(path=shots / ('v380-rehearsal-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('1772 召回模板').click()
        active = field('V3.8 自主学习与实时风控')
        assert active.is_checked()
        field('全轮预计合格人数').fill('3171')
        field('历史付费率（%）').fill('0.2522863450015768')
        cap = page.locator('.preview').filter(has_text='首档放量评估').last
        assert '首档人数不足' in cap.inner_text() and '6,000' in cap.inner_text()
        assert '720 小时' in cap.inner_text()
        cap.get_by_text('在途风险与熔断设置', exact=True).click()
        acceptance = field('已复核风险估值与阈值，允许联调入组')
        assert not acceptance.is_checked()
        acceptance.check()
        field('在途人数上限').fill('50')
        assert not acceptance.is_checked() and '6 批' in cap.inner_text()
        page.set_viewport_size({'width': 390, 'height': 844})
        audit.check('v380-editor-mobile')
        cap.screenshot(path=shots / 'v380-editor-mobile.png')
        active.uncheck()
        assert not cap.count()
        audit.verify()
        assert not errors, errors
        print('V3.8 protected borrowing, shadow, safety stop and mobile capacity checks passed')
    except Exception:
        print(page.locator('body').inner_text()[:1000], errors)
        page.screenshot(path=shots / 'v380-browser-error.png')
        raise
    finally:
        browser.close()
