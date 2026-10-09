import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium, _electron } from 'playwright';
import { browserBridge } from '../server/src/browser/bridge.ts';
import { runScreenTask, browserFormSetup } from '../server/src/tools/screenTask.ts';

const root = path.resolve('.');
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'sakhi-dom-bridge-qa-'));
const goal = 'Fill this form: Full name Surya, Country India, check Music, choose 4 for 2 + 2, and enter 8 for Frame answer. Do not submit.';
const requests = [], results = [], errors = [], clients = new Set();
let allowRetry = false, app, context, seq = 0;
function emit(type, payload) {
  const event = JSON.stringify({ id: String(++seq), timestamp: Date.now(), channel: 'main', type, payload });
  for (const client of clients) client.write(`data: ${event}\n\n`);
}
const server = http.createServer(async (req, res) => {
  if (req.url === '/qa') {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>Sakhi DOM QA</title><form onsubmit="event.preventDefault();window.submitted++">
      <label>Full name<input></label><label for="country">Country</label><select id="country"><option>Choose</option><option>India</option></select>
      <label><input type="checkbox">Music</label><fieldset><legend>What is 2 + 2?</legend><label><input type="radio" name="math">4</label><label><input type="radio" name="math">5</label></fieldset>
      <iframe src="/frame" title="Extra question"></iframe><button type="submit">Submit</button></form><script>window.submitted=0</script>`);
    return;
  }
  if (req.url === '/frame') { res.setHeader('Content-Type', 'text/html'); res.end('<label>Frame answer<input></label>'); return; }
  if (req.url === '/api/browser-bridge') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(allowRetry ? browserBridge.status() : { connected: false, browsers: [] })); return; }
  if (req.url?.startsWith('/api/events')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': ready\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  if (req.url === '/api/chat' && req.method === 'POST') {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ requestId: `qa-${requests.length}` }));
    setTimeout(async () => {
      try {
        emit('conversation.started', { conversationId: 'bridge-qa', provider: 'ollama', model: 'text-only-qa' });
        emit('tool.started', { tool: 'desktop', title: 'Fill form' });
        let result;
        if (requests.length === 1) result = browserFormSetup(body.message);
        else {
          const provider = { id: 'ollama', label: 'QA', isLocal: true, supportsTools: false, async *stream(opts) {
            const input = JSON.parse(opts.messages.at(-1).content);
            let plan;
            if (input.phase === 'review') {
              for (const label of ['Full name', 'Country', 'Music', '4', 'Frame answer']) assert.ok(input.screen.controls.some(c => c.label === label), `Review includes ${label}`);
              assert.ok(input.screen.controls.some(c => c.id.startsWith('frame-') && c.label === 'Frame answer'));
              plan = { status: 'ready', actions: [] };
            } else {
              const actions = [];
              for (const control of input.screen.controls) {
                if (control.label === 'Full name' && control.value !== 'Surya') actions.push({ action: 'fill', id: control.id, value: 'Surya' });
                if (control.label === 'Frame answer' && control.value !== '8') actions.push({ action: 'fill', id: control.id, value: '8' });
                if (control.label === 'Country' && !control.options?.some(o => o.selected && o.label === 'India')) actions.push({ action: 'select', id: control.id, value: 'India' });
                if (['Music', '4'].includes(control.label) && !control.checked) actions.push({ action: 'check', id: control.id, checked: true });
              }
              plan = { status: actions.length ? 'continue' : 'done', actions,
                checks: input.screen.controls.filter(c => c.label === 'Full name').map(c => ({ action: 'fill', id: c.id, value: 'Surya' })) };
            }
            yield { text: JSON.stringify(plan) }; return {};
          } };
          result = await runScreenTask(body.message, { signal: new AbortController().signal, conversationId: 'bridge-qa', progress() {}, reasoner: { provider, model: 'text-only-qa' } });
        }
        results.push(result);
        if (result.needsInput) emit('clarify.required', result.asked);
        emit('response.chunk', { text: result.reply || result.error || 'Form filled.' });
        emit('tool.completed', { tool: 'desktop', duration: 1 }); emit('response.completed', {});
      } catch (error) { errors.push(error.stack); emit('response.chunk', { text: error.message }); emit('response.completed', {}); }
    }, 250);
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, items: [], projects: [], providers: [], models: [], agents: [], memories: [], conversations: [], events: [], devices: [], connections: [], settings: {}, profile: { name: 'QA' } }));
});
server.on('upgrade', (req, socket, head) => browserBridge.upgrade(req, socket, head));
async function until(check, message) { const end = Date.now() + 25000; while (!check() && !errors.length && Date.now() < end) await pause(100); assert.deepEqual(errors, []); assert.ok(check(), message); }
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(3007, '127.0.0.1', resolve); });
  const extension = path.join(root, 'extensions/sakhi-youtube');
  context = await chromium.launchPersistentContext(path.join(profile, 'browser'), { channel: 'chromium', headless: true, viewport: { width: 1000, height: 800 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  const page = context.pages()[0] || await context.newPage(); await page.goto('http://127.0.0.1:3007/qa');
  await page.bringToFront();
  await until(() => browserBridge.connected() && browserBridge.activeTab()?.url?.endsWith('/qa'), 'Real browser extension connects and reports the QA tab');
  const env = { ...process.env, PORT: '3007', FF_DEV: '0' }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [root, `--user-data-dir=${path.join(profile, 'electron')}`], env, timeout: 30000 });
  let widget; await until(() => { widget = app.windows().find(w => w.url().includes('widget=1')); return widget; }, 'Electron widget opened');
  await widget.locator('.di-island').waitFor(); await pause(1200);
  await widget.evaluate(text => window.sakhi.widgetChat(text), goal);
  const retry = widget.getByRole('button', { name: 'Retry form', exact: true }); await retry.waitFor({ timeout: 20000 });
  await until(() => results.length === 1, 'Setup result arrives');
  assert.equal(await retry.isDisabled(), true); assert.equal(await widget.getByRole('button', { name: 'Open browser setup', exact: true }).count(), 1);
  assert.equal(await widget.getByRole('button', { name: 'Upload file', exact: true }).count(), 0);
  await widget.screenshot({ path: 'apk/qa-widget-browser-setup.png' });
  allowRetry = true;
  await retry.waitFor(); for (let i = 0; i < 50 && await retry.isDisabled(); i++) await pause(100);
  assert.equal(await retry.isEnabled(), true); await retry.click();
  await until(() => results.length === 2, 'Real helper fills the form');
  assert.equal(requests[1].message, goal, 'Retry preserves the user request');
  assert.equal(results[1].complete, true, JSON.stringify(results[1]));
  assert.equal(await page.getByLabel('Full name', { exact: true }).inputValue(), 'Surya');
  assert.equal(await page.getByLabel('Country', { exact: true }).inputValue(), 'India');
  assert.equal(await page.getByLabel('Music', { exact: true }).isChecked(), true);
  assert.equal(await page.getByLabel('4', { exact: true }).isChecked(), true);
  assert.equal(await page.frameLocator('iframe').getByLabel('Frame answer').inputValue(), '8');
  assert.equal(await page.evaluate(() => window.submitted), 0);
  console.log('PASS: actual Sakhi extension connects by WebSocket; widget setup waits for connection, retries the original task, and the real DOM driver fills, selects, checks and handles an iframe without submitting');
} finally {
  await app?.close(); await context?.close(); for (const client of clients) client.end();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  if (path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(profile).startsWith('sakhi-dom-bridge-qa-')) await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
}
