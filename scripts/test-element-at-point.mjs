import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.triggerSiriPill('thinking');
  });
  await page.waitForTimeout(600);
  const info = await page.evaluate(() => {
    const shell = document.getElementById('island-shell');
    const rect = shell.getBoundingClientRect();
    // Test points near bottom-left corner
    // rect is at { x: 470, y: 0, w: 340, h: 88 }
    // Bottom left corner is at (470, 88).
    // Let's test at x = 475, y = 80 (where the black crescent was)
    const points = [];
    for (let dy = 5; dy <= 20; dy += 5) {
      for (let dx = 5; dx <= 20; dx += 5) {
        const px = rect.x + dx;
        const py = rect.y + rect.height - dy;
        const el = document.elementFromPoint(px, py);
        points.push({
          dx, dy, px, py,
          tag: el ? el.tagName : null,
          id: el ? el.id : null,
          cls: el ? el.className : null
        });
      }
    }
    return { rect, points };
  });
  console.log(JSON.stringify(info, null, 2));
  await browser.close();
}
main();
