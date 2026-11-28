const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

async function verify() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1
  });
  const page = await context.newPage();

  console.log('Navigating to http://localhost:5173/widget.html ...');
  await page.goto('http://localhost:5173/widget.html', { waitUntil: 'networkidle' });

  // 1. Check Idle
  await page.waitForTimeout(500);
  const idleRect = await page.locator('#island-shell').boundingBox();
  console.log('Idle Shell Rect:', idleRect);

  const outDir = path.resolve(__dirname, '../public');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const idleScreenshotPath = path.join(outDir, 'screenshot-idle.png');
  await page.screenshot({ path: idleScreenshotPath, fullPage: false });
  console.log('Saved idle screenshot to:', idleScreenshotPath);

  // 2. Expand to Home
  console.log('Triggering Home page...');
  await page.evaluate(() => window.__sakhiGo('home'));
  await page.waitForTimeout(800); // wait for spring animation to finish

  const homeRect = await page.locator('#island-shell').boundingBox();
  console.log('Home Shell Rect:', homeRect);

  // Check cards
  const cards = await page.locator('.bento-card').all();
  console.log(`Found ${cards.length} bento cards.`);
  for (let i = 0; i < cards.length; i++) {
    const cardRect = await cards[i].boundingBox();
    console.log(`Card ${i + 1} Rect:`, cardRect);
  }

  // Check nav
  const nav = await page.locator('.nav').boundingBox();
  console.log('Nav Rect:', nav);
  const navButtons = await page.locator('.nav-btn').all();
  console.log(`Found ${navButtons.length} nav buttons (SPEC requires 8: 7 tabs + volume).`);

  const homeScreenshotPath = path.join(outDir, 'screenshot-home.png');
  await page.screenshot({ path: homeScreenshotPath, fullPage: false });
  console.log('Saved home screenshot to:', homeScreenshotPath);

  // 3. Test rapid hover in/out 30 times
  console.log('Testing rapid hover in/out 30 times...');
  for (let i = 0; i < 30; i++) {
    await page.evaluate(() => {
      const hz = document.getElementById('hotzone');
      hz.dispatchEvent(new MouseEvent('mouseenter'));
    });
    await page.waitForTimeout(20);
    await page.evaluate(() => {
      const hz = document.getElementById('hotzone');
      hz.dispatchEvent(new MouseEvent('mouseleave'));
    });
    await page.waitForTimeout(20);
  }
  
  // Wait 1000ms for 320ms close grace + 500ms spring physics morph to finish
  await page.waitForTimeout(1000);
  const finalShellRect = await page.locator('#island-shell').boundingBox();
  console.log('Shell Rect after 30 rapid hovers and settling:', finalShellRect);

  await browser.close();
}

verify().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
