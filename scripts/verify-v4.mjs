import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SCREENSHOT_DIR = path.resolve('test-screenshots/v4');
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function runVerification() {
  console.log('🚀 Starting Sakhi Island v4 Consistency & Polish Verification Suite...');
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
    }
  });
  page.on('pageerror', err => {
    console.error('[Browser PageError]:', err);
    errors.push(err.message);
  });

  const baseUrl = 'http://localhost:5174';
  console.log(`Connecting to ${baseUrl}/widget.html...`);
  await page.goto(`${baseUrl}/widget.html`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  // 1. IDLE PILL (240 x 36, r:18)
  console.log('\n--- 1. Testing Idle Pill (240x36, r:18) ---');
  const idle = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const time = document.querySelector('.idle-time')?.textContent?.trim();
    const date = document.querySelector('.idle-date')?.textContent?.trim();
    const mascot = document.querySelector('.idle-mascot');
    const dot = document.querySelector('.mascot-status-dot');
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      time,
      date,
      hasMascot: Boolean(mascot),
      hasDot: Boolean(dot),
      fontFamily: window.getComputedStyle(document.querySelector('.idle-time')).fontFamily
    };
  });
  console.log('Idle Pill status:', idle);
  if (idle.w !== 240 || idle.h !== 36) {
    throw new Error(`FAIL: Idle expected 240x36, got ${idle.w}x${idle.h}`);
  }
  if (!idle.time || idle.time.startsWith(':')) {
    throw new Error(`FAIL: Idle time corrupted or clipped: "${idle.time}"`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_idle_pill.png') });
  console.log('✅ 1. Idle Pill verified.');

  // 2. HOME-WIDE BAR (1100 x 136, r:30)
  console.log('\n--- 2. Testing Home-Wide Bar (1100x136, r:30) ---');
  await page.evaluate(() => {
    window.__sakhiState.pinned = true;
    window.__sakhiGo('home-wide');
  });
  await page.waitForTimeout(700);

  const homeWide = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();

    // Zone 1: Music
    const playBtn = document.querySelector('#wide-play-btn');
    const playCircleBg = window.getComputedStyle(playBtn).backgroundColor;
    const playSvg = playBtn?.querySelector('svg');
    const playFill = window.getComputedStyle(playSvg).fill;

    // Zone 2: Centre (Row 1 + Row 2)
    const month = document.querySelector('.wide-month-title')?.textContent?.trim();
    const clock = document.querySelector('.wide-clock-digits')?.textContent?.trim();
    const dayChips = Array.from(document.querySelectorAll('.streak-day-chip .streak-day-lbl')).map(el => el.textContent.trim());
    const actionBtns = Array.from(document.querySelectorAll('.wide-centre-row-2 .wide-action-btn'));
    const actionNames = actionBtns.map(btn => btn.getAttribute('data-action'));

    // Zone 3: System
    const sysTitle = document.querySelector('.wide-sys-title')?.textContent?.trim();
    const sysBadge = document.querySelector('.sys-status-badge')?.textContent?.trim();
    const sysRows = Array.from(document.querySelectorAll('.sys-metric-row')).map(r => ({
      label: r.querySelector('.sys-meta-text')?.textContent?.trim(),
      val: r.querySelector('.sys-metric-val')?.textContent?.trim(),
      title: r.getAttribute('title')
    }));

    // Zone 4: Glass Bubbles
    const capsules = Array.from(document.querySelectorAll('.glass-capsule')).map(c => ({
      id: c.id,
      w: Math.round(c.getBoundingClientRect().width),
      h: Math.round(c.getBoundingClientRect().height),
      val: c.querySelector('.capsule-val')?.textContent?.trim()
    }));

    // Zone 5: Sakhi & Controls
    const sakhiBtn = document.querySelector('.wide-sakhi-primary-btn');
    const sakhiBtnStyle = window.getComputedStyle(sakhiBtn);
    const micBtn = document.querySelector('#wide-mic-btn');
    const settingsBtn = document.querySelector('#wide-settings-btn');

    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      playCircleBg,
      playFill,
      month,
      clock,
      dayChips,
      actionCount: actionBtns.length,
      actionNames,
      sysTitle,
      sysBadge,
      sysRows,
      capsules,
      sakhiBtn: {
        w: Math.round(sakhiBtn.getBoundingClientRect().width),
        h: Math.round(sakhiBtn.getBoundingClientRect().height),
        border: sakhiBtnStyle.border,
        color: sakhiBtnStyle.color
      },
      hasMic: Boolean(micBtn),
      hasSettings: Boolean(settingsBtn)
    };
  });
  console.log('Home-Wide inspection:', JSON.stringify(homeWide, null, 2));

  if (homeWide.w !== 1100 || homeWide.h !== 136) {
    throw new Error(`FAIL: Home-wide expected 1100x136, got ${homeWide.w}x${homeWide.h}`);
  }
  if (homeWide.actionCount !== 8) {
    throw new Error(`FAIL: Expected exactly 8 action buttons in row 2, got ${homeWide.actionCount}`);
  }
  const expectedActions = ['read-screen', 'screenshot', 'record-screen', 'clipboard', 'laptop-health', 'show-desktop', 'away-mode', 'watch-screen'];
  for (const act of expectedActions) {
    if (!homeWide.actionNames.includes(act)) {
      throw new Error(`FAIL: Missing action button "${act}"`);
    }
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_home_wide.png') });
  console.log('✅ 2. Home-Wide Bar verified.');

  // 3. MINI-MUSIC LIVE ACTIVITY (460 x 232, r:32)
  console.log('\n--- 3. Testing Mini-Music Player (460x232, r:32) ---');
  await page.evaluate(() => {
    window.__sakhiGo('mini-music');
  });
  await page.waitForTimeout(700);

  const miniMusic = await page.evaluate(() => {
    const shell = document.querySelector('.shell');
    const rect = shell.getBoundingClientRect();
    const heroPlay = document.querySelector('#mini-play-btn');
    const playStyle = window.getComputedStyle(heroPlay);
    const eqBars = document.querySelectorAll('.eq-bar').length;
    const lyricStrip = document.querySelector('.mini-m-lyric-strip');
    const controls = Array.from(document.querySelectorAll('.mini-m-controls-row button')).map(b => b.id);
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      heroPlayW: Math.round(heroPlay.getBoundingClientRect().width),
      heroPlayH: Math.round(heroPlay.getBoundingClientRect().height),
      heroPlayBg: playStyle.backgroundColor,
      eqBars,
      hasLyrics: Boolean(lyricStrip),
      controls
    };
  });
  console.log('Mini-Music inspection:', miniMusic);
  if (miniMusic.w !== 460 || miniMusic.h !== 232) {
    throw new Error(`FAIL: Mini-Music expected 460x232, got ${miniMusic.w}x${miniMusic.h}`);
  }
  if (miniMusic.heroPlayW < 54 || miniMusic.heroPlayH < 54) {
    throw new Error(`FAIL: Mini-Music hero play button expected 56px, got ${miniMusic.heroPlayW}x${miniMusic.heroPlayH}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_mini_music.png') });
  console.log('✅ 3. Mini-Music Player verified.');

  // 4. COMPACT SAKHI CHAT (440 wide, auto-height)
  console.log('\n--- 4. Testing Compact Sakhi Chat (440 wide, min 220, max 520) ---');
  await page.evaluate(() => {
    window.__sakhiGo('sakhi');
  });
  await page.waitForTimeout(700);

  const chat = await page.evaluate(() => {
    const panel = document.querySelector('#sakhi-chat-panel');
    const rect = panel.getBoundingClientRect();
    const chips = Array.from(document.querySelectorAll('.context-chip')).map(c => c.textContent.trim());
    const askInput = document.querySelector('#chat-ask-input');
    const sendBtn = document.querySelector('#chat-send-btn');
    const greetingMsg = document.querySelector('.msg-row.assistant');
    const hasCopySpeak = Boolean(greetingMsg?.querySelector('.msg-actions-row'));
    return {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      chips,
      hasAskInput: Boolean(askInput),
      hasSendBtn: Boolean(sendBtn),
      hasCopySpeakOnGreeting: hasCopySpeak
    };
  });
  console.log('Chat inspection:', chat);
  if (chat.w !== 440) {
    throw new Error(`FAIL: Chat expected 440px wide, got ${chat.w}`);
  }
  if (chat.h < 220 || chat.h > 520) {
    throw new Error(`FAIL: Chat height outside 220..520 range: ${chat.h}`);
  }
  if (chat.hasCopySpeakOnGreeting) {
    throw new Error(`FAIL: Copy/Speak buttons should NOT appear on greeting`);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_sakhi_chat.png') });
  console.log('✅ 4. Compact Sakhi Chat verified.');

  // 5. HARDWARE SYNC TEST HARNESS
  console.log('\n--- 5. Testing Hardware Sync & Test Harness ---');
  await page.evaluate(() => {
    window.__sakhiGo('home-wide');
  });
  await page.waitForTimeout(600);

  const syncTest = await page.evaluate(async () => {
    // 1. Test programmatic volume change
    window.__sakhiTest.sys.setVolume(55, false);
    await new Promise(r => setTimeout(r, 80));
    const volVal = document.querySelector('#home-vol-capsule-val')?.textContent?.trim();

    // 2. Test programmatic brightness change
    window.__sakhiTest.sys.setBrightness(42);
    await new Promise(r => setTimeout(r, 80));
    const brightVal = document.querySelector('#home-bright-capsule-val')?.textContent?.trim();

    // 3. Test volume mute key
    window.__sakhiTest.sys.fireKey('VolumeMute');
    await new Promise(r => setTimeout(r, 80));
    const muteVal = document.querySelector('#home-vol-capsule-val')?.textContent?.trim();

    return { volVal, brightVal, muteVal };
  });
  console.log('Hardware Sync Test results:', syncTest);
  if (syncTest.volVal !== '55') {
    throw new Error(`FAIL: Expected volume 55, got "${syncTest.volVal}"`);
  }
  if (syncTest.brightVal !== '42') {
    throw new Error(`FAIL: Expected brightness 42, got "${syncTest.brightVal}"`);
  }
  if (syncTest.muteVal !== 'MUTE') {
    throw new Error(`FAIL: Expected volume MUTE after VolumeMute key, got "${syncTest.muteVal}"`);
  }
  console.log('✅ 5. Hardware Sync & Test Harness verified.');

  console.log('\n🎉 ALL SAKHI ISLAND V4 CHECKS PASSED PERFECTLY!');
  await browser.close();
}

runVerification().catch(err => {
  console.error('\n❌ VERIFICATION FAILED:', err);
  process.exit(1);
});
