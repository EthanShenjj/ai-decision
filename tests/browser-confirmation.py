"""On an isolated local simulation, check V3.5 plan settings, report, snapshots and CSV."""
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
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    audit = BrowserAudit(page)
    def button(name):
        return page.get_by_role('button', name=name, exact=True).first
    def field(name):
        return page.get_by_label(name, exact=True).first
    try:
        page.goto(url + '/#experiments', wait_until='networkidle')
        if button('三组对账示例').count():
            button('三组对账示例').click()
        else:
            vm = field('实验版本')
            if vm.input_value() != 'B350DEMO000000001':
                vm.select_option('B350DEMO000000001')
        page.get_by_text('已核齐', exact=True).first.wait_for()
        page.get_by_text('商业确认 · 三组增量', exact=True).first.wait_for()
        bid = field('实验版本').input_value()
        base = url + '/api/v1/experiments/' + bid + '/report?env=simulation'
        report = page.request.get(base).json()
        result = report['confirmation']
        assert result['finance']['summary']['settled'] == 1000
        assert result['statistics']['replicates'] == 10000
        assert result['snapshot'] == page.request.get(base+'&snapshot='+result['snapshot']).json()['confirmation']['snapshot']
        page.get_by_text('98.33%',exact=False).first.wait_for()
        audit.check('v350-report')
        page.screenshot(path=shots/'v350-report.png',full_page=True)
        button('每万人').click()
        assert page.get_by_text('10,000', exact=True).count() >= 3
        with page.expect_download() as event:
            button('导出报告').click()
        data = Path(event.value.path()).read_text('utf-8-sig')
        rows = list(csv.reader(data.splitlines()))
        assert result['snapshot'] in data
        assert '人工策略组 − 不触达组' in data
        balance = next(row for row in rows if row[:2]==['AI 组 − 人工策略组', '10000'])
        first = result['pairs'][0]
        assert abs(float(balance[5])-10000*first['netCents']/first['n']) < 1e-6
        page.set_viewport_size({'width':390,'height':844})
        audit.check('v350-report-mobile')
        page.screenshot(path=shots/'v350-mobile.png',full_page=True)
        page.set_viewport_size({'width':1440,'height':960})
        button('1772 召回模板').click()
        assert field('V3.5 三组财务对账与统计确认').is_checked()
        page.get_by_text('AI 对不触达单独需要约 718,750 人', exact=False).first.wait_for()
        field('实验目的').select_option('commercial')
        field('人工策略核验记录').fill('fixture')
        field('单次发送成本（分）').fill('5')
        field('每位 AI 用户额外成本（分）').fill('3')
        field('人均净收益标准差（分）').fill('100')
        field('对人工超过门槛的检出差额（分）').fill('10')
        field('对静默超过门槛的检出差额（分）').fill('10')
        page.get_by_text('三组合计约 13,000 人',exact=False).first.wait_for()
        field('每日入组人数').fill('5')
        assert button('保存草稿').is_disabled()
        field('每日入组人数').fill('5000')
        assert not button('保存草稿').is_disabled()
        audit.check('v350-plan')
        page.screenshot(path=shots/'v350-plan.png')
        audit.verify()
        assert not errors,errors
        print('V3.5 plan, three-way accounting, snapshot and CSV parity passed on desktop and mobile')
    except Exception:
        print(page.locator('body').inner_text()[:1200],errors)
        page.screenshot(path=shots/'confirmation-error.png')
        raise
    finally:
        browser.close()
