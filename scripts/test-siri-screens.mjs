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
  const shell = await page.$('#island-shell');
  await shell.screenshot({ path: 'test_shell.png', omitBackground: true });
  const pane = await page.$('.siri-pill-pane');
  await pane.screenshot({ path: 'test_pane.png', omitBackground: true });
  console.log('Saved test_shell.png and test_pane.png');
  await browser.close();
}
main();
