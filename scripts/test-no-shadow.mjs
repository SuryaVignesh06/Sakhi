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
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const pane = document.querySelector('.siri-pill-pane');
    pane.style.boxShadow = 'none';
    pane.style.filter = 'none';
  });
  const pane = await page.$('.siri-pill-pane');
  await pane.screenshot({ path: 'test_no_shadow.png', omitBackground: true });
  console.log('Saved test_no_shadow.png');
  await browser.close();
}
main();
