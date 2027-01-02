"""V3.9 sampling, offline comparisons and reserve checks on a disposable local DB."""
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
        sandbox = page.locator('.exp-guard').filter(has_text='V3.9 · 冷启动与策略评估演练').first
        sandbox.wait_for()
        versions = page.get_by_label('实验版本', exact=True)
        # A fresh simulation has no selector until the first experiment is created.
        before = versions.evaluate_all('(els) => els.map(el => el.value)')
        with page.expect_response(lambda r: '/experiments/rehearse' in r.url, timeout=180000) as event:
            button('演练智能学习与预算').click()
        assert event.value.ok, event.value.status
        data = event.value.json()
        assert data['source'] == 'synthetic'
        assert data['authorized']['probeRate'] == .05 and data['borrowed']['probeRate'] == .1
        assert data['budget']['interim']['reserved'] == 250 and data['budget']['final']['reserved'] == 0
        assert len(data['offline']['comparisons']) == 4 and data['contextual'] > 0
        sandbox.get_by_text('合成演练完成', exact=True).wait_for()
        assert versions.evaluate_all('(els) => els.map(el => el.value)') == before
        assert '含探测 对 人工' in sandbox.inner_text() and '净收益差' in sandbox.inner_text()
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 930})
            audit.check('v390-rehearsal-' + str(width))
            sandbox.screenshot(path=shots / ('v390-rehearsal-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('1772 召回模板').click()
        active = field('V3.9 智能学习与动态预算')
        assert active.is_checked()
        field('全轮预计合格人数').fill('3171')
        field('历史付费率（%）').fill('0.2522863450015768')
        panel = page.locator('.preview').filter(has_text='智能冷启动 2.0').last
        assert '最多容纳 300 人' in panel.inner_text() and '期内最多成熟 200 人' in panel.inner_text()
        panel.get_by_text('知识库、保底探测与多目标设置', exact=True).click()
        assert field('活动族标识').input_value() == 'coffeebar_recall'
        flag = field('授权在样本不足且无历史先验时保底探测')
        assert not flag.is_checked()
        flag.check()
        field('保底探测率（%）').fill('4')
        assert not flag.is_checked()
        accept = field('已复核风险估值与阈值，允许联调入组')
        accept.check()
        field('退款准备金比例（%）').fill('25')
        assert not accept.is_checked()
        field('转化偏好（分）').fill('5')
        field('付费偏好（分）').fill('10')
        page.set_viewport_size({'width': 390, 'height': 844})
        audit.check('v390-editor-mobile')
        panel.screenshot(path=shots / 'v390-editor-mobile.png')
        field('学习目标').select_option('conversion')
        assert not page.get_by_label('转化偏好（分）', exact=True).count()
        assert not field('全轮预计合格人数').input_value()
        active.uncheck()
        assert not panel.count()
        audit.verify()
        assert not errors, errors
        print('V3.9 multi-goal learning, offline evaluation, budget, authorization and mobile passed')
    except Exception:
        print(errors)
        page.screenshot(path=shots / 'v390-browser-error.png')
        raise
    finally:
        browser.close()
