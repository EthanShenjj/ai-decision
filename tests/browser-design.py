"""Validate design.md in Chrome. Optional AXE_CORE_PATH points to a local axe.min.js."""
import os
from browser_audit import BrowserAudit
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True)
    page = browser.new_page(viewport={'width': 1680, 'height': 960}, reduced_motion='reduce')
    page.set_default_timeout(7000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(os.environ.get('URL', 'http://127.0.0.1:3210'), wait_until='networkidle')
    nav = page.get_by_role('navigation', name='决策工作台')
    dialog = page.get_by_role('dialog')
    audit = BrowserAudit(page)

    def resize(width):
        page.set_viewport_size({'width': width, 'height': 960})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width

    def columns(selector, count):
        tracks = page.locator(selector).first.evaluate('el => getComputedStyle(el).gridTemplateColumns')
        assert len(tracks.split()) == count, (selector, page.viewport_size, tracks)

    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def go(title):
        nav.get_by_role('button', name=title, exact=True).click()
        expect(page.locator('h1')).to_have_text(title)
        expect(nav.locator('[aria-current=page]')).to_have_text(title)

    expect(page.get_by_role('heading', name='路径分配占比')).to_be_visible()
    expect(nav.get_by_role('button')).to_have_count(10)
    expect(page.locator('main')).to_have_css('width', '1280px')
    expect(page.locator('main')).to_have_css('padding-top', '48px')
    expect(page.locator('h1')).to_have_css('font-size', '48px')
    expect(page.locator('h1')).to_have_css('font-weight', '500')
    expect(page.locator('.stat strong').first).to_have_css('font-size', '44px')
    expect(page.locator('.cards')).to_have_css('border-top-color', 'rgb(229, 231, 235)')
    primary = button('运行模拟')
    expect(primary).to_have_css('height', '48px')
    expect(primary).to_have_css('background-color', 'rgb(0, 0, 0)')
    expect(primary).to_have_css('color', 'rgb(255, 255, 255)')
    control = page.get_by_label('路径', exact=True)
    expect(control).to_have_css('height', '40px')
    expect(control).to_have_css('border-radius', '999px')
    expect(button('帮助')).to_have_css('width', '40px')
    page.keyboard.press('Tab')
    page.locator('.hit').first.focus()
    for key, value in [('outline-width', '2px'), ('outline-offset', '2px'),
                       ('outline-color', 'rgb(59, 130, 246)')]:
        expect(page.locator('.hit').first).to_have_css(key, value)
    side = page.locator('aside.sidebar')
    button('收起侧栏').click()
    expect(side).to_have_css('width', '72px')
    expect(nav.get_by_role('button', name='决策策略')).to_be_visible()
    button('展开侧栏').click()
    for width, side_width in [(1121, 224), (1120, 200), (961, 200)]:
        resize(width)
        expect(side).to_have_css('width', str(side_width) + 'px')
    for width in (960, 320):
        resize(width)
        button('切换导航').click()
        expect(dialog).to_be_visible()
        assert abs(dialog.bounding_box()['width'] - min(280, width * .86)) < 1
        page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
    for width in (721, 720, 540, 390, 375, 374, 320):
        resize(width)
        columns('.cards', 4 if width > 720 else 2)
        expect(page.locator('.stat strong').first).to_have_css('font-size', '32px' if width > 720 else '30px')
        expect(page.locator('.allocation')).to_have_css('flex-direction', 'column' if width <= 374 else 'row')
    audit.check('模型分析 · 手机')
    resize(1440)
    button('模拟数据').click()
    expect(dialog).to_have_css('width', '620px')
    expect(dialog.locator('.modalhead')).to_have_css('position', 'sticky')
    audit.check('环境切换')
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    for title in nav.locator('button').all_inner_texts():
        go(title)
        audit.check(title)
        resize(390)
        audit.check(title + ' · 390px')
        resize(1440)
        if title == '事件反馈':
            expect(page.get_by_role('spinbutton', name='推进虚拟时间（小时）')).to_be_visible()
        if title == '效果评估中心':
            wide = page.locator('.ev-swift-confirmation > .scroll').first
            expect(wide).to_have_attribute('tabindex', '0')
            wide.focus()
            page.keyboard.press('ArrowRight')
            page.wait_for_function('el => el.scrollLeft > 0', arg=wide.element_handle())
            tabs = page.locator('.ev-center .tabs').first
            for tab in tabs.locator('button').all_inner_texts():
                target = tabs.get_by_role('button', name=tab, exact=True)
                target.click()
                expect(target).to_have_attribute('aria-pressed', 'true')
                expect(tabs.locator('[aria-pressed=true]')).to_have_count(1)
                audit.check(title + ' · ' + tab)
                resize(390)
                audit.check(title + ' · ' + tab + ' · 390px')
                resize(1440)
    go('自动实验')
    button('新建实验').click()
    expect(dialog).to_have_css('width', '1080px')
    assert dialog.bounding_box()['height'] <= 960 * .90
    steps = dialog.get_by_role('group', name='策略配置步骤')

    def step(title):
        target = steps.get_by_role('button', name=title)
        target.click()
        expect(target).to_have_attribute('aria-pressed', 'true')
        expect(steps.locator('[aria-pressed=true]')).to_have_count(1)

    for width in [721, 720, 390, 320, 1440]:
        resize(width)
        columns('.arm-inputs', 1 if width <= 720 else 3)
        assert dialog.evaluate('e => e.scrollWidth <= e.clientWidth'), width
        preview = dialog.locator('.editor > .preview')
        expect(preview).to_have_css('position', 'sticky' if width == 1440 else 'static')
        if width == 320:
            audit.check('三组实验编辑器 · 320px')
    dialog.evaluate('el => { el.scrollTop = el.scrollHeight }')
    expect(preview.get_by_role('heading', name='测试玩家')).to_be_in_viewport(ratio=1)
    dialog.evaluate('el => { el.scrollTop = 0 }')
    audit.check('三组实验编辑器')
    step('特征与算法')
    mode = dialog.get_by_label('历史学习方式', exact=True)
    mode.select_option('recent')
    step('基本信息')
    uplift = dialog.get_by_label('Uplift 增量建模', exact=True)
    uplift.check()
    step('特征与算法')
    expect(mode).to_have_count(0)
    button('关闭冲突设置').click()
    expect(button('关闭冲突设置')).to_have_count(0)
    expect(button('单人试算')).to_be_enabled()
    audit.check('Uplift 独立训练')
    step('基本信息')
    uplift.uncheck()
    step('特征与算法')
    expect(mode).to_have_value('cumulative')
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    assert not errors, errors
    audit.verify()
    print('PASS: design tokens, breakpoints, controls, dialogs, Uplift settings')
    browser.close()
