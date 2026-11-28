const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

async function testYouTube() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 }
  });
  const page = await context.newPage();

  await page.goto('http://localhost:5173/widget.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  // Trigger YouTube media session
  await page.evaluate(() => {
    window.sakhi?.media?.setMockTrack?.({
      title: 'Lofi Hip Hop Radio - Beats to Relax/Study to',
      artist: 'Lofi Girl',
      album: 'YouTube Live',
      source: 'YouTube',
      app: 'YouTube',
      duration: 3600,
      pos: 420,
      playing: true
    });
  });

  // Open home wide bar
  await page.click('#island-shell');
  await page.waitForTimeout(600);

  const outDir = path.resolve('scratch_screenshots');
  await page.screenshot({ path: path.join(outDir, '07_youtube_wide_bar.png') });
  console.log('Saved 07_youtube_wide_bar.png');

  // Open music player
  await page.click('#wide-music-trigger');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, '08_youtube_music_view.png') });
  console.log('Saved 08_youtube_music_view.png');

  await browser.close();
}

testYouTube().catch(err => {
  console.error(err);
  process.exit(1);
});
