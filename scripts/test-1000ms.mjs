import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    document.body.style.backgroundColor = 'transparent';
    document.documentElement.style.backgroundColor = 'transparent';
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(1000);
  const target = await page.$('#island-shell');
  await target.screenshot({ path: 'test_at_1000ms.png', omitBackground: true });
  console.log('Saved test_at_1000ms.png');
  await browser.close();
}
main();
