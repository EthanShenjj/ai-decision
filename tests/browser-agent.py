"""Run against an isolated simulation DB on port 3227 with tests/model-fixture.cjs."""
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1360, 'height': 920})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('response', lambda r: print(r.status, r.url) if r.status >= 400 else None)
    page.set_default_timeout(10000)
    base = 'http://127.0.0.1:3227'
    def button(text):
        return page.get_by_role('button', name=text, exact=True).first

    def responsive():
        for width in [320, 390, 820, 1024, 1360]:
            page.set_viewport_size({'width': width, 'height': 920})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width

    try:
        page.goto(base, wait_until='networkidle')
        button('营销决策 Agent').click()
        field = page.get_by_label('营销需求')
        page.get_by_label('规划模型').select_option('')
        responsive()
        page.screenshot(path='/private/tmp/decision-agent-start.png')
        page.get_by_role('button', name='召回沉默玩家').click()
        button('生成方案').click()
        result = page.locator('.planner-result')
        expect(result.locator('.sim-summary dd').nth(1)).to_contain_text('login · 72 小时')
        expect(result.locator('.sim-report')).to_contain_text('1,000 人')
        field.fill('改为 36 小时，加入短信')
        field.press('Enter')
        expect(result.locator('.sim-summary dd').nth(1)).to_contain_text('login · 36 小时')
        expect(result).to_contain_text('sms_allowed')
        responsive()
        expect(page.locator('h1')).to_have_count(1)
        page.screenshot(path='/private/tmp/decision-agent-preview.png', full_page=True)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.screenshot(path='/private/tmp/decision-agent-mobile.png', full_page=True)
        expect(result.locator('.sim-report')).to_contain_text('方案对比')
        result.get_by_text('当前策略与单人试算').click()
        button('查看试算').click()
        modal = page.get_by_role('dialog')
        modal.get_by_label('push_allowed').select_option('false')
        button('重新试算').click()
        expect(modal).to_contain_text('push_allowed 未授权')
        page.keyboard.press('Escape')
        button('保存草稿并编辑').click()
        expect(modal).to_contain_text('连续 7 天未登录')
        button('关闭').click()
        responsive()
        page.reload(wait_until='networkidle')
        button('决策策略').click()
        expect(page.locator('tr').filter(has_text='agent_').last).to_contain_text('login · 36 小时')
        r = page.request.post(base+'/api/v1/llm', data={
            'provider':'custom', 'baseUrl':'https://hermes.invalid/v1', 'model':'agent-test',
            'timeout':10, 'apiKey':'fixture-key'
        })
        assert r.ok, r.status
        page.reload(wait_until='networkidle')
        button('决策策略').click()
        button('用 Agent 创建').click()
        page.get_by_label('规划模型').select_option(r.json()['id'])
        field.fill('激活新手用户')
        expect(button('生成方案')).to_be_disabled()
        page.get_by_role('checkbox').check()
        button('生成方案').click()
        expect(result.locator('.sim-summary dd').nth(1)).to_contain_text('tutorial_complete · 24 小时')
        field.fill('改为48小时')
        button('更新方案').click()
        expect(result.locator('.sim-summary dd').nth(1)).to_contain_text('tutorial_complete · 48 小时')
        assert 'fixture-key' not in page.content()
        assert not errors, errors
        print('Agent interface and Deep Agents tool call checks passed')
    except Exception:
        print(page.locator('body').inner_text()[-1100:], errors)
        raise
    finally:
        browser.close()
