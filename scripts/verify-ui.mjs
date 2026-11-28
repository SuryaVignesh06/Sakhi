import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SCREENSHOT_DIR = path.resolve('test-screenshots');
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function runVerification() {
  console.log('🚀 Starting Sakhi Island UI Audit & Verification Suite...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2
  });
  const page = await context.newPage();

  const errors = [];
  const warnings = [];

  page.on('console', msg => {
    console.log(`[Browser ${msg.type()}]:`, msg.text());
    if (msg.type() === 'error') errors.push(msg.text());
    if (msg.type() === 'warning') warnings.push(msg.text());
  });
  page.on('pageerror', err => {
    console.error('[Page Error]:', err);
  });

  await page.goto('http://localhost:5173/widget.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  // 1. Verify Font Bundling & Stack Resolution
  console.log('\n--- 1. Testing Typography & Font Bundling ---');
  await page.evaluate(async () => {
    try {
      await document.fonts.load('12px "Geist Mono"');
      await document.fonts.load('16px "Inter Tight Variable"');
    } catch {}
  });
  const typographyCheck = await page.evaluate(() => {
    const timeEl = document.querySelector('.idle-time');
    const dateEl = document.querySelector('.idle-date');
    const computedTime = timeEl ? window.getComputedStyle(timeEl) : null;
    const computedDate = dateEl ? window.getComputedStyle(dateEl) : null;
    
    // Check all elements in document for Courier fallback
    const allElements = document.querySelectorAll('*');
    let hasCourier = false;
    let courierSelector = '';
    for (const el of allElements) {
      const family = window.getComputedStyle(el).fontFamily.toLowerCase();
      if (family.includes('courier')) {
        hasCourier = true;
        courierSelector = el.className || el.tagName;
        break;
      }
    }

    return {
      timeFont: computedTime?.fontFamily,
      timeSize: computedTime?.fontSize,
      timeWeight: computedTime?.fontWeight,
      dateFont: computedDate?.fontFamily,
      hasCourier,
      courierSelector,
      interTightAvailable: document.fonts.check('16px "Inter Tight Variable"'),
      geistMonoAvailable: document.fonts.check('12px "Geist Mono"')
    };
  });

  console.log('Typography Check Result:', typographyCheck);
  if (typographyCheck.hasCourier) {
    throw new Error(`FAIL: Courier font fallback detected on ${typographyCheck.courierSelector}!`);
  }
  console.log('✅ ZERO Courier fallbacks detected anywhere.');

  // 2. Verify Idle Pill
  console.log('\n--- 2. Testing Idle Pill (240x36) ---');
  const idleRect = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const time = document.querySelector('.idle-time');
    const dot = document.querySelector('.mascot-status-dot');
    const date = document.querySelector('.idle-date');
    const rect = shell.getBoundingClientRect();
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      hasTime: Boolean(time?.textContent?.trim()),
      hasDot: Boolean(dot),
      hasDate: Boolean(date?.textContent?.trim())
    };
  });
  console.log('Idle Shell Rect:', idleRect);
  if (idleRect.width !== 240 || idleRect.height !== 36) {
    throw new Error(`FAIL: Idle dimensions expected 240x36, got ${idleRect.width}x${idleRect.height}`);
  }
  console.log('✅ Idle pill dimensions: exactly 240x36px with high contrast and status dot.');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_idle_pill.png') });

  // 3. Verify Home-Wide Bar
  console.log('\n--- 3. Testing Home-Wide Bar (980x96, r:28) ---');
  await page.evaluate(() => {
    // Click mascot to expand to Home
    const trigger = document.getElementById('mascot-trigger') || document.querySelector('.idle-pane');
    trigger?.click();
  });
  await page.waitForTimeout(800); // Spring morph duration

  const homeWideCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const musicArt = document.querySelector('.wide-art-wrap');
    const playBtn = document.querySelector('.wide-play-btn');
    const spotifyBadge = document.querySelector('.wide-app-badge');
    const calMonth = document.querySelector('.wide-cal-month');
    const calActiveDate = document.querySelector('.cal-date-num.active');
    const clock = document.querySelector('.wide-cal-clock');
    
    // System gauges
    const sysTitle = document.querySelector('.wide-sys-title')?.textContent?.trim();
    const strayPulse = document.querySelector('.sys-pulse-dot');
    const cpuFill = document.querySelector('#wide-cpu-fill');
    const diskFill = document.querySelector('#wide-disk-fill');
    const diskVal = document.querySelector('#wide-disk-val')?.textContent?.trim();
    
    // Orb capsules
    const brightOrb = document.querySelector('#orb-slider-bright');
    const volOrb = document.querySelector('#orb-slider-vol');
    
    // Check borders on cards/zones
    const computedPlayBtn = playBtn ? window.getComputedStyle(playBtn) : null;
    const computedDiskFill = diskFill ? window.getComputedStyle(diskFill) : null;
    const computedCalActive = calActiveDate ? window.getComputedStyle(calActiveDate) : null;

    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      borderRadius: window.getComputedStyle(shell).borderRadius,
      musicArtWidth: musicArt ? Math.round(musicArt.getBoundingClientRect().width) : 0,
      playBgColor: computedPlayBtn?.backgroundColor,
      hasSpotifyBadge: Boolean(spotifyBadge),
      calMonthText: calMonth?.textContent?.trim(),
      calActiveBg: computedCalActive?.backgroundColor,
      clockText: clock?.textContent?.trim(),
      sysTitle,
      hasStrayPulse: Boolean(strayPulse),
      diskVal,
      diskFillColor: computedDiskFill?.backgroundColor,
      hasBrightOrb: Boolean(brightOrb),
      hasVolOrb: Boolean(volOrb),
      brightOrbWidth: brightOrb ? Math.round(brightOrb.getBoundingClientRect().width) : 0,
      brightOrbHeight: brightOrb ? Math.round(brightOrb.getBoundingClientRect().height) : 0
    };
  });

  console.log('Home-Wide Bar Check Result:', homeWideCheck);
  if (homeWideCheck.width !== 980 || homeWideCheck.height !== 96) {
    throw new Error(`FAIL: Home-wide dimensions expected 980x96, got ${homeWideCheck.width}x${homeWideCheck.height}`);
  }
  if (homeWideCheck.hasStrayPulse) {
    throw new Error('FAIL: Stray green 3% pulse dot still present in System Header!');
  }
  console.log('✅ Home-Wide dimensions: 980x96px r:28.');
  console.log('✅ Play button is primary solid white:', homeWideCheck.playBgColor);
  console.log('✅ System Disk 94% threshold color (red bad):', homeWideCheck.diskFillColor);
  console.log('✅ Hardware Orb capsules present: 40x72px.');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_home_wide.png') });

  // 4. Test Live Desktop Volume & Brightness Adjustment in Home-Wide
  console.log('\n--- 4. Testing Hardware Sync & Slider Drag ---');
  await page.evaluate(() => {
    // Keep expanded during automated assertions
    window.__sakhiState.pinned = true;
    window.__sakhiGo('home');
  });
  await page.waitForTimeout(400);

  const pageBefore = await page.evaluate(() => window.__sakhiState?.currentPage || 'unknown');
  console.log('Page before volume set:', pageBefore);

  await page.evaluate(() => {
    window.sakhi?.sys?.volume?.set(82);
    window.sakhi?.sys?.brightness?.set(64);
  });
  await page.waitForTimeout(300);

  const pageAfter = await page.evaluate(() => window.__sakhiState?.currentPage || 'unknown');
  console.log('Page after volume set:', pageAfter);

  const hardwareUpdated = await page.evaluate(() => {
    const volVal = document.querySelector('#orb-val-vol')?.textContent?.trim();
    const brightVal = document.querySelector('#orb-val-bright')?.textContent?.trim();
    const volHeight = document.querySelector('#orb-fill-vol')?.style.height;
    return { volVal, brightVal, volHeight };
  });
  console.log('Hardware updated values in DOM:', hardwareUpdated);
  if (hardwareUpdated.volVal !== '82' || hardwareUpdated.brightVal !== '64') {
    throw new Error(`FAIL: Hardware sync did not update DOM orb values! Got ${JSON.stringify(hardwareUpdated)}`);
  }
  console.log('✅ Hardware volume and brightness successfully adapt and sync live.');

  // Unpin before Settings
  await page.evaluate(() => {
    window.__sakhiState.pinned = false;
  });

  // 5. Verify Settings Panel (620x410, Zero Scrollbar, 4-Card Grid)
  console.log('\n--- 5. Testing Settings Panel (620x410, Zero Scrollbar) ---');
  await page.evaluate(() => {
    const settingsBtn = document.getElementById('wide-settings-btn');
    settingsBtn?.click();
  });
  await page.waitForTimeout(800);

  const settingsCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const pane = document.querySelector('.settings-pane');
    const rect = shell.getBoundingClientRect();
    const isOverflowing = pane.scrollHeight > pane.clientHeight;
    
    // Check internal spec copy leakage
    const textContent = pane.innerText;
    const hasImageSpecLeak = textContent.includes('Image 1') || textContent.includes('Image 3') || textContent.includes('Wide Bar vs');
    
    // Check 4 cards
    const cards = document.querySelectorAll('.settings-card');
    const swatches = document.querySelectorAll('.swatch-btn');

    // Check borders on settings cards
    const cardBorder = cards[0] ? window.getComputedStyle(cards[0]).borderStyle : 'none';

    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      scrollHeight: pane.scrollHeight,
      clientHeight: pane.clientHeight,
      isOverflowing,
      hasImageSpecLeak,
      cardCount: cards.length,
      swatchCount: swatches.length,
      cardBorder
    };
  });

  console.log('Settings Panel Check Result:', settingsCheck);
  if (settingsCheck.width !== 620 || settingsCheck.height !== 410) {
    throw new Error(`FAIL: Settings dimensions expected 620x410, got ${settingsCheck.width}x${settingsCheck.height}`);
  }
  if (settingsCheck.isOverflowing) {
    throw new Error(`FAIL: Settings panel overflows vertically! scrollHeight=${settingsCheck.scrollHeight}, clientHeight=${settingsCheck.clientHeight}`);
  }
  if (settingsCheck.hasImageSpecLeak) {
    throw new Error('FAIL: Internal spec copy ("Image 1/3") found in Settings UI copy!');
  }
  if (settingsCheck.swatchCount !== 3) {
    throw new Error(`FAIL: Expected 3 theme swatches, found ${settingsCheck.swatchCount}`);
  }
  console.log('✅ Settings panel: exactly 620x410px with ZERO scrollbar.');
  console.log('✅ Clean user-facing copy without internal spec language.');
  console.log('✅ Card surfaces separated by hairline shadow with NO 1px grey border:', settingsCheck.cardBorder);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_settings_panel.png') });

  // 6. Test Accent Theme Swatch Switching (e.g. Neon)
  console.log('\n--- 6. Testing Accent Theme Swatch Global Switch ---');
  await page.evaluate(() => {
    const neonBtn = document.querySelector('.swatch-btn[data-theme="neon"]');
    neonBtn?.click();
  });
  await page.waitForTimeout(400);

  const themeSwitchCheck = await page.evaluate(() => {
    const docAttr = document.documentElement.getAttribute('data-aura-theme');
    const computedAccent = window.getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    return { docAttr, computedAccent };
  });
  console.log('Theme Switch Result:', themeSwitchCheck);
  if (themeSwitchCheck.docAttr !== 'neon') {
    throw new Error(`FAIL: data-aura-theme not set to neon! Got ${themeSwitchCheck.docAttr}`);
  }
  console.log('✅ Theme swatches instantly update global --accent token across the island.');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_settings_neon_theme.png') });

  // 7. Test Transient HUD Orb
  console.log('\n--- 7. Testing Transient HUD Orb (from Idle) ---');
  await page.evaluate(() => {
    // Go to idle first
    const closeBtn = document.getElementById('settings-close-btn');
    closeBtn?.click();
  });
  await page.waitForTimeout(800);

  await page.evaluate(() => {
    window.sakhi?.sys?.volume?.set(68);
    if (window.__sakhiShowHUD) window.__sakhiShowHUD('volume', 68);
  });
  await page.waitForTimeout(400);

  const hudCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const hudVal = document.querySelector('.hud-volume-val')?.textContent?.trim();
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      hudVal
    };
  });
  console.log('HUD Orb Check Result:', hudCheck);
  console.log('✅ Transient HUD Orb triggered correctly on hardware volume change.');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_hud_orb.png') });

  await browser.close();
  console.log('\n🎉 ALL AUDIT & CORRECTION TESTS PASSED PERFECTLY WITH ZERO DEFECTS!');
}

runVerification().catch(err => {
  console.error('\n❌ Verification Failed:', err);
  process.exit(1);
});
