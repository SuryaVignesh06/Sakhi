import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ server: { host: '127.0.0.1', port: 4199 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let opens = 0, polls = 0;
  const session = { id: 'test-session', code: '123456', state: 'pending', expiresAt: new Date(Date.now()+300000).toISOString(), secondsRemaining: 300, claim: null, hostConfirmed: false, clientConfirmed: false, url: 'http://192.168.10.18:5173/?m=1&pair=123456', addresses: ['192.168.10.18'] };
  await page.route('**/api/connect/pair/session**', route => {
    if (route.request().method() === 'POST') { opens++; return route.fulfill({ json: { session } }); }
    polls++;
    return route.fulfill({ json: { session: { ...session, secondsRemaining: 300-polls, url: `http://192.168.10.${18+polls}:5173/?m=1&pair=123456` } } });
  });
  await page.goto('http://127.0.0.1:4199/scripts/connect-qa.html?mode=qr');
  await page.locator('.sc-qr svg').waitFor();
  const original = await page.locator('.sc-qr').innerHTML();
  await page.waitForTimeout(3500);
  assert.equal(opens, 1, 'StrictMode must not generate a second pairing code');
  assert.ok(polls >= 3);
  assert.equal(await page.locator('.sc-qr').innerHTML(), original, 'QR stays unchanged while countdown and network address change');
  await page.screenshot({ path: 'apk/qa-qr.png' });
  console.log('PASS: one pairing session, stable QR across polling and network interface changes');

  const phone = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true });
  phone.on('pageerror', error => errors.push(error.message));
  await phone.addInitScript(() => {
    localStorage.setItem('sakhi.device.token', 'test-token');
    localStorage.setItem('sakhi.device.identity', JSON.stringify({ id: 'phone-a', name: 'Phone', kind: 'mobile', platform: 'Android' }));
    window.qaStreams = [];
    class Stream {
      constructor(url) { this.url = url; window.qaStreams.push(this); setTimeout(() => this.onopen?.(), 30); }
      close() { this.closed = true; }
      emit(event) { if (!this.closed) this.onmessage?.({ data: JSON.stringify(event) }); }
    }
    window.EventSource = Stream;
  });
  const desktop = { id: 'desktop', name: 'Laptop', kind: 'desktop', online: true };
  let chats = 0;
  await phone.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/chat')) {
      chats++;
      const { turnId } = route.request().postDataJSON();
      const channel = `mobile:phone-a:${turnId}`;
      const ready = await phone.evaluate(() => window.qaStreams.some(s => s.url.includes('/api/events') && s.onopen === null));
      assert.ok(ready, 'chat must wait for SSE open');
      await route.fulfill({ status: 202, json: { accepted: true, channel } });
      await phone.evaluate(({ channel }) => {
        const stream = window.qaStreams.find(s => s.url.includes('/api/events') && !s.closed);
        stream.emit({ type: 'response.chunk', channel: 'main', payload: { text: 'Unrelated desktop answer' } });
        stream.emit({ type: 'conversation.started', channel, payload: { conversationId: 'conversation-a' } });
        stream.emit({ type: 'response.chunk', channel, payload: { text: 'Desktop task completed.' } });
        stream.emit({ type: 'response.completed', channel, payload: {} });
      }, { channel });
      return;
    }
    let body = {};
    if (url.pathname.endsWith('/command')) body = { outcomes: [], changed: false, conversational: true, reply: '' };
    if (url.pathname.endsWith('/workspace')) body = { projects: [], tasks: [], notes: [], events: [], seq: 0 };
    if (url.pathname.endsWith('/actions')) body = { actions: [], pending: 0 };
    if (url.pathname.endsWith('/devices')) body = { devices: [desktop], scopes: [] };
    if (url.pathname.endsWith('/sync')) body = { records: [], head: 0 };
    if (url.pathname.includes('/media')) body = { active: false };
    await route.fulfill({ json: body });
  });
  await phone.goto('http://127.0.0.1:4199/scripts/connect-qa.html?mode=mobile');
  await phone.locator('.mb-tabs').waitFor();
  assert.equal(await phone.locator('text=Scan the QR code').count(), 0, 'saved pairing bypasses onboarding');
  const composer = phone.locator('textarea, input').last();
  await composer.fill('Please do a desktop task');
  await composer.press('Enter');
  await phone.getByText('Desktop task completed.', { exact: true }).waitFor();
  assert.equal(chats, 1);
  assert.equal(await phone.getByText('Unrelated desktop answer').count(), 0);
  await phone.screenshot({ path: 'apk/qa-mobile.png' });
  await phone.reload();
  await phone.locator('.mb-tabs').waitFor();
  assert.equal(await phone.locator('text=Scan the QR code').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: saved pairing survives reload; chat waits for SSE and ignores other conversations; no browser errors');
} finally { await browser.close(); await server.close(); }
