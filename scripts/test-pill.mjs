import { chromium } from 'playwright';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://localhost:5174/widget.html');
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(600);
  const pill = await page.$('#island-shell');
  await pill.screenshot({ path: 'test_siri_pill_shell.png', omitBackground: true });
  const wrapper = await page.$('#shell-wrapper');
  await wrapper.screenshot({ path: 'test_siri_pill_wrapper.png', omitBackground: true });
  console.log('Saved test screenshots');
  await browser.close();
}
run();
