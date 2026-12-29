"""Smoke test for a disposable simulation workspace only (see docs/experiments-v300.md)."""
import json
import os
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
        assert not errors, errors
        print('Demo, export, drill-down, configuration, enrollment and settlement passed.')
    except Exception:
        print(page.locator('body').inner_text()[:1400], errors)
        page.screenshot(path=shots / 'error.png')
        raise
    finally:
        browser.close()
