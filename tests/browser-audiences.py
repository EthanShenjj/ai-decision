"""Run against a fresh, isolated simulation server on port 3211."""
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1360, "height": 920})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("http://127.0.0.1:3211", wait_until="networkidle")

    def click(name):
        page.get_by_role("button", name=name, exact=True).first.click()

    for mode in ["智能流量分配", "个性化路径选择"]:
        click("决策调试")
        picker = page.locator("select.compact").first
        choice = picker.locator("option").filter(has_text="TA 分群 · " + mode).first
        picker.select_option(value=choice.get_attribute("value"))
        page.get_by_text("等待批次", exact=True).wait_for()
        click("预检 CSV")
        page.get_by_text("校验通过", exact=True).first.wait_for()
        assert page.get_by_text("校验通过", exact=True).count() == 10
        with page.expect_response(lambda r: "/decide/batch?" in r.url) as res:
            click("决策并模拟同步")
        sync = res.value.json()["sync"]
        assert sync["target"] == "simulation" and sync["status"] == "ready"
        assert sum(g["count"] for g in sync["groups"]) == 10 and sync["skipped"] == 0
        page.get_by_text("模拟完成", exact=True).wait_for()
        with page.expect_download() as saved:
            click("导出本轮特征")
        assert len(saved.value.path().read_text().splitlines()) == 11
        click("查看 Hermes 配置")
        page.get_by_text("Hermes 特征分流", exact=True).first.wait_for()
        for group in sync["groups"]:
            page.get_by_text(group["name"], exact=True).wait_for()
        for width in [1360, 820, 390]:
            page.set_viewport_size({"width": width, "height": 900})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        page.set_viewport_size({"width": 1360, "height": 920})
        print(mode, "OK")
    assert not errors, errors
    browser.close()
