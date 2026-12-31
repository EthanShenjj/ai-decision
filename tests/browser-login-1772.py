"""Read-only UI check of the scheduled worker's report on localhost."""
import os
from playwright.sync_api import sync_playwright, expect

token = os.environ.pop('ADMIN_TOKEN')
port = int(os.environ.get('TEST_PORT', '3210'))
expected_run = os.environ.get('EXPECTED_RUN', 'CB0682_LIVE_1225153121')
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 960})
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'http://127.0.0.1:{port}', wait_until='networkidle')
    page.get_by_role('button', name='模拟数据', exact=True).click()
    page.get_by_placeholder('管理员令牌').fill(token)
    page.get_by_role('button', name='进入联调环境', exact=True).click()
    expect(page.get_by_role('button', name='联调环境', exact=True)).to_be_visible()
    page.get_by_role('navigation').get_by_role('button', name='事件反馈', exact=True).click()
    picker = page.get_by_label('策略版本', exact=True)
    current = picker.locator('option').filter(has_text='Coffeebar').last
    picker.select_option(value=current.get_attribute('value'))
    report = page.locator('section').filter(has=page.get_by_role('heading', name='1772 · 自动登录反馈')).last
    expect(report).to_be_visible()
    expect(report).to_contain_text('共享模型')
    expected_status = '同步延迟' if os.environ.get('EXPECT_STALE') == '1' else '最近同步成功'
    expect(report.get_by_text(expected_status, exact=True)).to_be_visible()
    expect(report).to_contain_text(expected_run)
    expect(report).to_contain_text('会员进度')
    if os.environ.get('LOGIN_FEEDBACK_SCREENSHOT'):
        report.screenshot(path=os.environ['LOGIN_FEEDBACK_SCREENSHOT'])
    page.set_viewport_size({'width': 390, 'height': 844})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width': 1440, 'height': 960})
    page.get_by_role('navigation').get_by_role('button', name='模型分析', exact=True).click()
    page.get_by_text('模型更新', exact=True).first.click()
    expect(page.get_by_text('72 小时登录模型跨轮次共享', exact=False)).to_be_visible()
    assert not errors, errors
    print('PASS: 1772 feedback report, mobile width, pooled model view')
    browser.close()
