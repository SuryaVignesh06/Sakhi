import { chromium } from 'playwright';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://localhost:5174/widget.html');
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    window.__sakhiGo('home-wide');
  });
  await page.waitForTimeout(600);
  const shell = await page.$('#island-shell');
  await shell.screenshot({ path: 'test_home_wide_now.png' });
  console.log('Saved test_home_wide_now.png');
  await browser.close();
}
run();
