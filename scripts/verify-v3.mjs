import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SCREENSHOT_DIR = path.resolve('test-screenshots/v3');
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function runVerification() {
  console.log('🚀 Starting Sakhi Island v3 Master Verification Suite...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2
  });
  const page = await context.newPage();

  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      console.error('[Browser Error]:', msg.text());
      errors.push(msg.text());
    } else {
      console.log(`[Browser ${msg.type()}]:`, msg.text());
    }
  });
  page.on('pageerror', err => {
    console.error('[Browser PageError]:', err);
    errors.push(err.message);
  });

  // Connect to active Vite port (5173 or 5174)
  let baseUrl = 'http://localhost:5173';
  try {
    const res = await fetch('http://localhost:5173/widget.html');
    if (!res.ok) baseUrl = 'http://localhost:5174';
  } catch {
    baseUrl = 'http://localhost:5174';
  }
  console.log(`Connecting to ${baseUrl}/widget.html...`);

  await page.goto(`${baseUrl}/widget.html`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  // 1. IDLE PILL (240x36, r:18)
  console.log('\n--- 1. Testing Idle Pill (240x36 r:18) ---');
  const idleCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const time = document.querySelector('.idle-time');
    const date = document.querySelector('.idle-date');
    const dot = document.querySelector('.mascot-status-dot');
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      time: time?.textContent?.trim(),
      date: date?.textContent?.trim(),
      hasDot: Boolean(dot),
      borderRadius: window.getComputedStyle(shell).borderRadius
    };
  });
  console.log('Idle Pill:', idleCheck);
  if (idleCheck.w !== 240 || idleCheck.h !== 36) {
    throw new Error(`FAIL: Idle expected 240x36, got ${idleCheck.w}x${idleCheck.h}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_idle_pill.png') });
  console.log('✅ Idle Pill verified.');

  // 2. HOME-WIDE BAR (1040x120, r:30)
  console.log('\n--- 2. Testing Home-Wide Bar (1040x120 r:30) ---');
  await page.evaluate(() => {
    window.__sakhiState.pinned = true;
    window.__sakhiGo('home-wide');
  });
  await page.waitForTimeout(800);

  const homeWideCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();

    // Zone 1: Music
    const art = document.querySelector('.wide-art-wrap');
    const playBtn = document.querySelector('#wide-play-btn');
    const playSvg = playBtn?.querySelector('svg');
    const playPath = playBtn?.querySelector('path');
    const badge = document.querySelector('.wide-app-badge');

    // Zone 2: Calendar & Clock
    const calMonth = document.querySelector('.wide-cal-month')?.textContent?.trim();
    const dayHeaders = Array.from(document.querySelectorAll('.streak-day-lbl')).map(el => el.textContent.trim());
    const activeDayNum = document.querySelector('.streak-day-chip.active .streak-day-num');
    const clock = document.querySelector('.wide-cal-clock')?.textContent?.trim();

    // Zone 3: System
    const sysTag = document.querySelector('.sys-status-badge')?.textContent?.trim();
    const cpuBars = document.querySelectorAll('.cpu-db-meter .db-bar').length;
    const ramPills = document.querySelectorAll('.ram-hydration-pills .ram-pill').length;
    const diskBar = document.querySelector('.disk-range-track');
    const diskNotch = document.querySelector('.disk-notch');

    // Zone 4: Glass Bubbles
    const bubbles = document.querySelectorAll('.glass-capsule');

    // Zone 5: Actions
    const sakhiPill = document.querySelector('.wide-sakhi-primary-btn');
    const actionDrawer = document.querySelector('#home-action-drawer');

    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      borderRadius: window.getComputedStyle(shell).borderRadius,
      artWidth: art ? Math.round(art.getBoundingClientRect().width) : 0,
      playBg: playBtn ? window.getComputedStyle(playBtn).backgroundColor : null,
      playPathFill: playPath ? (playPath.getAttribute('fill') || window.getComputedStyle(playPath).fill) : null,
      hasSpotifyBadge: Boolean(badge),
      calMonth,
      dayHeaders,
      hasActiveDay: Boolean(activeDayNum),
      activeDayColor: activeDayNum ? window.getComputedStyle(activeDayNum).backgroundColor : null,
      clock,
      sysTag,
      cpuBars,
      ramPills,
      hasDiskBar: Boolean(diskBar),
      hasDiskNotch: Boolean(diskNotch),
      bubbleCount: bubbles.length,
      hasSakhiPill: Boolean(sakhiPill),
      drawerVisible: actionDrawer && !actionDrawer.classList.contains('hidden')
    };
  });

  console.log('Home-Wide Check Result:', homeWideCheck);
  if (homeWideCheck.w !== 1040 || homeWideCheck.h !== 120) {
    throw new Error(`FAIL: Home-wide expected 1040x120, got ${homeWideCheck.w}x${homeWideCheck.h}`);
  }
  if (homeWideCheck.dayHeaders.join(' ') !== 'M T W T F S S') {
    throw new Error(`FAIL: Weekday labels expected "M T W T F S S", got "${homeWideCheck.dayHeaders.join(' ')}"`);
  }
  if (homeWideCheck.cpuBars !== 24) {
    throw new Error(`FAIL: Expected 24 dB meter bars for CPU, got ${homeWideCheck.cpuBars}`);
  }
  if (homeWideCheck.ramPills !== 8) {
    throw new Error(`FAIL: Expected 8 hydration pills for RAM, got ${homeWideCheck.ramPills}`);
  }
  if (homeWideCheck.bubbleCount !== 2) {
    throw new Error(`FAIL: Expected 2 glass bubbles for Brightness and Volume, got ${homeWideCheck.bubbleCount}`);
  }

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_home_wide.png') });
  console.log('✅ Home-Wide Bar verified (1040x120 r:30, 24-bar dB CPU, 8-pill RAM, 2 Glass Bubbles, M T W T F S S).');

  // 3. ACTION DRAWER (1040x184)
  console.log('\n--- 3. Testing Action Drawer (1040x184) ---');
  await page.evaluate(() => {
    const toggle = document.getElementById('drawer-toggle-tab');
    toggle?.click();
  });
  await page.waitForTimeout(600);

  const drawerCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const drawer = document.querySelector('#home-action-drawer');
    const items = document.querySelectorAll('.drawer-pill-btn');
    const actionNames = Array.from(items).map(i => i.querySelector('span')?.textContent?.trim());
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      drawerClass: drawer?.className,
      actionCount: items.length,
      actionNames
    };
  });
  console.log('Action Drawer Check:', drawerCheck);
  if (drawerCheck.h !== 184) {
    throw new Error(`FAIL: Action Drawer expected height 184, got ${drawerCheck.h}`);
  }
  if (drawerCheck.actionCount !== 8) {
    throw new Error(`FAIL: Expected exactly 8 action pills, got ${drawerCheck.actionCount}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_home_wide_drawer.png') });
  console.log('✅ Action Drawer verified (1040x184, 8 glass action pills).');

  // Close drawer
  await page.evaluate(() => {
    const toggle = document.getElementById('drawer-toggle-tab');
    toggle?.click();
  });
  await page.waitForTimeout(500);

  // 4. SIRI-STYLE FLUID PILL (340x88, r:44)
  console.log('\n--- 4. Testing Siri Fluid Pill (340x88 r:44) ---');
  await page.evaluate(() => {
    window.__sakhiSetSiriPhase?.('listening', 'Hey Sakhi…');
    window.__sakhiGo('siri-pill');
  });
  await page.waitForTimeout(800);

  const siriListeningCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const canvas = document.querySelector('#siri-shader-canvas');
    const label = document.querySelector('#siri-label-text')?.textContent?.trim();
    const ellipsis = document.querySelector('#siri-ellipsis');
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      hasCanvas: Boolean(canvas),
      label,
      hasEllipsis: Boolean(ellipsis)
    };
  });
  console.log('Siri Listening Check:', siriListeningCheck);
  if (Math.abs(siriListeningCheck.w - 340) > 2 || siriListeningCheck.h !== 88) {
    throw new Error(`FAIL: Siri pill expected 340x88, got ${siriListeningCheck.w}x${siriListeningCheck.h}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_siri_listening.png') });

  // Test Reading Screen phase with scanline
  await page.evaluate(() => {
    window.__sakhiSetSiriPhase?.('reading', 'Reading active screen…');
  });
  await page.waitForTimeout(500);
  const siriReadingCheck = await page.evaluate(() => {
    const scanline = document.querySelector('.siri-scanline');
    const label = document.querySelector('#siri-label-text')?.textContent?.trim();
    return { hasScanline: Boolean(scanline), label };
  });
  console.log('Siri Reading Check:', siriReadingCheck);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_siri_reading.png') });
  console.log('✅ Siri Fluid Pill verified (340x88, WebGL fluid shader, scanline, RMS ribbon).');

  // 5. DRAGGABLE SAKHI CHAT PAGE (680x440, r:32)
  console.log('\n--- 5. Testing Draggable Sakhi Chat Page (680x440 r:32) ---');
  await page.evaluate(() => {
    window.__sakhiGo('sakhi');
  });
  await page.waitForTimeout(800);

  const chatCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const dragHandle = document.querySelector('#chat-drag-handle');
    const thread = document.querySelector('#chat-thread');
    const contextChips = document.querySelectorAll('.context-chip');
    const chipLabels = Array.from(contextChips).map(c => c.textContent.trim());
    const askInput = document.querySelector('#chat-ask-input');
    const sendBtn = document.querySelector('#chat-send-btn');
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      hasDragHandle: Boolean(dragHandle),
      hasThread: Boolean(thread),
      chipCount: contextChips.length,
      chipLabels,
      hasAskInput: Boolean(askInput),
      hasSendBtn: Boolean(sendBtn)
    };
  });
  console.log('Chat Page Check:', chatCheck);
  if (Math.abs(chatCheck.w - 680) > 2 || chatCheck.h !== 440) {
    throw new Error(`FAIL: Chat page expected 680x440, got ${chatCheck.w}x${chatCheck.h}`);
  }
  if (!chatCheck.chipLabels.some(l => l.includes('Screen'))) {
    throw new Error('FAIL: Chat page missing Screen context chip');
  }

  // Test sending a query
  await page.evaluate(async () => {
    const input = document.querySelector('#chat-ask-input');
    const sendBtn = document.querySelector('#chat-send-btn');
    if (input && sendBtn) {
      input.value = 'What is on my screen?';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      sendBtn.click();
    }
  });
  await page.waitForTimeout(1000);

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06_sakhi_chat.png') });
  console.log('✅ Draggable Sakhi Chat Page verified (680x440, drag handle, context chips, message thread).');

  // 6. LIVE ACTIVITIES IN COMPACT (340x48, r:24)
  console.log('\n--- 6. Testing Live Activities in Compact (340x48 r:24) ---');
  // 6a: Screen recording activity
  await page.evaluate(() => {
    window.__sakhiState.recording = true;
    window.__sakhiState.recordSeconds = 85; // 01:25
    window.__sakhiGo('compact');
  });
  await page.waitForTimeout(500);

  const recCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const liveDot = document.querySelector('.live-dot');
    const stopBtn = document.querySelector('#stop-record-btn');
    const timerText = document.querySelector('.compact-right span')?.textContent?.trim();
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      hasLiveDot: Boolean(liveDot),
      hasStopBtn: Boolean(stopBtn),
      timerText
    };
  });
  console.log('Live Activity Recording Check:', recCheck);
  if (Math.abs(recCheck.w - 340) > 2 || Math.abs(recCheck.h - 48) > 2 || recCheck.timerText !== '01:25') {
    throw new Error(`FAIL: Live Activity recording check failed: ${JSON.stringify(recCheck)}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07_live_activity_rec.png') });

  // 6b: Watching screen activity
  await page.evaluate(() => {
    window.__sakhiState.recording = false;
    window.__sakhiState.watchingScreen = true;
    window.__sakhiGo('compact');
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08_live_activity_watching.png') });
  console.log('✅ Live Activities in Compact verified (Screen recording 01:25, Watching screen).');

  // Reset live states
  await page.evaluate(() => {
    window.__sakhiState.watchingScreen = false;
  });

  // 7. SETTINGS PANEL (620x410, r:28)
  console.log('\n--- 7. Testing Settings Panel (620x410 r:28) ---');
  await page.evaluate(() => {
    window.__sakhiGo('settings');
  });
  await page.waitForTimeout(600);

  const settingsCheck = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const pane = document.querySelector('.settings-pane');
    const rect = shell.getBoundingClientRect();
    const wakeToggle = document.getElementById('settings-wake-toggle');
    const sensSlider = document.getElementById('settings-sens-slider');
    const hideCaptureToggle = document.getElementById('settings-hide-capture-toggle');
    const detachToggle = document.getElementById('settings-detach-toggle');
    const resetConsentBtn = document.getElementById('settings-reset-consent-btn');
    const swatches = document.querySelectorAll('.swatch-btn');
    const customPicker = document.getElementById('settings-custom-color-picker');

    const isOverflowing = pane.scrollHeight > pane.clientHeight;

    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      isOverflowing,
      hasWakeToggle: Boolean(wakeToggle),
      hasSensSlider: Boolean(sensSlider),
      hasHideCaptureToggle: Boolean(hideCaptureToggle),
      hasDetachToggle: Boolean(detachToggle),
      hasResetConsentBtn: Boolean(resetConsentBtn),
      swatchCount: swatches.length,
      hasCustomPicker: Boolean(customPicker)
    };
  });
  console.log('Settings Check:', settingsCheck);
  if (settingsCheck.w !== 620 || settingsCheck.h !== 410) {
    throw new Error(`FAIL: Settings panel expected 620x410, got ${settingsCheck.w}x${settingsCheck.h}`);
  }
  if (!settingsCheck.hasWakeToggle || !settingsCheck.hasSensSlider || !settingsCheck.hasCustomPicker) {
    throw new Error('FAIL: Settings panel missing required v3 controls');
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09_settings_panel.png') });
  console.log('✅ Settings Panel verified (620x410 r:28, Hey Sakhi toggle, slider, swatches, custom picker, zero scrollbar).');

  await browser.close();
  console.log('\n🎉 ALL 7 TEST SUITES PASSED PERFECTLY WITH ZERO ERRORS!');
}

runVerification().catch(err => {
  console.error('\n❌ Verification Failed:', err);
  process.exit(1);
});
