"""Smoke test for a disposable simulation workspace only, including 1772 adaptive protection."""
import json
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright

url = os.environ['EXPERIMENT_TEST_URL']
assert url == 'http://127.0.0.1:3277'
shots = Path(os.environ['EXPERIMENT_TEST_DIR'])

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 960}, accept_downloads=True)
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    def wait(text):
        page.get_by_text(text, exact=False).first.wait_for()

    def snapshot(name):
        page.screenshot(path=shots / (name + '.png'), full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

    try:
        page.goto(url + '/#experiments', wait_until='networkidle')
        button('运行示例实验').click()
        wait('人均净收益增量')
        snapshot('experiment')
        assert page.locator('.exp-contrast').count() == 3
        with page.expect_download() as event:
            button('导出报告').click()
        data = Path(event.value.path()).read_text('utf-8-sig')
        assert '人工策略组' in data and '不触达组' in data and '95%' in data
        page.set_viewport_size({'width': 390, 'height': 844})
        snapshot('mobile')
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('人工策略组').click()
        assert page.get_by_label('实验组', exact=True).input_value() == 'manual'
        wait('全部决策')
        button('返回增量报告').click()
        button('新建实验').click()
        dialog = page.get_by_role('dialog')
        assert dialog.get_by_label('开启三组自动实验').is_checked()
        ai = dialog.get_by_label('AI 组（%）')
        ai.fill('50')
        assert button('单人试算').is_disabled()
        ai.fill('40')
        button('上移 Email').click()
        page.screenshot(path=shots / 'editor.png')
        button('单人试算').click()
        wait('路由预期')
        page.get_by_role('button', name='联调与发布').click()
        wait('Email → Webhook')
        dialog.get_by_label('有效时长').fill('24')
        button('单人试算').click()
        button('发布策略').click()
        wait('暂无入组用户')
        page.locator('.exp-start').get_by_role('button', name='接入配置').click()
        payload = page.get_by_label('Webhook 请求数组')
        first = json.loads(payload.input_value())[0]
        payload.fill(json.dumps([{**first, 'custom_params': {**first['custom_params'],
                     'player_key': 'user' + str(i)}} for i in range(120)]))
        button('模拟调用').click()
        wait('成功 120 项')
        page.locator('nav').get_by_role('button', name='自动实验').click()
        wait('待结算原因')
        page.locator('nav').get_by_role('button', name='事件反馈').click()
        button('推进时间').click()
        wait('已推进模拟时间')
        page.get_by_role('button', name='填入 user119').click()
        page.get_by_label('确认此人群').check()
        button('提交反馈').click()
        wait('当前版本新结算 120')
        button('查看增量报告').click()
        wait('转化率增量')
        assert '100.00%' in page.locator('.exp-summary').inner_text()
        snapshot('conversion')

        # Use only the simulation template. TA replay and synchronization must stay hidden.
        assert button('回放 1772 白名单').count() == 0
        assert button('回放匿名样本').count() == 0
        button('1772 召回模板').click()
        wait('模拟环境使用输入的特征')
        assert dialog.get_by_label('策略 ID', exact=True).input_value() == 'coffeebar_0682'
        assert dialog.get_by_label('开启三组自动实验').is_checked()
        for arm, value in [('AI 组', '45'), ('人工策略组', '45'), ('不触达组', '10')]:
            assert dialog.get_by_label(arm + '（%）', exact=True).input_value() == value
        assert dialog.get_by_label('AI 组冷启动保护').is_checked()
        adaptive = dialog.get_by_label('自适应冷启动', exact=True)
        assert adaptive.is_checked()
        minimum = dialog.get_by_label('最低有效样本数')
        explore = dialog.get_by_label('探索上限（%）', exact=True)
        assert (minimum.input_value(), explore.input_value()) == ('200', '30')
        adaptive.uncheck()
        assert dialog.get_by_label('探索比例（%）', exact=True).input_value() == '30'
        wait('约 70%')
        adaptive.check()
        minimum.fill('0')
        assert button('单人试算').is_disabled()
        minimum.fill('180')
        explore.fill('51')
        assert button('保存草稿').is_disabled()
        explore.fill('15')
        wait('概率不超过 15%')
        page.screenshot(path=shots / '1772-editor.png')
        page.get_by_role('button', name='联调与发布').click()
        wait('180 个有效样本，探索上限 15%')
        wait('统一观察 72 小时')
        button('单人试算').click()
        wait('路由预期')
        button('发布策略').click()
        wait('暂无入组用户')
        wait('保护中')
        assert button('同步特征与反馈').count() == 0
        page.locator('.exp-start').get_by_role('button', name='接入配置').click()
        first = json.loads(payload.input_value())[0]
        assert first['params']['run_id'].startswith('CB0682_V32_')
        assert {'login_count_30d', 'active_days_30d', 'days_since_login'} <= first['custom_params'].keys()
        eligibility = {key: val for key, val in first['custom_params'].items() if key.endswith('_allowed')}
        payload.fill(json.dumps([{**first, 'custom_params': {
            **(first['custom_params'] if i < 60 else eligibility),
            'player_key': ('full_' if i < 60 else 'missing_') + str(i)
        }} for i in range(120)]))
        button('模拟调用').click()
        wait('成功 120 项')
        button('查看增量报告').click()
        wait('保护期探索上限 15%')
        wait('待结算原因')
        guard = page.locator('.exp-guard').filter(has_text='AI 组冷启动保护')
        assert guard.locator('progress').get_attribute('max') == '180'
        means = guard.locator('.exp-adaptive dd').all_inner_texts()
        assert len(means) == 4, means
        coverage, confidence, release, exploration = [float(v.rstrip('%')) for v in means]
        assert 0 < coverage < 100 and 0 <= confidence <= 100
        assert release == 0 and 0 < exploration <= 15
        counts = re.search(r'沿用人工 (\d+) 人\s+探索 (\d+) 人\s+模型选路 (\d+) 人', guard.inner_text())
        assert counts, guard.inner_text()
        baseline, exploring, released = map(int, counts.groups())
        ai_row = button('AI 组').locator('xpath=ancestor::tr')
        assert baseline + exploring == int(ai_row.locator('td').nth(1).inner_text())
        assert released == 0
        snapshot('1772')
        page.set_viewport_size({'width': 390, 'height': 844})
        snapshot('1772-mobile')
        page.set_viewport_size({'width': 1440, 'height': 960})
        button('AI 组').click()
        assert page.get_by_label('实验组', exact=True).input_value() == 'ai'
        search = page.get_by_placeholder('搜索玩家、轮次或编号')
        for marker in ['missing_', 'full_']:
            search.fill(marker)
            record = page.get_by_role('row').filter(has_text=marker).first
            record.get_by_role('button', name='详情').click()
            wait('模型接管概率 0.00%')
            audit = dialog.inner_text()
            assert '自适应冷启动' in audit and '决策置信度' in audit, audit
            if marker == 'missing_':
                assert '画像完整度 0.00%' in audit and '保护期探索概率 0.00%' in audit
                assert '沿用人工策略' in audit and '画像缺失' in audit
            else:
                assert '画像完整度 100.00%' in audit
                page.screenshot(path=shots / '1772-audit.png')
            dialog.get_by_role('button', name='关闭').click()
        assert not errors, errors
        print('Demo, export, drill-down, configuration, enrollment, settlement and 1772 adaptive protection passed.')
    except Exception:
        print(page.locator('body').inner_text()[:1400], errors)
        page.screenshot(path=shots / 'error.png')
        raise
    finally:
        browser.close()
