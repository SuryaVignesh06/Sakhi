import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

// Isolated UI fixtures: no commands or writes reach the user's backend.
const server = await preview({ preview: { host: '127.0.0.1', port: 5193, strictPort: true } });
const browser = await chromium.launch({ headless: true, ...(process.env.SAKHI_TEST_BROWSER ? { executablePath: process.env.SAKHI_TEST_BROWSER } : {}) });
try {
  await mkdir('.test-temp', { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ away: { active: false, apps: [] }, security: {}, pending: [], approvals: [], state: 'UNPROTECTED', agents: [], entries: [], events: [], tasks: [] }) }));
  await context.route('http://localhost:11434/**', route => route.fulfill({ contentType: 'application/json', body: '{"models":[]}' }));
  await context.route('http://localhost:1234/**', route => route.fulfill({ contentType: 'application/json', body: '{"data":[]}' }));
  await context.routeWebSocket(/.*/, socket => socket.onMessage(() => {}));
  await context.addInitScript(() => localStorage.setItem('eva.theme.v1', 'glass'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:5193');
  await page.locator('.app-glass-backdrop--preview').waitFor();
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  await nav.getByRole('button', { name: 'Calendar', exact: true }).click();
  await page.locator('.cal-root').waitFor();
  await page.locator('.cal-root').evaluate(el => { el.dataset.workflowMarker = 'preserved'; });
  await nav.getByRole('button', { name: 'Account and utilities', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor();
  assert.equal(await page.locator('.cal-root').getAttribute('data-workflow-marker'), 'preserved');
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-workspace]').getAttribute('data-workspace'), 'Calendar');
  assert.equal(await page.locator('.cal-root').getAttribute('data-workflow-marker'), 'preserved');
  await page.screenshot({ path: '.test-temp/workflow-glass-calendar.png', animations: 'disabled' });
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.locator('.ag-root').waitFor();
  await page.screenshot({ path: '.test-temp/workflow-glass-agents.png', animations: 'disabled' });
  for (const width of [860, 640, 375]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No document overflow at ${width}px`);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.ok(await page.locator('[data-workspace]').evaluate(el => parseFloat(getComputedStyle(el).animationDuration) < .001));
  assert.ok(await page.locator('[data-glass-mount] .glass-surface--svg').count() <= 8);
  await page.setViewportSize({ width: 1440, height: 900 });
  await nav.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.screenshot({ path: '.test-temp/workflow-glass-chat.png', animations: 'disabled' });
  const accessible = await context.newPage();
  await accessible.addInitScript(() => {
    const native = window.matchMedia.bind(window);
    window.matchMedia = query => query === '(prefers-reduced-transparency: reduce)'
      ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} }
      : native(query);
  });
  await accessible.goto('http://127.0.0.1:5193');
  await accessible.locator('.sknav > [data-glass-mount] .glass-lite').waitFor();
  assert.equal(await accessible.locator('[data-glass-mount] .glass-surface--svg').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: Settings preserves the workspace, glass preview, responsive widths, reduced motion, refraction budget, reduced-transparency rendering, no renderer errors.');
} finally {
  await browser.close();
  await server.httpServer.close();
}
