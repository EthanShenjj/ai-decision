"""V3.6 shadow-only learning and planner checks on a disposable local database."""
import csv
import os
from pathlib import Path

from browser_audit import BrowserAudit
from playwright.sync_api import sync_playwright

url = os.environ['EXPERIMENT_TEST_URL']
assert url == 'http://127.0.0.1:3277'
shots = Path(os.environ['EXPERIMENT_TEST_DIR'])
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 960}, accept_downloads=True)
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
        if button('影子学习示例').count():
            button('影子学习示例').click()
        elif field('实验版本').input_value() != 'B360DEMO000000001':
            field('实验版本').select_option('B360DEMO000000001')
        page.get_by_text('影子建议 · 未执行', exact=True).first.wait_for()
        bid = field('实验版本').input_value()
        assert bid == 'B360DEMO000000001'
        base = url + '/api/v1/experiments/' + bid + '/report?env=simulation'
        result = page.request.get(base).json()
        r = result['adaptiveLearning']
        assert r['training'] == 690 and r['adopted'] == 0 and r['shadow']['scored'] == 809
        assert r['layers'][0]['passed'] and r['model'] == 'M003'
        section = page.locator('.exp-guard').filter(has_text='持续学习 · 增量净收益').first
        section.get_by_text('查看 3 个模型版本', exact=True).click()
        for width in [1440, 390]:
            page.set_viewport_size({'width': width, 'height': 930})
            audit.check('v360-learning-' + str(width))
            section.screenshot(path=shots / ('v360-learning-' + str(width) + '.png'))
        page.set_viewport_size({'width': 1440, 'height': 960})
        with page.expect_download() as event:
            button('导出报告').click()
        event.value.save_as(shots / 'v360-synthetic.csv')
        data = (shots / 'v360-synthetic.csv').read_text('utf-8-sig')
        rows = list(csv.reader(data.splitlines()))
        assert any(row[:3] == ['809', '809', '0'] for row in rows)
        assert any(row[:4] == ['增量净收益', '探索', 'M003', '690'] for row in rows)
        layer = next(row for row in rows if row[1:3] == ['影子验证', '0.05'])
        assert abs(float(layer[8]) - r['layers'][0]['validation']['vsManual']) < 1e-7
        button('1772 召回模板').click()
        assert field('V3.6 自适应冷启动与持续学习').is_checked()
        assert field('学习目标').input_value() == 'incremental_net_value'
        assert field('最低增量（百分点）').is_disabled()
        field('学习目标').select_option('conversion')
        assert not field('最低增量（百分点）').is_disabled()
        field('学习目标').select_option('incremental_net_value')
        planner = page.locator('.preview').filter(has_text='智能实验规划').last
        assert '336,094' in planner.inner_text()
        assert field('AI 组（%）').input_value() == '45'
        planner.get_by_text('分组限制与预算', exact=True).click()
        field('发送与 AI 预算（元）').fill('10')
        assert button('应用建议到草稿').is_disabled()
        field('发送与 AI 预算（元）').fill('')
        field('不触达占比上限（%）').fill('10')
        assert ' / 10%' in planner.inner_text()
        field('不触达占比上限（%）').fill('98')
        planner.screenshot(path=shots / 'v360-planner.png')
        button('应用建议到草稿').click()
        assert button('草稿已采用该比例').is_disabled()
        assert [field(a+'（%）').input_value() for a in ['AI 组','人工策略组','不触达组']] == ['40','30','30']
        page.set_viewport_size({'width':390,'height':844})
        audit.check('v360-plan-mobile')
        audit.verify()
        assert not errors, errors
        print('V3.6 shadow, model versions, CSV, cost limits, planner and mobile layout passed')
    except Exception:
        print(page.locator('body').inner_text()[:850],errors)
        page.screenshot(path=shots/'learning-error.png')
        raise
    finally:
        browser.close()
