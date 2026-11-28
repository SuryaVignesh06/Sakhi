// scripts/capture-v4-screens.mjs
import { chromium } from 'playwright';
import path from 'path';

const ARTIFACT_DIR = 'C:/Users/surya/.gemini/antigravity/brain/22f93674-8869-489d-923e-2359e3b9e2b2';

async function capture() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2
  });
  const page = await context.newPage();

  await page.goto('http://localhost:5174/widget.html', { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    document.body.style.backgroundColor = '#16171a';
  });

  // 1. Idle Pill
  await page.evaluate(() => window.__sakhiGo('idle'));
  await page.waitForTimeout(600);
  const shell = await page.$('.shell');
  if (shell) {
    await shell.screenshot({ path: path.join(ARTIFACT_DIR, 'v4_01_idle_pill.png') });
  }

  // 2. Home-Wide Bar
  await page.evaluate(() => window.__sakhiGo('home-wide'));
  await page.waitForTimeout(600);
  if (shell) {
    await shell.screenshot({ path: path.join(ARTIFACT_DIR, 'v4_02_home_wide.png') });
  }

  // 3. Mini-Music
  await page.evaluate(() => window.__sakhiGo('mini-music'));
  await page.waitForTimeout(600);
  if (shell) {
    await shell.screenshot({ path: path.join(ARTIFACT_DIR, 'v4_03_mini_music.png') });
  }

  // 4. Compact Sakhi Chat
  await page.evaluate(() => window.__sakhiGo('sakhi'));
  await page.waitForTimeout(600);
  if (shell) {
    await shell.screenshot({ path: path.join(ARTIFACT_DIR, 'v4_04_compact_chat.png') });
  }

  // 5. Hardware HUD Orb
  await page.evaluate(() => {
    window.__sakhiGo('home-wide');
    window.__sakhiTest.sys.setVolume(55, false);
  });
  await page.waitForTimeout(300);
  if (shell) {
    await shell.screenshot({ path: path.join(ARTIFACT_DIR, 'v4_05_home_wide_synced.png') });
  }

  await browser.close();
  console.log('Screenshots saved to artifacts directory.');
}

capture().catch(err => {
  console.error(err);
  process.exit(1);
});
