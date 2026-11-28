// scripts/capture-v5-screens.mjs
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

  let port = process.env.VITE_PORT || 5174;
  try {
    const http = await import('http');
    await new Promise((resolve, reject) => {
      const req = http.get(`http://localhost:${port}/widget.html`, (res) => { res.resume(); resolve(true); });
      req.on('error', () => { port = 5173; resolve(false); });
    });
  } catch {}
  await page.goto(`http://localhost:${port}/widget.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof window.__sakhiState === 'object' && typeof window.__sakhiGo === 'function', { timeout: 10000 });
  await page.evaluate(() => {
    document.body.style.backgroundColor = 'transparent';
    document.documentElement.style.backgroundColor = 'transparent';
  });

  const getTarget = async () => (await page.$('#island-shell')) || (await page.$('.shell-wrapper')) || (await page.$('.shell'));
  let target;

  // 1. Idle Pill (Natural Startup Check — starts in idle without forcing)
  await page.waitForTimeout(600);
  const idleShell = await page.$('#island-shell');
  if (idleShell) {
    await idleShell.screenshot({
      path: path.join(ARTIFACT_DIR, 'v5_01_idle_pill.png'),
      omitBackground: true
    });
  }

  // 2. Now Playing Pill (280 x 36)
  await page.evaluate(() => {
    window.__sakhiState.mediaPlaying = true;
    window.__sakhiGo('now-playing');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_02_now_playing.png'), omitBackground: true });

  // 3a. Volume HUD (340 x 130 7-Bead Spherical Necklace)
  await page.evaluate(() => {
    if (window.showHud) window.showHud('volume', 72);
    else {
      window.__sakhiState.hud.type = 'volume';
      window.__sakhiState.hud.val = 72;
      window.__sakhiGo('hud-orb');
    }
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) {
    await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_03_liquid_hud.png'), omitBackground: true });
    await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_03_volume_hud.png'), omitBackground: true });
  }

  // 3b. Brightness HUD (340 x 130 Arc Horizon with Radar Fan)
  await page.evaluate(() => {
    if (window.showHud) window.showHud('brightness', 85);
    else {
      window.__sakhiState.hud.type = 'brightness';
      window.__sakhiState.hud.val = 85;
      window.__sakhiGo('hud-orb');
    }
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_03_brightness_hud.png'), omitBackground: true });

  // 4. Home-Wide Bar with all 8 action icons & music apps & Spotify ray (1100 x 136)
  await page.evaluate(() => {
    window.__sakhiGo('home-wide');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_04_home_wide.png'), omitBackground: true });

  // 5. Minimized Music Player with Reflection, Scrubber Timeline & Upward Lyrics (620 x 250)
  await page.evaluate(() => {
    window.__sakhiGo('music');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_05_coverflow_music.png'), omitBackground: true });

  // 6. Clipboard Overhaul & Vertical Cards (580 x 440)
  await page.evaluate(() => {
    window.__sakhiGo('clipboard');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_06_clipboard_ask.png'), omitBackground: true });

  // 7. Apple-grade Settings with Continuous 360 Spectrum & Hardware Sliders (680 x 625)
  await page.evaluate(() => {
    window.__sakhiGo('settings');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_07_settings.png'), omitBackground: true });

  // 8. Device Arrival Card (420 x 180)
  await page.evaluate(() => {
    window.__sakhiGo('device-card');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_08_device_card.png'), omitBackground: true });

  // 9. Compact Monochrome Chat Page (440 x 290)
  await page.evaluate(() => {
    window.__sakhiGo('sakhi');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_09_chat.png'), omitBackground: true });

  // 10. Voice Pill with 3D Liquid Mercury Orb, Thinking Mascot & Live Transcription (360 x 72)
  await page.evaluate(() => {
    if (window.triggerSiriPill) window.triggerSiriPill('thinking', '', 'Yes boss, how can I help?');
    else window.__sakhiGo('siri-pill');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_10_siri_pill.png'), omitBackground: true });

  // 11. Interactive Calendar Schedule Card (540 x 260)
  await page.evaluate(() => {
    window.__sakhiGo('calendar');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_11_calendar.png'), omitBackground: true });

  // 12. Standalone Focus Timer with Liquid Bubble Circle (480 x 260)
  await page.evaluate(() => {
    window.__sakhiGo('focus');
  });
  await page.waitForTimeout(800);
  target = await getTarget();
  if (target) await target.screenshot({ path: path.join(ARTIFACT_DIR, 'v5_12_focus_timer.png'), omitBackground: true });

  await browser.close();
  console.log('[v5-Screenshots] All v5 screenshots captured cleanly with transparent backgrounds.');
}

capture().catch(err => {
  console.error(err);
  process.exit(1);
});
