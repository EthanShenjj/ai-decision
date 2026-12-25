"""Check responsive navigation and chart controls without writing any decisions."""
import os
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(os.environ.get('URL', 'http://127.0.0.1:3210'), wait_until='networkidle')
    expect(page).to_have_title('Looptavi · AI 决策工作台')
    home = page.get_by_role('button', name='Looptavi 首页')
    expect(home).to_be_visible()
    expect(home.locator('img')).to_have_js_property('complete', True)
    assert home.locator('img').evaluate('el => el.naturalWidth > 0')
    nav = page.get_by_role('navigation', name='决策工作台')
    menu = page.get_by_role('button', name='切换导航')
    expect(page.get_by_role('heading', name='路径分配占比')).to_be_visible()

    def check_layout():
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (
            page.viewport_size, page.locator('h1').inner_text()
        )

    drawer = page.get_by_role('dialog', name='侧边导航')
    expect(nav).not_to_be_visible()
    menu.click()
    expect(drawer).to_be_visible()
    assert drawer.bounding_box()['x'] == 0
    expect(drawer.get_by_role('button', name='Looptavi 首页')).to_be_visible()
    page.keyboard.press('Escape')
    expect(drawer).not_to_be_visible()
    menu.click()
    page.mouse.click(375, 180)
    expect(drawer).not_to_be_visible()
    menu.click()
    page.set_viewport_size({'width': 1280, 'height': 844})
    expect(drawer).not_to_be_visible()
    expect(nav).to_be_visible()
    main = page.locator('main')
    normal_width = main.bounding_box()['width']
    assert nav.bounding_box()['x'] + nav.bounding_box()['width'] < main.bounding_box()['x']
    page.get_by_role('button', name='收起侧栏').click()
    assert main.bounding_box()['width'] > normal_width
    nav.get_by_role('button', name='决策记录').click()
    expect(page.locator('h1')).to_have_text('决策记录')
    nav.get_by_role('button', name='模型分析').click()
    page.get_by_role('button', name='展开侧栏').click()
    nav.get_by_role('button', name='决策策略').click()
    home.click()
    expect(page.locator('h1')).to_have_text('模型分析')
    page.set_viewport_size({'width': 390, 'height': 844})

    page.get_by_label('时间范围').select_option('custom')
    expect(page.get_by_label('开始日期')).to_be_visible()
    check_layout()
    page.get_by_label('时间范围').select_option('30')
    page.locator('.hit').last.focus()
    expect(page.locator('.tooltip')).to_be_in_viewport(ratio=1)
    check_layout()
    page.locator('.hit').first.focus()
    expect(page.locator('.tooltip')).to_be_visible()
    page.keyboard.press('Enter')
    expect(page.locator('h1')).to_have_text('决策记录')
    for title in ['营销决策 Agent', '决策策略', '决策调试', '决策记录', '事件反馈', '接入配置', '大模型配置', '模型分析']:
        menu.click()
        expect(drawer).to_be_visible()
        check_layout()
        nav.get_by_role('button', name=title, exact=True).click()
        expect(menu).to_have_attribute('aria-expanded', 'false')
        expect(page.locator('h1')).to_have_text(title)
        expect(page.locator('nav [aria-current]')).to_have_text(title)
        for width in [320, 390, 768, 961, 1280]:
            page.set_viewport_size({'width': width, 'height': 844})
            check_layout()
        page.set_viewport_size({'width': 390, 'height': 844})
    page.get_by_role('button', name='帮助').click()
    expect(page.get_by_role('dialog', name='Looptavi 工作台使用指南')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    assert not errors, errors
    browser.close()
    print('Responsive navigation and chart keyboard checks passed')
