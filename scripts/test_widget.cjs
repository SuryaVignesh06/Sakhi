const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

async function testWidget() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 }
  });
  const page = await context.newPage();

  console.log('Navigating to http://localhost:5173/widget.html...');
  await page.goto('http://localhost:5173/widget.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  const outDir = path.resolve('scratch_screenshots');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  // 1. Idle Pill
  await page.screenshot({ path: path.join(outDir, '01_idle_pill.png') });
  console.log('Saved 01_idle_pill.png');

  // 2. Click on island shell to open Home (Wide Bar)
  await page.click('#island-shell');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, '02_home_wide_bar.png') });
  console.log('Saved 02_home_wide_bar.png');

  // 3. Open Settings
  const settingsBtn = await page.$('#wide-settings-btn');
  if (settingsBtn) {
    await settingsBtn.click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(outDir, '03_settings_pane.png') });
    console.log('Saved 03_settings_pane.png');
  }

  // 4. Switch layout to Grid in Settings or via back to home
  const layoutGridBtn = await page.$('#layout-mode-pill button[data-val="grid"]');
  if (layoutGridBtn) {
    await layoutGridBtn.click();
    await page.waitForTimeout(300);
    await page.click('#settings-back-btn');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(outDir, '04_home_2x2_grid.png') });
    console.log('Saved 04_home_2x2_grid.png');
  }

  // 5. Open Music View
  const musicCard = await page.$('#grid-music-card');
  if (musicCard) {
    await musicCard.click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(outDir, '05_music_view.png') });
    console.log('Saved 05_music_view.png');
  }

  // 6. Test Back to Home from Music View
  const musicBackBtn = await page.$('#mini-music-back-btn');
  if (musicBackBtn) {
    await musicBackBtn.click();
    await page.waitForTimeout(600);
    console.log('Back button clicked from music player to home');
  }

  // 7. Click outside shell (on background) to verify collapse to idle
  await page.mouse.click(100, 500);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, '06_collapsed_to_idle.png') });
  console.log('Saved 06_collapsed_to_idle.png');

  await browser.close();
  console.log('All tests completed successfully!');
}

testWidget().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
