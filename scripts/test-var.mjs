import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(800);
  const vars = await page.evaluate(() => {
    const s = document.getElementById('island-shell');
    return {
      inlineStyle: s.getAttribute('style'),
      varShell: s.style.getPropertyValue('--island-radius'),
      varDoc: document.documentElement.style.getPropertyValue('--island-radius'),
      compShellBBL: window.getComputedStyle(s).borderBottomLeftRadius
    };
  });
  console.log(JSON.stringify(vars, null, 2));
  await browser.close();
}
main();
