import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { _electron, chromium } from 'playwright';

// Isolated renderer smoke test. Test fixtures never touch the user's API/data.
const root = path.resolve('.');
const browserMode = true;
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
    else if (url.pathname === '/api/security/activity') fixture = { items: [{ id: '1', icon: 'file', title: 'Saved your meeting notes', detail: 'The file is ready in Documents.', who: 'Sakhi', at: new Date().toISOString(), tone: 'done', count: 1 }, { id: '2', icon: 'shield', title: 'Waiting for permission to update a file', detail: 'Your answer is needed before this can continue.', who: 'Sakhi', at: new Date().toISOString(), tone: 'waiting', count: 1 }], summary: { done: 1, waiting: 1, blocked: 0, failed: 0 } };
    else if (url.pathname === '/api/trust/away') fixture = { away: { active: false, apps: [], until: null }, security: { idleLock: false, autopilot: false }, pinConfigured: false };
    else if (url.pathname === '/api/connect/media/now') fixture = { active: false };
    else if (url.pathname === '/api/connect/events') fixture = { events: [] };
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
  const nav = main.getByRole('navigation', {name:'Main',exact:true});
  await nav.getByRole('button',{name:'Account and utilities',exact:true}).click();
  await main.getByRole('menuitem',{name:'Logs',exact:true}).click();
  await main.getByText('Saved your meeting notes',{exact:true}).waitFor();
  await screenshot('ux-activity-dark.png');
  await main.getByRole('button',{name:'Switch to light theme',exact:true}).click();
  await main.waitForTimeout(400);
  assert.equal(await main.evaluate(()=>document.documentElement.dataset.theme),'light');
  await screenshot('ux-activity-light.png');
  await main.getByRole('button',{name:/Needs you.*Waiting for your answer/}).click();
  assert.equal(await main.getByText('Saved your meeting notes',{exact:true}).count(),0);
  await main.getByRole('button',{name:'Show all statuses'}).click();
  await main.getByRole('button',{name:'Refresh activity'}).click();
  await main.getByText('Saved your meeting notes',{exact:true}).waitFor();
  await resize(640,720);
  await screenshot('ux-activity-narrow.png');
  assert.ok(await main.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  await context.addInitScript(()=>{
    if(location.search.includes('widget')) return;
    window.sakhi={windowState:async()=>false,onWindowState(cb){window.testMax=cb;return ()=>{};},windowControl(action){window.lastWindowAction=action;}};
  });
  await main.reload();
  await main.getByRole('button',{name:'Minimize window'}).waitFor();
  for (const [label,action] of [['Minimize window','minimize'],['Maximize window','maximize'],['Close window','close']]) {
    const control=main.getByRole('button',{name:label,exact:true});
    await control.hover();
    assert.equal(await control.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
    await control.click();
    assert.equal(await main.evaluate(()=>window.lastWindowAction),action);
  }
  await main.evaluate(()=>window.testMax(true));
  await main.getByRole('button',{name:'Restore window'}).waitFor();
  await screenshot('ux-window-controls.png');
  await context.addInitScript(()=>{
    window.sakhi={onWidgetSide(cb){window.testSide=cb;return ()=>{};},onWidgetState(cb){window.testState=cb;return ()=>{};},setWidgetInteractive(){}};
  });
  await main.goto(`http://127.0.0.1:${server.address().port}/?widget=1`);
  await resize(680,520);
  await main.locator('.di-island').waitFor();
  await main.locator('.di-character-toggle .pixel-face').waitFor();
  await main.waitForFunction(()=>window.testSide);
  await main.evaluate(()=>window.testState({mode:'voice',state:'idle',level:0,partial:'',you:'',sakhi:'',isDark:false,active:false}));
  await main.locator('.di-root.is-light').waitFor();
  assert.equal(await main.locator('.di-character-toggle .pixel-shell').evaluate(el=>getComputedStyle(el).fill),'rgb(23, 23, 25)');
  assert.equal(await main.locator('.di-character-toggle .pixel-shade').evaluate(el=>getComputedStyle(el).fill),'rgb(250, 250, 250)');
  await screenshot('ux-widget-light-character.png');
  await main.evaluate(()=>window.testState({mode:'voice',state:'idle',level:0,partial:'',you:'',sakhi:'',isDark:true,active:false}));
  for(const h of ['left','right']) for(const v of ['top','bottom']) {
    await main.evaluate(side=>window.testSide(side),{h,v});
    await main.waitForTimeout(400);
    await main.getByRole('button',{name:'Show calendar',exact:true}).evaluate(el=>el.click());
    await main.waitForTimeout(400);
    const overflow=await main.locator('.di-calendar-widget').evaluate(el=>el.scrollWidth > el.clientWidth+1);
    assert.equal(overflow,false,`${h}/${v} calendar fits`);
    await screenshot(`ux-widget-${h}-${v}.png`);
    await main.getByRole('button',{name:'Show calendar',exact:true}).evaluate(el=>el.click());
  }
  await main.evaluate(()=>window.testSide({h:'left',v:'bottom',width:260,height:220}));
  await main.getByRole('button',{name:'Show calendar',exact:true}).evaluate(el=>el.click());
  await main.waitForTimeout(400);
  const card=await main.locator('.di-island').boundingBox();
  assert.ok(card.width <= 261 && card.height <= 221,'Widget respects available screen space');
  assert.ok(await main.locator('.di-body-in').evaluate(el=>el.scrollHeight>el.clientHeight),'Short widget scrolls its content');
  await screenshot('ux-widget-limited-space.png');
  console.log('PASS: transparent window controls and available screen bounds.');
  console.log('PASS: activity, status filtering, refresh, light/dark theme, narrow layout, four widget corners. Isolated fixtures.');
} finally {
  if (app) await app.close();
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}

