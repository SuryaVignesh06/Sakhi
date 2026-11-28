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
  // Check which element has the black background
  const data = await page.evaluate(() => {
    const pane = document.getElementById('siri-pill');
    const cs = window.getComputedStyle(pane);
    // Let's set pane background to magenta
    pane.style.background = 'magenta';
    return {
      paneBg: cs.background,
      paneWidth: pane.offsetWidth,
      paneHeight: pane.offsetHeight
    };
  });
  const pane = await page.$('.siri-pill-pane');
  await pane.screenshot({ path: 'test_magenta.png', omitBackground: true });
  console.log('Saved test_magenta.png', data);
  await browser.close();
}
main();
