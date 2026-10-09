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
const cancelled = new Set();
const actionTabs = new Map();
function checkCancelled(id) { if (id && cancelled.has(id)) throw new Error('Cancelled'); }
async function cancelAction(id) {
  cancelled.add(id); if (cancelled.size > 200) cancelled.delete(cancelled.values().next().value);
  const tabId = actionTabs.get(id);
  if (tabId) await chrome.scripting.executeScript({ target: { tabId, allFrames: true },
    func: requestId => globalThis.__sakhiPage?.cancel?.(requestId), args: [id] }).catch(() => {});
}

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

async function connect() {
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  try {
    const { bridgeToken } = await chrome.storage.local.get('bridgeToken');
    if (typeof bridgeToken !== 'string' || bridgeToken.length < 32) { scheduleRetry(); return; }
    ws = new WebSocket(SERVER, [`sakhi.${bridgeToken}`]);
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
    else if (msg?.type === 'cancel') void cancelAction(msg.id);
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
  checkCancelled(args?._requestId);
  if (op === 'form_snapshot') {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['page.js'] });
    const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true },
      func: a => globalThis.__sakhiPage.run('form_snapshot', a), args: [args || {}] });
    const top = frames.find(frame => frame.frameId === 0)?.result || {};
    const project = (frame, control) => {
      const offset = frame.frameId === 0 ? { x: 0, y: 0 } : frame.result?.frameOffset;
      const bounds = control.bounds && offset ? { ...control.bounds, x: control.bounds.x + offset.x, y: control.bounds.y + offset.y } : undefined;
      // Cross-origin frames retain semantic IDs without pretending local
      // coordinates belong to the top viewport.
      const visible = control.visible !== false && (!bounds || !top.viewport || bounds.x + bounds.w > 0 && bounds.y + bounds.h > 0 && bounds.x < top.viewport.w && bounds.y < top.viewport.h);
      return { ...control, id: `frame-${frame.frameId}:${control.id}`, bounds, visible };
    };
    const items = key => frames.flatMap(frame => (frame.result?.[key] || []).map(control => project(frame, control))).filter(c => key !== 'controls' || c.visible);
    return { ...top, controls: items('controls'), allControls: items('allControls'), scrollTargets: items('scrollTargets'),
      text: frames.map(frame => frame.result?.text || '').join('\n').slice(0, 22000),
      documentId: frames.sort((a, b) => a.frameId - b.frameId).map(frame => `${frame.frameId}:${frame.result?.documentId || ''}`).join('|'),
      focusedControl: frames.flatMap(frame => frame.result?.focusedControl ? [project(frame, frame.result.focusedControl)] : [])[0],
      validationErrors: frames.flatMap(frame => (frame.result?.validationErrors || []).map(error => ({ ...error, id: `frame-${frame.frameId}:${error.id}` }))),
      pending: frames.some(frame => frame.result?.pending === true) };
  }
  if (op === 'form_act' || op === 'form_scroll') {
    const id = String(args?.id || '').match(/^frame-(\d+):(.+)$/);
    if (!id) return { ok: false, error: 'stale_frame' };
    checkCancelled(args?._requestId);
    const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [Number(id[1])] },
      func: (o, a) => globalThis.__sakhiPage.run(o, a), args: [op, { ...args, id: id[2] }] });
    const result = res?.result || { ok: false, error: 'stale_frame' };
    if (op === 'form_act') {
      const prefix = c => c?.id ? { ...c, id: `frame-${id[1]}:${c.id}` } : c;
      return { ...result, before: prefix(result.before), after: prefix(result.after) };
    }
    return result;
  }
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
async function pageOp(op, args, requestId) {
  args = { ...args, _requestId: requestId };
  checkCancelled(requestId);
  let tab = await activeTab();
  if (!tab) throw new Error('No browser tab is open.');
  actionTabs.set(requestId, tab.id);
  if (tab.status === 'loading') tab = (await settle(tab.id, 10_000)) || tab;
  checkCancelled(requestId);
  if (op === 'form_capture') {
    const state = await runInPage(tab.id, 'form_snapshot', {});
    if (state.url !== args.url || state.documentId !== args.documentId) return { ok: false, error: 'The page changed before capture.' };
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 75 });
    const after = await activeTab();
    const fresh = after?.id === tab.id ? await runInPage(tab.id, 'form_snapshot', {}) : null;
    if (!fresh || fresh.url !== state.url || fresh.documentId !== state.documentId) return { ok: false, error: 'The page changed during capture.' };
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const width = bitmap.width, height = bitmap.height; bitmap.close();
    return { ok: true, image: { mimeType: 'image/jpeg', data: dataUrl.split(',')[1], width, height,
      bounds: state.viewport, coordinateSpace: 'viewport-css' } };
  }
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
    checkCancelled(requestId);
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

/** Read the playing track's artwork without activating its tab. */
async function mediaSnapshot(expectedTitle) {
  const title = String(expectedTitle || '').trim().toLowerCase();
  if (!title) return null;
  const tabs = (await chrome.tabs.query({})).filter(tab => scriptable(tab.url) &&
    (tab.audible || String(tab.title || '').toLowerCase().includes(title)))
    .sort((a, b) => Number(!!b.audible) - Number(!!a.audible)).slice(0, 6);
  for (const tab of tabs) {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: 'MAIN',
        func: (expected) => {
          const metadata = navigator.mediaSession?.metadata;
          if (!metadata || metadata.title.trim().toLowerCase() !== expected) return null;
          const candidates = Array.from(metadata.artwork || []).sort((a, b) =>
            (parseInt(b.sizes, 10) || 0) - (parseInt(a.sizes, 10) || 0));
          const source = candidates.find(image => image.src)?.src;
          if (!source) return null;
          const artwork = new URL(source, location.href).href;
          if (!/^https?:\/\//i.test(artwork) && !/^data:image\//i.test(artwork)) return null;
          return { title: metadata.title, artwork };
        }, args: [title],
      });
      if (result?.result) return result.result;
    } catch { /* A closed or restricted tab is not a media source. */ }
  }
  return null;
}

async function handle(msg) {
  const { id, op, args } = msg;
  try {
    let result;
    if (op === 'mediaSnapshot') {
      result = await mediaSnapshot(args?.title);
    } else if (op === 'tab') {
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
      result = await pageOp(args.op, args.args, id);
    } else {
      throw new Error(`Unknown request ${op}`);
    }
    send({ type: 'result', id, ok: true, result });
  } catch (e) {
    send({ type: 'result', id, ok: false, error: String((e && e.message) || e) });
  } finally { actionTabs.delete(id); }
}
