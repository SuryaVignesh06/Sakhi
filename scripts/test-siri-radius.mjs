import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(600);
  const res = await page.evaluate(() => {
    const s = window.getComputedStyle(document.getElementById('island-shell'));
    const c = window.getComputedStyle(document.getElementById('shell-content'));
    const p = window.getComputedStyle(document.getElementById('siri-pill'));
    const b = window.getComputedStyle(document.querySelector('.siri-pill-pane'), '::before');
    return {
      shell: { br: s.borderRadius, bbl: s.borderBottomLeftRadius, bbr: s.borderBottomRightRadius },
      content: { br: c.borderRadius, bbl: c.borderBottomLeftRadius, bbr: c.borderBottomRightRadius },
      pane: { br: p.borderRadius, bbl: p.borderBottomLeftRadius, bbr: p.borderBottomRightRadius },
      before: { br: b.borderRadius, bbl: b.borderBottomLeftRadius, bbr: b.borderBottomRightRadius }
    };
  });
  console.log(JSON.stringify(res, null, 2));
  await browser.close();
}
main();
