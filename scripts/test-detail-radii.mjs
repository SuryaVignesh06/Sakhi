import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(600);
  const detail = await page.evaluate(() => {
    const s = document.getElementById('island-shell');
    const c = document.getElementById('shell-content');
    const p = document.getElementById('siri-pill');
    return {
      shell: {
        borderRadius: s.style.borderRadius,
        cssBorderRadius: window.getComputedStyle(s).borderRadius,
        cssBorderBottomLeft: window.getComputedStyle(s).borderBottomLeftRadius,
        cssBorderBottomRight: window.getComputedStyle(s).borderBottomRightRadius,
        cssBorderTopLeft: window.getComputedStyle(s).borderTopLeftRadius,
        cssBorderTopRight: window.getComputedStyle(s).borderTopRightRadius,
      },
      content: {
        borderRadius: c.style.borderRadius,
        cssBorderRadius: window.getComputedStyle(c).borderRadius,
        cssBorderBottomLeft: window.getComputedStyle(c).borderBottomLeftRadius,
      },
      pane: {
        borderRadius: p.style.borderRadius,
        cssBorderRadius: window.getComputedStyle(p).borderRadius,
        cssBorderBottomLeft: window.getComputedStyle(p).borderBottomLeftRadius,
      }
    };
  });
  console.log(JSON.stringify(detail, null, 2));
  await browser.close();
}
main();
