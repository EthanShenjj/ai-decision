"""Shared checks for Chrome tests. Set AXE_CORE_PATH to a local axe.min.js to include WCAG scans."""
import json
import os
from pathlib import Path


class BrowserAudit:
    def __init__(self, page):
        self.page = page
        self.results = {}
        self.axe = os.environ.get('AXE_CORE_PATH')

    def check(self, name):
        # Wait for the resize observer to expose the keyboard stop on every wide region.
        self.page.wait_for_function("""() => [...document.querySelectorAll('.scroll,.ev-rapid-chart,.ev-months')]
            .every(el => !el.clientWidth || el.scrollWidth <= el.clientWidth || el.tabIndex === 0)""")
        assert self.page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
        if not self.axe:
            return
        if not self.page.evaluate('typeof window.axe !== "undefined"'):
            self.page.add_script_tag(path=self.axe)
        issues = self.page.evaluate("""async () => {
            const results = await axe.run(document, {
                runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}
            })
            return results.violations.map(v => ({rule:v.id, impact:v.impact,
                targets:v.nodes.map(n => n.target.join(' '))}))
        }""")
        self.results[name] = issues
        if issues:
            print(name, str(issues)[:350], flush=True)

    def verify(self):
        if self.results and os.environ.get('SNAPSHOTS'):
            path = Path(os.environ['SNAPSHOTS']) / 'audit.json'
            path.write_text(json.dumps(self.results, ensure_ascii=False, indent=2), encoding='utf-8')
        assert not any(self.results.values()), 'axe detected accessibility violations'
        if self.axe:
            print('axe scans passed:', len(self.results))
