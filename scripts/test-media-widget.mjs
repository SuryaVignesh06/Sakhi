import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createServer as createHttpServer } from 'node:http';
const clients = new Set();
const port = 4204;
const mediaHost = createHttpServer((req, res) => {
  if (!req.url?.startsWith('/api/connect/media/stream')) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
  res.write(': connected\n\n'); clients.add(res); res.on('close', () => clients.delete(res));
});
await new Promise(resolve => mediaHost.listen(0, '127.0.0.1', resolve));
const server = await createServer({ define: { 'import.meta.env.VITE_API_URL': JSON.stringify(`http://127.0.0.1:${mediaHost.address().port}`) }, server: { host: '127.0.0.1', port }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true });
const track = { active: true, title: 'YouTube test video', app: 'YouTube', sessionId: 'chrome', artist: 'Test channel', artwork: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' };
const push = status => { for (const res of clients) res.write(`data: ${JSON.stringify({ ...track, status })}\n\n`); };
try {
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('requestfailed', request => { if (request.url().includes('/media/')) console.log('Media request failed:', request.url(), request.failure()?.errorText); });
  const oldPolls = [];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/media/stream')) return route.continue();
    if (path.endsWith('/media/now')) { oldPolls.push(route); return; }
    return route.fulfill({ json: { devices: [], events: [] } });
  });
  await page.goto(`http://127.0.0.1:${port}/scripts/voice-widget-qa.html?widget`);
  await page.waitForFunction(() => Boolean(window.qa.state));
  const deadline = Date.now() + 15_000;
  while (!clients.size || !oldPolls.length) {
    assert.ok(Date.now() < deadline, `Widget must connect to media: stream clients=${clients.size}, polls=${oldPolls.length}, errors=${errors.join('; ')}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  push('Playing'); await page.locator('.di-idle-compact.is-media-only').waitFor({ timeout: 1000 });
  await page.getByRole('button', { name: 'Show now playing' }).click();
  await page.locator('.di-music-title').waitFor();
  const pauseStart = Date.now(); push('Paused');
  await page.locator('.di-idle-compact:not(.is-media-only)').waitFor({ timeout: 1000 });
  assert.ok(Date.now() - pauseStart < 600, 'Pause should update from the stream immediately');
  for (const route of oldPolls) await route.fulfill({ json: { ...track, status: 'Playing' } }).catch(() => {});
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.di-idle-compact.is-media-only').count(), 0, 'An older HTTP response cannot restore paused artwork');
  const playStart = Date.now(); push('Playing');
  await page.locator('.di-idle-compact.is-media-only').waitFor({ timeout: 1000 });
  assert.ok(Date.now() - playStart < 600, 'Play should update immediately');
  push('Stopped'); await page.locator('.di-idle-compact:not(.is-media-only)').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: live SSE play/pause/stop updates the widget in under 600ms; pause closes media; stale HTTP playback cannot overwrite a newer pause');
} finally { for (const res of clients) res.end(); await browser.close(); await server.close(); mediaHost.closeAllConnections(); await new Promise(resolve => mediaHost.close(resolve)); }
