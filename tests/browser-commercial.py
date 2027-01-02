"""V4.0 independent validation and action bank in a disposable local DB."""
import json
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
        sandbox = page.locator('.exp-guard').filter(has_text='V4.0 · 联合决策与独立验证').first
        sandbox.wait_for()
        with page.expect_response(lambda r: '/experiments/rehearse' in r.url, timeout=180000) as event:
            button('演练商业增量').click()
        assert event.value.ok, event.value.status
        data = event.value.json()
        assert data['source'] == 'synthetic' and data['confirmation'] == 'positive'
        assert data['joint'] and data['manual'] and data['passed']
        if os.environ.get('V400_DEMO_LOG'):
            with open(os.environ['V400_DEMO_LOG'], encoding='utf-8') as stream:
                cli = json.loads(next(line for line in stream if line.startswith('{')))
            assert data == cli, 'CLI and browser synthetic results differ'
        assert not data['center']['approved'] and data['center']['counts']['clicked'] == 30
        sandbox.get_by_text('V4.0 · 商业增量效果中心', exact=True).wait_for()
        panel = sandbox.locator('.v400-summary')
        before = panel.inner_text()
        assert '禁止真实放量' in sandbox.inner_text() and '增量净收益' in before
        sandbox.get_by_role('button', name='AI 对不触达', exact=True).click()
        assert panel.inner_text() != before
        sandbox.get_by_role('button', name='AI 对人工策略', exact=True).click()
        assert panel.inner_text() == before
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 930})
            audit.check('v400-commercial-' + str(width))
            sandbox.screenshot(path=shots / ('v400-commercial-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('1772 召回模板').click()
        active = field('V4.0 联合决策与商业增量')
        assert active.is_checked()
        field('V4.1 逐人策略对照与分级学习').uncheck()
        field('全轮预计合格人数').fill('3171')
        field('历史付费率（%）').fill('0.2522863450015768')
        assert '还差 43,745 人' in page.locator('body').inner_text()
        page.get_by_text('智能冷启动 3.0 与联合动作库', exact=False).first.click()
        assert field('渠道').get_attribute('readonly') is not None
        field('人工分配来源').fill('test baseline')
        field('人工历史分配人数').fill('50')
        assert field('人工历史分配人数').input_value() == '50'
        field('学习间隔（分钟）').fill('10')
        assert field('学习间隔（分钟）').input_value() == '10'
        page.set_viewport_size({'width': 390, 'height': 844})
        audit.check('v400-editor-mobile')
        active.uncheck()
        assert not page.get_by_label('人工分配来源', exact=True).count()
        assert field('V3.9 智能学习与动态预算').is_checked()
        audit.verify()
        assert not errors, errors
        print('V4.0 independent validation, joint choices, baseline switch and mobile layout passed')
    except Exception:
        print(errors)
        page.screenshot(path=shots / 'v400-browser-error.png')
        raise
    finally:
        browser.close()
