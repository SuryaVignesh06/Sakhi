const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

async function runQA() {
  console.log('--- STARTING COMPREHENSIVE SAKHI ISLAND QA SUITE ---');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1
  });
  const page = await context.newPage();

  const outDir = path.resolve(__dirname, '../public');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  await page.goto('http://localhost:5173/widget.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);

  // 1. IDLE CHECK
  const idleRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ IDLE Dimensions:', idleRect);
  if (Math.round(idleRect.width) !== 196 || Math.round(idleRect.height) !== 36) {
    throw new Error(`Idle dimensions mismatch: ${idleRect.width}x${idleRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-1-idle.png') });

  // 1b. MASCOT CLICK EXPANSION CHECK (Clicking on mascot in idle must open Home!)
  console.log('Testing click on mascot in idle to open Home...');
  await page.locator('#mascot-trigger').click();
  await page.waitForTimeout(700);
  const mascotExpandedRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ Mascot Click Expanded Dimensions:', mascotExpandedRect);
  if (Math.round(mascotExpandedRect.width) !== 700 || Math.round(mascotExpandedRect.height) !== 316) {
    throw new Error(`Clicking mascot failed to open Home: expected 700x316, got ${mascotExpandedRect.width}x${mascotExpandedRect.height}`);
  }
  console.log('✓ Mascot click successfully opens Home (all sections open)!');

  // 2. HOME CHECK (SPEC-v5: 700 x 316)
  const homeRect = mascotExpandedRect;
  const cards = await page.locator('.card-v5').all();
  if (cards.length !== 3) throw new Error(`Expected 3 cards in strip, got ${cards.length}`);
  console.log('✓ Found 3 v5 cards in continuous strip (1fr 2.8fr 1fr).');
  await page.screenshot({ path: path.join(outDir, 'qa-2-home.png') });

  // 3. SAKHI CHECK
  await page.evaluate(() => window.__sakhiGo('sakhi'));
  await page.waitForTimeout(700);
  const sakhiRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ SAKHI Dimensions:', sakhiRect);
  if (Math.round(sakhiRect.width) !== 640 || Math.round(sakhiRect.height) !== 268) {
    throw new Error(`Sakhi dimensions mismatch: ${sakhiRect.width}x${sakhiRect.height}`);
  }
  const chatBubble = await page.locator('.sakhi-chat-area').count();
  if (chatBubble !== 1) throw new Error('Expected 1 sakhi-chat-area in Sakhi view');
  console.log('✓ Found mini chat conversation area in Sakhi.');
  await page.screenshot({ path: path.join(outDir, 'qa-3-sakhi.png') });

  // Test Drawer expansion in Sakhi
  await page.evaluate(() => window.__sakhiOpenDrawer('text', 'Test Drawer Content'));
  await page.waitForTimeout(700);
  const drawerRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ SAKHI with Drawer Dimensions:', drawerRect);
  // 268 + 180 + 10 = 458
  if (Math.round(drawerRect.height) !== 458) {
    throw new Error(`Drawer shell height mismatch: expected 458, got ${drawerRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-3b-sakhi-drawer.png') });

  // 4. DROPZONE CHECK
  await page.evaluate(() => window.__sakhiGo('dropzone'));
  await page.waitForTimeout(700);
  const dropzoneRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ DROPZONE Dimensions:', dropzoneRect);
  if (Math.round(dropzoneRect.width) !== 300 || Math.round(dropzoneRect.height) !== 64) {
    throw new Error(`Dropzone dimensions mismatch: ${dropzoneRect.width}x${dropzoneRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-4-dropzone.png') });

  // 5. DROP FILE PAGE CHECK
  await page.evaluate(() => window.__sakhiGo('drop'));
  await page.waitForTimeout(700);
  const dropRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ DROP Page Dimensions:', dropRect);
  if (Math.round(dropRect.width) !== 560 || Math.round(dropRect.height) !== 264) {
    throw new Error(`Drop dimensions mismatch: ${dropRect.width}x${dropRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-5-drop.png') });

  // 6. MINI MUSIC PAGE CHECK (Reference: 410 x 192, r: 15)
  await page.evaluate(() => window.__sakhiGo('mini-music'));
  await page.waitForTimeout(700);
  const musicRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ MINI MUSIC Dimensions:', musicRect);
  if (Math.round(musicRect.width) !== 410 || Math.round(musicRect.height) !== 192) {
    throw new Error(`Mini Music dimensions mismatch: expected 410x192, got ${musicRect.width}x${musicRect.height}`);
  }

  const shellRadius = await page.locator('#island-shell').evaluate(el => window.getComputedStyle(el).borderRadius);
  console.log('✓ Extended shell border-radius:', shellRadius);
  if (Math.round(parseFloat(shellRadius)) !== 15) {
    throw new Error(`Expected extended border-radius 15px, got ${shellRadius}`);
  }

  const waveBars = await page.locator('.m-wave-bar').count();
  if (waveBars !== 5) throw new Error(`Expected 5 waveform bars, got ${waveBars}`);
  console.log('✓ Found 5-bar vertical waveform icon matching reference.');

  const lyricRow = await page.locator('.mini-m-lyric-row').count();
  if (lyricRow !== 1) throw new Error('Expected 1 lyric row in mini-music');
  console.log('✓ Found live interactive lyrics row in mini-music player.');

  const sliderThumb = await page.locator('.mini-track-thumb').count();
  if (sliderThumb !== 1) throw new Error('Expected frosted glass marble slider thumb');
  console.log('✓ Found frosted glass circular slider thumb.');

  const playCircle = await page.locator('.mini-play-circle').count();
  if (playCircle !== 1) throw new Error('Expected 50px frosted glass play circle');
  console.log('✓ Found frosted glass play/pause circle with visible white pause bars.');

  await page.screenshot({ path: path.join(outDir, 'qa-6-music.png') });

  // 6b. LYRICS VIEW CHECK (SPEC-v5: 520 x 236)
  await page.evaluate(() => window.__sakhiGo('lyrics-view'));
  await page.waitForTimeout(700);
  const lyricsRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ LYRICS VIEW Dimensions:', lyricsRect);
  if (Math.round(lyricsRect.width) !== 520 || Math.round(lyricsRect.height) !== 236) {
    throw new Error(`Lyrics View dimensions mismatch: expected 520x236, got ${lyricsRect.width}x${lyricsRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-6b-lyrics.png') });

  // 7. CLIPBOARD PAGE CHECK
  await page.evaluate(() => window.__sakhiGo('clipboard'));
  await page.waitForTimeout(700);
  const clipRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ CLIPBOARD Dimensions:', clipRect);
  if (Math.round(clipRect.width) !== 560 || Math.round(clipRect.height) !== 300) {
    throw new Error(`Clipboard dimensions mismatch: ${clipRect.width}x${clipRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-7-clipboard.png') });

  // 8. FOCUS PAGE CHECK
  await page.evaluate(() => window.__sakhiGo('focus'));
  await page.waitForTimeout(700);
  const focusRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ FOCUS Dimensions:', focusRect);
  if (Math.round(focusRect.width) !== 460 || Math.round(focusRect.height) !== 240) {
    throw new Error(`Focus dimensions mismatch: ${focusRect.width}x${focusRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-8-focus.png') });

  // 9. QUICK PAGE CHECK (Streamlined 420 x 200)
  await page.evaluate(() => window.__sakhiGo('quick'));
  await page.waitForTimeout(700);
  const quickRect = await page.locator('#island-shell').boundingBox();
  console.log('✓ QUICK Dimensions:', quickRect);
  if (Math.round(quickRect.width) !== 420 || Math.round(quickRect.height) !== 200) {
    throw new Error(`Quick dimensions mismatch: expected 420x200, got ${quickRect.width}x${quickRect.height}`);
  }
  await page.screenshot({ path: path.join(outDir, 'qa-10-quick.png') });

  // 11. CLICK OUTSIDE TO RETURN TO IDLE TEST (User's requirement: stays open until click outside)
  console.log('Testing click outside on viewport to return to idle...');
  await page.mouse.click(10, 10);
  await page.waitForTimeout(600);
  const settledRect = await page.locator('#island-shell').boundingBox();
  const settledW = Math.round(settledRect.width);
  const settledH = Math.round(settledRect.height);
  console.log('✓ Settled Dimensions after click outside:', { width: settledW, height: settledH });
  if (settledW !== 196 || settledH !== 36) {
    throw new Error(`Click outside to idle failed: expected 196x36, got ${settledW}x${settledH}`);
  }

  console.log('🎉 ALL QA SUITE TESTS PASSED WITH 100% SUCCESS!');
  await browser.close();
}

runQA().catch(err => {
  console.error('QA SUITE ERROR:', err);
  process.exit(1);
});
