import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
const server = await preview({ preview: { host: '127.0.0.1', port: 5189, strictPort: true } });
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await context.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
  await context.addInitScript(() => {
    window.sakhi = {
      onWidgetState(fn) { window.sendWidgetState = fn; fn({ active: true, mode: 'voice', state: 'listening', level: 0.6 }); return () => {}; },
      onGlowState(fn) { window.sendGlowState = fn; return () => {}; },
    };
  });
  const glow = await context.newPage();
  const loaded = []; glow.on('request', req => { if (req.url().endsWith('.js')) loaded.push(req.url()); });
  await glow.goto('http://127.0.0.1:5189/?glow=1&demo=read');
  await glow.locator('.sg-root').waitFor();
  assert.ok(!loaded.some(url => /appEntry|DesktopWidget|VoiceOrb/.test(url)), 'Reading overlay must not download the full app or voice UI');
  const widget = await context.newPage();
  await widget.goto('http://127.0.0.1:5189/?widget=1');
  await widget.locator('.di-level').first().waitFor();
  const customize = async (patch) => {
    await widget.evaluate(patch => {
      const key = 'sakhi.settings.v1', oldValue = localStorage.getItem(key);
      const newValue = JSON.stringify({ ...JSON.parse(oldValue || '{}'), ...patch });
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
    }, patch);
  };
  await customize({ accentColor: 'Mint', animations: true });
  await glow.waitForFunction(() => document.querySelector('.sg-root').style.getPropertyValue('--sg-color-1') === '#34d399');
  assert.match(await widget.locator('.di-level i').first().evaluate(el => getComputedStyle(el).backgroundImage), /52, 211, 153/);
  await widget.reload(); await widget.locator('.di-level').first().waitFor();
  assert.equal(await widget.evaluate(() => JSON.parse(localStorage.getItem('sakhi.settings.v1')).accentColor), 'Mint');
  await customize({ accentColor: 'Default', appOutline: 'custom', appOutlineColors: ['#ef4444', '#ef4444', '#ef4444'], islandOutline: 'custom', islandOutlineColors: ['#ef4444', '#ef4444', '#ef4444'] });
  await glow.waitForFunction(() => document.querySelector('.sg-root').style.getPropertyValue('--sg-color-1') === '#ef4444');
  await glow.waitForFunction(() => {
    const c = document.querySelector('canvas'), data = c.getContext('2d').getImageData(0, 0, 1, 1).data;
    return data[0] > data[1] * 2 && data[3] > 0;
  });
  assert.match(await widget.locator('.di-level i').first().evaluate(el => getComputedStyle(el).backgroundImage), /239, 68, 68/);
  await customize({ animations: false });
  assert.equal(await widget.locator('.di-level i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
  await mkdir('.test-temp', { recursive: true });
  await glow.screenshot({ path: '.test-temp/feedback-reading.png', omitBackground: true });
  await widget.locator('.di-island').screenshot({ path: '.test-temp/feedback-listening.png', omitBackground: true });
  await glow.evaluate(() => window.sendGlowState({ mode: 'idle' }));
  await glow.waitForFunction(() => document.querySelector('.sg-root').dataset.mode === 'idle');
  assert.equal(await glow.locator('canvas').evaluate(c => c.getContext('2d').getImageData(0, 0, 1, 1).data[3]), 0);
  console.log('PASS: live cross-window colors, saved preference, custom outlines, rendered canvas, reduced motion, idle clearing and lightweight overlay loading');
  await context.close();
} finally { await browser.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
