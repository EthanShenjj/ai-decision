"""Read-only snapshot of the unlaunched local V4.4 round and the fixed 1772 reference window."""

import os
from pathlib import Path
from datetime import datetime
import json

folder = Path(".data/v440-1772/acceptance")
folder.mkdir(parents=True, exist_ok=True)
token = os.environ.pop('ADMIN_TOKEN')
assert token and (folder / 'reference.log').is_file()
from playwright.sync_api import sync_playwright

base = 'http://127.0.0.1:3340'
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport=dict(width=1440, height=960))
    page.route(
        "**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort()
    )
    errors = []
    page.on("pageerror", lambda e: errors.append(type(e).__name__))
    page.goto(base + "/#experiments", wait_until="networkidle")

    def button(name):
        return page.get_by_role("button", name=name, exact=True).first

    button("模拟数据").click()
    page.get_by_label("管理员令牌", exact=True).fill(token)
    button("进入联调环境").click()
    page.get_by_text("等待三组入组", exact=True).first.wait_for()
    content = page.locator("body").inner_text()
    assert (
        "FEEDBACK_TOKEN" in content
        and "HERMES_EXECUTION_MAP" in content
        and "本服务未开启回写" in content
    )
    panel = page.locator("section.exp-guard").filter(has_text="V4.4 · 商业增量效果中心").last
    assert 'AI 对人工策略' in panel.inner_text() and '离线策略评估' in content
    with page.expect_response(lambda r: '/preflight' in r.url, timeout=85000) as pre:
        panel.get_by_role('button', name='检查入组条件', exact=True).click()
    print(
        "Preflight",
        pre.value.status,
        pre.value.json().get('blocked'),
        pre.value.json().get('code'),
        flush=True,
    )
    assert (
        pre.value.ok
        and not pre.value.json()['intake']
        and '逐人策略' in pre.value.json()['blocked']
    )
    print('Flow scan', pre.value.json()['scanned'], pre.value.json()['matched'])
    (folder / 'hermes-draft.json').write_text(
        json.dumps(pre.value.json()['draft'], ensure_ascii=False, indent=2)
    )
    assert 'TA_CLI_FAILED' not in panel.inner_text()
    assert '智能冷启动 7.0' in panel.inner_text()
    assert '入组 0 人' in panel.inner_text() and '已发送 0 人' in panel.inner_text()
    panel.get_by_text('真实商业实验自动化执行 3.0',exact=True).click()
    with page.expect_response(lambda r: '/operate43' in r.url, timeout=100000) as check:
        button('核验渠道与版本').click()
    assert check.value.ok and not check.value.json()['enabled'] and not check.value.json()['active']
    assert check.value.json()['channels']['marketing'] >= 1
    panel.screenshot(path=folder / 'v440-check.png')
    print('V440 smart plan, no active receiver, no enrollment, no live estimates.', flush=True)
    with page.expect_response(
        lambda r: '/experiments/1772/replay' in r.url, timeout=190000
    ) as response:
        button("回放匿名样本").click()
    assert response.value.ok, (response.value.status,response.value.json().get('code'))
    result = response.value.json()
    assert result["confirmation"]["status"] == "blocked" and result["impact"]["conversions"] is None
    page.get_by_text("V4.4 回放", exact=False).first.wait_for()
    summary = page.locator("section.exp-guard").filter(has_text="匿名沉默用户回放（未触达）").first
    assert (
        result['learning']['stages']['protected'] == 1435
        and result['learning']['estimatedNetCents'] is None
    )
    assert result['journey43']['queued']==result['journey43']['duplicateBlocked']==2858
    assert sum(x['planned'] for x in result['slots42']) == 3171
    assert [x['hour'] for x in result['slots42']] == [9, 14, 20]
    assert '时段试排' in summary.inner_text()
    assert result['intelligence']['ifApproved']['probes'] == 6.75
    assert '6.75' in summary.inner_text() and '最多容纳 300' in summary.inner_text()
    summary.screenshot(path=folder / "1772-no-send.png")
    aggregate = {
        key: result[key]
        for key in [
            'adaptive41',
            'autopilot42',
            'journey43','sequence44',
            'slots42',
            'commercial',
            'businessPlan',
            'start',
            'end',
            'assigned',
            'ready',
            'hits',
            'baseline',
            'explore',
            'training',
            'payment',
            'arms',
            'impact',
            'confirmation',
            'noAction',
            'expected',
            'missingExecution',
            'learning',
            'supply',
            'capacity',
            'intelligence',
        ]
    }
    evidence = {
        'project': 1772,
        'source': 'TA historical aggregate plus simulated allocation, no intervention',
        'version': 'V4.4',
        'timezone': 'Asia/Shanghai',
        'checked': datetime.now().astimezone().isoformat(),
        'actualEnrollment': 0,
        'actualSent': 0,
        'replay': aggregate,
    }

    cli = json.loads(next(l for l in open(folder / 'reference.log') if l.startswith('{')))
    diffs = [k for k, v in aggregate.items() if v != cli[k]]
    print('Compared', len(aggregate), 'aggregates, diffs', diffs)
    assert not diffs
    (folder / "1772-no-send.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
    for width in (1440, 390):
        page.set_viewport_size(dict(width=width, height=900))
        assert page.locator("body").evaluate("(el) => el.scrollWidth <= window.innerWidth+1")
        content = page.locator("body").inner_text()
        assert "3,171" in content and "392.00" in content and "均无法估计" in content
    summary.screenshot(path=folder / "1772-mobile.png")
    assert not errors, errors
    print("TA 1772 V4.4 replay on desktop and mobile passed.")
    browser.close()
