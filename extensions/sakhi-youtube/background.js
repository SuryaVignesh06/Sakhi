/**
 * Sakhi — browser helper, the link to the Sakhi app.
 *
 * Keeps one WebSocket open to the Sakhi server on this computer
 * (ws://127.0.0.1:3007/browser-bridge) and does what it is asked to the tab
 * in front: tell Sakhi which page is open, run the page driver (page.js) to
 * click, type, search, scroll, read or control the video, and navigate.
 *
 * It connects to this computer only — never to the internet — and it acts
 * only when Sakhi asks, which only happens when you ask Sakhi.
 *
 * Chrome stops idle extension workers after ~30 seconds. An open WebSocket
 * that exchanges a message every 20 seconds keeps it running (Chrome 116+),
 * and a 30-second alarm reconnects it if Chrome stopped it anyway.
 */

const SERVER = 'ws://127.0.0.1:3007/browser-bridge';
const VERSION = chrome.runtime.getManifest().version;

let ws = null;
let retryTimer = null;
let backoff = 1000;

function brand() {
  const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
  const names = brands.map((b) => b.brand).join(' ');
  if (/Edge/i.test(names)) return 'edge';
  if (/Brave/i.test(names) || navigator.brave) return 'brave';
  if (/Opera/i.test(names)) return 'opera';
  return 'chrome';
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  try {
    ws = new WebSocket(SERVER);
  } catch {
    scheduleRetry();
    return;
  }
  ws.onopen = async () => {
    backoff = 1000;
    send({ type: 'hello', version: VERSION, browser: brand() });
    await reportTab();
  };
  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg && msg.type === 'call') void handle(msg);
  };
  ws.onclose = () => { ws = null; scheduleRetry(); };
  ws.onerror = () => { /* onclose follows */ };
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 30_000);
}

setInterval(() => send({ type: 'ping' }), 20_000);
chrome.alarms.create('sakhi-bridge', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'sakhi-bridge') connect(); });
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

/* ── which tab is in front ────────────────────────────────────────── */

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

async function windowFocused(windowId) {
  try {
    const w = await chrome.windows.get(windowId);
    return !!w.focused;
  } catch { return false; }
}

async function reportTab() {
  const tab = await activeTab();
  if (!tab) return;
  send({
    type: 'tab',
    url: tab.url || '',
    title: tab.title || '',
    focused: await windowFocused(tab.windowId),
    loading: tab.status === 'loading',
  });
}

chrome.tabs.onActivated.addListener(() => void reportTab());
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (tab.active && (info.status === 'complete' || info.title || info.url)) void reportTab();
});
chrome.windows.onFocusChanged.addListener(() => void reportTab());

/* ── doing things ─────────────────────────────────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolves once the tab has finished loading, or after `ms`. */
async function settle(tabId, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') return t;
    } catch { return null; }
    await sleep(200);
  }
  try { return await chrome.tabs.get(tabId); } catch { return null; }
}

/**
 * After a click or a search the page may or may not navigate. Wait briefly for
 * a change to start; if one does, wait for it to finish, then give the page a
 * moment to draw (YouTube swaps pages without a full load).
 */
async function afterAction(tabId, urlBefore) {
  const end = Date.now() + 2500;
  let changed = false;
  while (Date.now() < end) {
    await sleep(150);
    let t;
    try { t = await chrome.tabs.get(tabId); } catch { return null; }
    if (t.status === 'loading' || (t.url && t.url !== urlBefore)) { changed = true; break; }
  }
  if (changed) await settle(tabId, 10_000);
  await sleep(changed ? 900 : 300);
  try { return await chrome.tabs.get(tabId); } catch { return null; }
}

function scriptable(url) {
  return /^https?:/i.test(url || '');
}

async function runInPage(tabId, op, args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (o, a) => globalThis.__sakhiPage.run(o, a),
    args: [op, args || {}],
  });
  return res && res.result;
}

/**
 * Runs a page op, retrying "not found" for a while: a feed that is still
 * loading has no first video yet, and that is not the same as having none.
 */
async function pageOp(op, args) {
  let tab = await activeTab();
  if (!tab) throw new Error('No browser tab is open.');
  if (tab.status === 'loading') tab = (await settle(tab.id, 10_000)) || tab;
  if (!scriptable(tab.url)) {
    /* A new-tab or settings page has nothing to click, but a search from it
       is still a search: run it on the web. */
    if (op === 'search' && args && args.query) {
      await chrome.tabs.update(tab.id, { url: `https://www.google.com/search?q=${encodeURIComponent(args.query)}` });
      const done = await settle(tab.id, 12_000);
      return { ok: true, searched: args.query, how: 'web', url: done && done.url, title: done && done.title };
    }
    throw new Error('not_scriptable');
  }

  const retryFor = op === 'click' || op === 'type' ? Number(args && args.waitMs) || 7000 : 0;
  const end = Date.now() + retryFor;
  let result;
  for (;;) {
    result = await runInPage(tab.id, op, args);
    const missing = result && result.ok === false && /^(not_found|no_field)$/.test(result.error || '');
    /* A page still drawing says so (`pending`); ask again shortly. */
    if (result && result.pending && Date.now() < end + 4000) { await sleep(700); continue; }
    if (!missing || Date.now() >= end) break;
    await sleep(500);
  }

  if (result && result.ok !== false && (op === 'click' || op === 'search' || (op === 'type' && args && args.submit))) {
    const after = await afterAction(tab.id, tab.url);
    if (after) { result.url = after.url; result.title = after.title; }
  }
  return result;
}

async function handle(msg) {
  const { id, op, args } = msg;
  try {
    let result;
    if (op === 'tab') {
      const tab = await activeTab();
      result = tab ? { url: tab.url, title: tab.title, loading: tab.status === 'loading', focused: await windowFocused(tab.windowId) } : null;
    } else if (op === 'navigate') {
      const url = String(args && args.url || '');
      if (!/^https?:\/\//i.test(url)) throw new Error('Only web addresses can be opened.');
      let tab = await activeTab();
      if (args && args.newTab || !tab) tab = await chrome.tabs.create({ url, active: true });
      else tab = await chrome.tabs.update(tab.id, { url, active: true });
      const done = await settle(tab.id, 12_000);
      result = { ok: true, url: done ? done.url : url, title: done ? done.title : '' };
    } else if (op === 'back' || op === 'forward') {
      const tab = await activeTab();
      if (!tab) throw new Error('No browser tab is open.');
      /* history.back() from the page, not the browser's Back: Chrome's Back
         skips pages that were left without a real click, and every click
         Sakhi makes is a script's — so Back from a video opened here jumped
         past the results to whatever came before them. */
      if (scriptable(tab.url)) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (dir) => { if (dir === 'back') history.back(); else history.forward(); },
          args: [op],
        });
      } else if (op === 'back') await chrome.tabs.goBack(tab.id);
      else await chrome.tabs.goForward(tab.id);
      const after = await afterAction(tab.id, tab.url);
      result = { ok: true, url: after && after.url, title: after && after.title };
    } else if (op === 'focus') {
      const tab = await activeTab();
      if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      result = { ok: !!tab };
    } else if (op === 'page') {
      result = await pageOp(args.op, args.args);
    } else {
      throw new Error(`Unknown request ${op}`);
    }
    send({ type: 'result', id, ok: true, result });
  } catch (e) {
    send({ type: 'result', id, ok: false, error: String((e && e.message) || e) });
  }
}
