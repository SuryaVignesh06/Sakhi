import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { _electron, chromium } from 'playwright';

// Isolated renderer smoke test. Test fixtures never touch the user's API/data.
const root = path.resolve('.');
const browserMode = process.argv.includes('--browser');
await fs.mkdir(path.join(root, '.test-temp'), { recursive: true });
const folder = await fs.mkdtemp(path.join(root, '.test-temp', 'security-shell-'));
const server = http.createServer(async (req, res) => {
  if (req.url === '/api/screen/activity') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"mode":"idle","at":0}\n\n');
  } else if (req.url.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
  } else if (req.url === '/favicon.ico') {
    res.writeHead(204); res.end();
  } else {
    const file = path.resolve(root, 'dist', `.${new URL(req.url, 'http://localhost').pathname === '/' ? '/index.html' : new URL(req.url, 'http://localhost').pathname}`);
    if (!file.startsWith(path.join(root, 'dist') + path.sep)) { res.writeHead(403); res.end(); return; }
    try {
      const content = await fs.readFile(file);
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' }[path.extname(file)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type }); res.end(content);
    } catch { res.writeHead(404); res.end(); }
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let app;
let browser;
try {
  const env = { ...process.env, PORT: String(server.address().port), FF_DEV: '0', SAKHI_DATA_DIR: folder };
  delete env.ELECTRON_RUN_AS_NODE;
  let context;
  if (browserMode) {
    browser = await chromium.launch({ executablePath: process.env.SAKHI_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    context = await browser.newContext();
  } else {
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
      args: [root, `--user-data-dir=${folder}`, '--disable-webgl', '--disable-renderer-backgrounding'], env, timeout: 30000 });
    context = app.context();
  }
  await context.routeWebSocket(/.*/, socket => socket.onMessage(() => {}));
  await context.route('http://localhost:11434/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"models":[]}' }));
  await context.route('http://localhost:1234/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' }));
  await context.route('http://localhost:3007/**', async route => {
    if (route.request().resourceType() === 'eventsource') {
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': isolated test stream\nretry: 60000\n\n' });
      return;
    }
    const url = new URL(route.request().url());
    let fixture = {};
    if (url.pathname === '/api/security/monitor') fixture = { enabled: false, state: 'idle', intervalMs: 5000, observations: 0, analyses: 0, duplicates: 0 };
    else if (url.pathname === '/api/security/status') fixture = {
      enforcing: true, policyVersion: 1, policyUpdatedAt: '', autonomy: 'supervised', autoApproveMediumRisk: false,
      counts: { total: 0, allowed: 0, denied: 0, approval: 0, failed: 0 }, pendingApprovals: 0, sessionGrants: [],
      audit: { directory: folder, storageError: null, localOnly: true },
    };
    else if (url.pathname === '/api/security/policy') fixture = {
      policy: { version: 1, updatedAt: '', outsideScope: 'ask', approvedRoots: [], restrictedPaths: [], overrides: {}, agents: {}, connectors: {},
        scheduled: { allowControl: false, allowWrites: false, allowCommit: false }, approvalTtlSeconds: 300 },
      operations: [], agents: [], connectedTools: [],
    };
    else if (url.pathname === '/api/security/demo') fixture = { root: folder, scenarios: [], fixtures: [], pendingApproval: null, awaiting: false, lastApprovalResult: null };
    else if (url.pathname === '/api/trust/status') fixture = {
      state: 'UNPROTECTED', protection: false, ownerOnlyVoice: false, storage: 'none', locked: false,
      pin: { configured: false, kind: null, hasRecovery: false, setAt: null, retryAfterMs: 0 },
      ownerSession: null, ownerSessionMinutes: 15, guest: null,
      voice: { available: false, enrolled: false, storage: 'none' }, pending: [], approvals: [],
    };
    else if (url.pathname === '/api/agents') fixture = { agents: [] };
    else if (url.pathname === '/api/security/audit') fixture = { entries: [], total: 0, facets: { agents: [], tools: [] }, counts: { total: 0, allowed: 0, denied: 0, approval: 0, failed: 0 } };
    else if (url.pathname === '/api/connect/devices') fixture = { devices: [], scopes: [] };
    else if (url.pathname === '/api/connect/audit') fixture = { entries: [] };
    else if (url.pathname === '/api/windows') fixture = { windows: [] };
    else if (url.pathname === '/api/browser-bridge') fixture = { connected: false, browsers: [] };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
  });
  if (app) await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const hide = window => { window.on('show', () => window.hide()); window.hide(); };
    BrowserWindow.getAllWindows().forEach(hide);
    electronApp.on('browser-window-created', (_event, window) => hide(window));
  });
  const deadline = Date.now() + 30000;
  let main;
  if (browserMode) {
    main = await context.newPage();
    await main.goto(`http://127.0.0.1:${server.address().port}/`);
  }
  while (!main && Date.now() < deadline) {
    main = app.windows().find(window => window.url().includes('index.html') && !/[?&](widget|glow)=/.test(window.url()));
    if (!main) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(main, 'Application renderer launches');
  const resize = async (width, height) => {
    // Device metrics exercise smaller responsive layouts while keeping the
    // native window hidden and respecting the shipped Electron minimum size.
    await main.setViewportSize({ width, height });
    await main.waitForFunction(size => innerWidth === size.width && innerHeight === size.height, { width, height });
  };
  const screenshot = async name => {
    if (browserMode) {
      await main.waitForTimeout(120); // Capture the completed opening transition.
      await main.screenshot({ path: path.join(root, '.test-temp', name) });
    }
  };
  const errors = [];
  main.on('pageerror', error => { errors.push(error.message); console.error('Renderer error:', error.stack); });
  main.on('requestfailed', request => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') console.error('Failed test request:', request.url(), request.failure()?.errorText);
  });
  main.on('console', message => {
    if (message.type() === 'error' || /Warning:.*(React|key|update|render)/i.test(message.text())) errors.push(message.text());
  });
  await main.reload();
  await resize(1200, 760);
  await main.locator('nav[aria-label="Main"]').waitFor({ timeout: 20000 });
  const destinations = await main.locator('.sknav-new .sknav-item-label, .sknav-list .sknav-item-label').allTextContents();
  assert.deepEqual(destinations, ['Chat', 'Agents', 'Calendar', 'Mobile']);
  const nav = main.getByRole('navigation', { name: 'Main', exact: true });
  const trigger = nav.getByRole('button', { name: 'Account and utilities', exact: true });
  const menu = main.getByRole('menu', { name: 'Account and utilities', exact: true });
  const labels = ['Logs', 'Settings', 'Profile', 'Phone Connection'];
  const openMenu = async () => {
    await main.mouse.move(1100, 200);
    await trigger.hover();
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), labels);
  };
  const checkBounds = async () => {
    const b = await menu.boundingBox();
    const viewport = await main.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= viewport.width && b.y + b.height <= viewport.height, 'Menu fits viewport');
    assert.ok(await menu.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 20));
    }), 'Menu is above the shell and can receive pointer input');
    assert.equal(await menu.evaluate(el => getComputedStyle(el).backdropFilter), 'none', 'Account menu has no glass blur');
  };

  await nav.getByRole('button', { name: 'Mobile', exact: true }).click();
  await main.getByRole('heading', { name: 'Paired phones & Mobile control' }).waitFor();
  assert.equal(await nav.getByRole('button', { name: 'Mobile', exact: true }).getAttribute('aria-current'), 'page');
  await openMenu();
  await checkBounds();
  // Cross the physical gap, wait less than the grace period, and enter menu.
  const t = await trigger.boundingBox();
  const m = await menu.boundingBox();
  await main.mouse.move(t.x + t.width / 2, (t.y + m.y + m.height) / 2);
  await main.waitForTimeout(70);
  assert.equal(await menu.count(), 1);
  await menu.getByRole('menuitem', { name: 'Logs', exact: true }).hover();
  await main.waitForTimeout(300);
  assert.equal(await menu.count(), 1, 'Pointer entering menu cancels close timer');
  await main.mouse.move(1100, 200);
  await main.waitForTimeout(70);
  assert.equal(await menu.count(), 1, 'Exit has a deliberate delay');
  await menu.waitFor({ state: 'detached' });

  await openMenu();
  await nav.getByRole('button', { name: 'Agents', exact: true }).click();
  await menu.waitFor({ state: 'detached' });
  await openMenu();
  await main.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await main.waitForTimeout(300);
  assert.equal(await menu.count(), 0, 'Escape does not reopen from restored focus');

  await main.mouse.move(1100, 200);
  await nav.getByRole('button', { name: 'Mobile', exact: true }).focus();
  await main.keyboard.press('Tab');
  await menu.waitFor();
  assert.ok(await trigger.evaluate(el => el === document.activeElement), 'Tab focus opens menu');
  await main.keyboard.press('ArrowDown');
  assert.ok(await menu.getByRole('menuitem', { name: 'Logs', exact: true }).evaluate(el => el === document.activeElement));
  await main.keyboard.press('End');
  assert.ok(await menu.getByRole('menuitem', { name: 'Phone Connection', exact: true }).evaluate(el => el === document.activeElement));
  await main.keyboard.press('ArrowDown');
  await main.keyboard.press('Tab');
  assert.ok(await menu.getByRole('menuitem', { name: 'Settings', exact: true }).evaluate(el => el === document.activeElement));
  await main.keyboard.press('Home');
  await main.keyboard.press('Enter');
  await main.getByRole('heading', { name: 'Logs', exact: true }).waitFor();
  await menu.waitFor({ state: 'detached' });
  await openMenu();
  assert.equal(await menu.getByRole('menuitem', { name: 'Logs', exact: true }).getAttribute('aria-current'), 'page');
  await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await menu.waitFor({ state: 'detached' });
  await main.getByRole('button', { name: 'Privacy & Security', exact: false }).first().click();
  /* The page opens on the short protection panel; the detail is one click down. */
  await main.getByRole('button', { name: 'Set PIN', exact: true }).waitFor();
  assert.equal(await main.getByRole('button', { name: 'Start monitoring', exact: true }).isVisible(), false, 'Advanced security is folded away until opened');
  await main.locator('summary', { hasText: 'Advanced security' }).click();
  await main.getByRole('button', { name: 'Start monitoring', exact: true }).waitFor();
  assert.ok(await main.getByText('Paired devices', { exact: true }).count());
  assert.ok(await main.getByText('Remote controls', { exact: true }).count());
  console.log('PASS: primary navigation, hover, keyboard, Logs, Settings, and security controls');
  await screenshot('security-settings.png');
  // Settings intentionally uses the existing full-window modal. Inspect the
  // active menu state through keyboard focus, then close that modal normally.
  await trigger.focus();
  await menu.waitFor();
  assert.equal(await menu.getByRole('menuitem', { name: 'Settings', exact: true }).getAttribute('aria-current'), 'page');
  await main.keyboard.press('Escape');
  await main.getByRole('button', { name: 'Close settings', exact: true }).click();
  await openMenu();
  await menu.getByRole('menuitem', { name: 'Profile', exact: true }).click();
  await main.getByRole('dialog', { name: 'Your Profile' }).waitFor();
  await menu.waitFor({ state: 'detached' });
  await main.getByRole('button', { name: 'Close profile', exact: true }).click();
  console.log('PASS: existing Profile interface');
  await openMenu();
  await menu.getByRole('menuitem', { name: 'Phone Connection', exact: true }).click();
  await main.getByRole('heading', { name: 'Phone connection', exact: true }).waitFor();
  await main.getByRole('button', { name: 'Connect phone', exact: true }).waitFor();
  await menu.waitFor({ state: 'detached' });
  await openMenu();
  assert.equal(await menu.getByRole('menuitem', { name: 'Phone Connection', exact: true }).getAttribute('aria-current'), 'page');
  await main.keyboard.press('Escape');
  console.log('PASS: existing Phone Connection interface');

  for (const collapsed of [false, true]) {
    for (const theme of ['dark', 'light']) {
      await main.evaluate(value => { localStorage.setItem('eva.theme.v1', value); }, theme);
      await main.reload();
      await nav.waitFor();
      if ((await nav.getAttribute('class')).includes('is-collapsed') !== collapsed) {
        await nav.getByRole('button', { name: collapsed ? 'Close sidebar' : 'Open sidebar', exact: true }).click();
      }
      assert.equal((await nav.getAttribute('class')).includes('is-collapsed'), collapsed);
      for (const height of [760, 320]) {
        await resize(1200, height);
        await nav.getByRole('button', { name: 'Mobile', exact: true }).click();
        await main.getByRole('heading', { name: 'Paired phones & Mobile control' }).waitFor();
        await openMenu();
        await checkBounds();
        if (collapsed) {
          await trigger.press('ArrowUp');
          assert.ok(await menu.getByRole('menuitem', { name: 'Phone Connection', exact: true }).evaluate(el => el === document.activeElement), 'Collapsed menu supports keyboard navigation');
        }
        const layout = await main.evaluate(() => {
          const list = document.querySelector('.sknav-list').getBoundingClientRect();
          const foot = document.querySelector('.sknav-foot').getBoundingClientRect();
          return { listBottom: list.bottom, footTop: foot.top, footBottom: foot.bottom, height: innerHeight };
        });
        assert.ok(layout.listBottom <= layout.footTop && layout.footBottom <= layout.height, 'Footer does not overlap primary navigation');
        assert.equal(await main.evaluate(() => document.documentElement.dataset.theme), theme);
        await screenshot(`sidebar-${collapsed ? 'collapsed' : 'expanded'}-${theme}-${height}.png`);
        console.log(`PASS: ${collapsed ? 'collapsed' : 'expanded'} ${theme} at ${height}px`);
        await main.keyboard.press('Escape');
      }
    }
  }

  await resize(390, 640);
  await main.waitForTimeout(300); // Let the existing sidebar width transition settle before tapping.
  await main.mouse.move(200, 200);
  // Real touch pointer events are verified in headless Chrome. Hidden native
  // Electron windows cannot reliably deliver CDP touch coordinates, so that
  // run verifies the narrow layout's equivalent click interaction instead.
  let activateTrigger = () => trigger.click();
  if (browserMode) {
    const cdp = await main.context().newCDPSession(main);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    activateTrigger = async () => {
      const b = await trigger.boundingBox();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
      await main.waitForTimeout(50);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
  }
  await activateTrigger();
  await menu.waitFor();
  await checkBounds();
  await screenshot('sidebar-touch.png');
  await activateTrigger();
  await menu.waitFor({ state: 'detached' });
  await nav.getByRole('button', { name: 'Mobile', exact: true }).click();
  await main.getByRole('heading', { name: 'Paired phones & Mobile control' }).waitFor();
  assert.deepEqual(errors, [], 'No renderer errors or React warnings');
  console.log(`PASS (${browserMode ? 'headless Chrome with screenshots and touch input' : 'Electron with responsive viewport emulation and click input'}): Chat/Agents/Mobile; all four real menu destinations; hover gap/delay/outside/Escape; keyboard; expanded/collapsed; light/dark; 320px height; 390px layout; menu bounds/stacking; settings security links; no renderer errors. Isolated API fixtures used; live phone operations not exercised.`);
} finally {
  if (app) await app.close();
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
