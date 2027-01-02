"""V4.4 baseline imports, preflight and independent validation in a disposable local DB."""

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
        section = page.locator('.exp-guard').filter(has_text='V4.4 · 多步决策与增量验证演练').first
        section.wait_for()
        with page.expect_response(
            lambda r: '/experiments/rehearse' in r.url, timeout=180000
        ) as event:
            button('演练多步决策').click()
        assert event.value.ok, event.value.status
        data = event.value.json()
        if os.environ.get('V440_DEMO_LOG'):
            with open(os.environ['V440_DEMO_LOG'], encoding='utf-8') as stream:
                cli = json.loads(next(line for line in stream if line.startswith('{')))
            # The confirmation plan includes real, fresh decision UUIDs in its manifest.
            for item in (data, cli):
                ops = item['center']['operations']
                assert ops['manual'].pop('version') and ops['draft']['assignment'].pop('plan')
            assert data == cli
        assert data['center']['operations']['matched'] == 1400 and not data['center']['approved']
        section.get_by_text('V4.4 · 商业增量效果中心 5.0', exact=True).wait_for()
        assert data['trial44']['steps'][1]['sent']>0 and data['trial44']['steps'][2]['sent']>0
        assert data['center']['sequence']['ready']
        detail=data['center']['journey']
        assert detail['confirmed'] and len(detail['effects'])>0
        assert sum(arm['n'] for arm in detail['arms'])==1400
        assert section.get_by_text('三组执行与增量核算',exact=True).is_visible()
        stats = data['center']['autonomous']
        assert stats['booked'] == 1400 and not stats['active']
        button('时段与频控').click()
        section.get_by_text('时段内任一比较组', exact=False).wait_for()
        button('模型与任务').click()
        section.get_by_text('学习进度', exact=False).wait_for()
        button('接管分析').click()
        before = section.locator('.v400-summary').inner_text()
        section.get_by_role('button', name='AI 对不触达', exact=True).click()
        assert section.locator('.v400-summary').inner_text() != before
        section.get_by_role('button', name='AI 对人工策略', exact=True).click()
        section.get_by_text('按新规模试算收益', exact=True).click()
        section.get_by_label('预计 AI 组人数').fill('300')
        section.get_by_text('模型层级与运行记录', exact=True).click()
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 920})
            audit.check('v440-' + str(width))
            section.screenshot(path=shots / ('v440-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('1772 召回模板').click()
        assert field('V4.4 多步决策与商业增量').is_checked()
        assert field('每人最多触达（次）').input_value()=='2'
        page.get_by_text('执行时段与改选条件', exact=False).first.click()
        button('11:00').click()
        assert button('11:00').get_attribute('aria-pressed') == 'true'
        field('跨轮次七天上限（次）').fill('4')
        field('全轮预计合格人数').fill('3171')
        field('历史付费率（%）').fill('0.25')
        page.get_by_text('智能冷启动 7.0 · 可学习样本', exact=True).first.wait_for()
        page.get_by_role('button', name='联调与发布').click()
        button('单人试算').click()
        button('发布策略').click()
        button('检查入组条件').wait_for()
        with page.expect_response(lambda r: r.url.split('?')[0].endswith('/preflight')) as pre:
            button('检查入组条件').click()
        assert '逐人策略' in pre.value.json()['blocked']
        with page.expect_download() as dl:
            button('下载画布草稿').click()
        draft = json.loads(dl.value.path().read_text())
        assert not draft['publish'] and draft['assignment']['owner'] == 'webhook'
        assert draft['execution']['policy']['hours'] == [9, 11, 14, 20]
        upload = page.get_by_label('选择人工策略 CSV', exact=True).first
        upload.set_input_files(
            {
                'name': 'manual.csv',
                'mimeType': 'text/csv',
                'buffer': b'player_key,action_id,send_hour\nu1,cart,9\nu1,member,11',
            }
        )
        page.get_by_text('名单中存在重复用户', exact=False).first.wait_for()
        upload.set_input_files(
            {
                'name': 'manual.csv',
                'mimeType': 'text/csv',
                'buffer': b'player_key,action_id,send_hour,next_action,next_hour\nu1,cart,9,member,11\nu2,no_action,,,',
            }
        )
        field('运营导出批次号').fill('fixture1')
        with page.expect_response(lambda r: r.url.split('?')[0].endswith('/manual')) as submitted:
            button('锁定 2 人的策略').click()
        assert submitted.value.ok and submitted.value.json()['locked']
        page.get_by_text('已锁定 2 人', exact=True).first.wait_for()
        assert not button('锁定 2 人的策略').count()
        audit.check('v440-lock')
        audit.verify()
        assert not errors, errors
        print(
            'V4.4 CLI parity, effect center, preflight, draft, manual import and mobile layout passed'
        )
    except Exception:
        print(errors)
        page.screenshot(path=shots / 'v440-browser-error.png')
        raise
    finally:
        browser.close()
