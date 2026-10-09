const { app, webContents, BrowserWindow, ipcMain, screen, session, shell, clipboard, globalShortcut, desktopCapturer, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

/**
 * The desktop shell.
 *
 * One launch brings up everything: the API server, the renderer, and the
 * window — in that order, so the UI never paints against a backend that is not
 * listening yet.
 *
 * This used to spawn `src/backend/server.ts` on port 3001, which no longer
 * exists. The real backend is `server/` on 3007, and nothing started it, so
 * every API call from the packaged app failed.
 */

/* `require('electron')` yields the binary's PATH (a string) instead of the API
   when the process is running as plain Node. That happens whenever
   ELECTRON_RUN_AS_NODE is set in the environment, and the resulting
   "Cannot read properties of undefined (reading 'whenReady')" says nothing
   about the cause. */
if (!app || typeof app.whenReady !== 'function') {
  console.error(
    'This must run under Electron, not Node.\n' +
      (process.env.ELECTRON_RUN_AS_NODE
        ? 'ELECTRON_RUN_AS_NODE is set in your environment — unset it and retry.\n'
        : '') +
      'Use: npm start'
  );
  process.exit(1);
}

/* One Sakhi at a time. Closing her window leaves her running in the tray
   (the island keeps listening), so launching her again must bring that same
   window back — a second copy would put up a second island and a second
   microphone, and fight the first for the backend's port. */
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();

/* Chromium puts background renderers into Windows' efficiency mode (EcoQoS).
   Sakhi's main window is a background renderer most of the time — and it is
   the one listening for "Sakhi" and playing her voice. */
app.commandLine.appendSwitch('disable-features', 'UseEcoQoSForBackgroundProcess');

const ROOT = path.join(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');
function desktopHeaders() {
  try { return { 'X-Sakhi-Session': fs.readFileSync(path.join(process.env.SAKHI_DATA_DIR || path.join(SERVER_DIR, '.data'), 'desktop-session'), 'utf8') }; }
  catch { return {}; }
}
const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');

const BACKEND_PORT = Number(process.env.PORT || 3007);
const VITE_PORT = Number(process.env.VITE_PORT || 5173);

/** Dev when asked (`electron . --dev`), or when there is no build to load. */
const DEV =
  process.argv.includes('--dev') ||
  process.env.FF_DEV === '1' ||
  !fs.existsSync(DIST_INDEX);

const children = [];
const isWin = process.platform === 'win32';

function log(...a) {
  console.log('[Sakhi]', ...a);
}

/** Pipes a child's output through with a tag, so one console shows everything. */
function track(name, child) {
  if (!child) return null;
  children.push({ name, child });
  child.stdout?.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  child.on('error', (e) => console.error(`[${name}] failed to start:`, e.message));
  child.on('exit', (code) => log(`${name} exited (${code})`));
  return child;
}

function npm(args, cwd) {
  return spawn(isWin ? 'npm.cmd' : 'npm', args, {
    cwd,
    shell: isWin,
    env: { ...process.env },
  });
}

/**
 * Resolves once the port answers, or rejects after `timeoutMs`.
 *
 * The host is `localhost`, not `127.0.0.1`: Vite binds to ::1 only, so an
 * IPv4-literal probe never connects and the wait times out against a server
 * that is in fact listening. `autoSelectFamily` tries both stacks.
 */
function waitForPort(port, pathname, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(
        { host: 'localhost', port, path: pathname, timeout: 1500, autoSelectFamily: true },
        (res) => {
          res.resume();
          resolve(true);
        }
      );
      req.on('error', retry);
      req.on('timeout', () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error(`:${port} did not come up in ${timeoutMs}ms`));
      setTimeout(attempt, 400);
    };
    attempt();
  });
}

/* The backend shuts itself down cleanly when something is truly broken
   (server/src/security/safeRoutes.ts). Bring it back — a few times; a backend
   that keeps dying is left down rather than restarted in a loop. */
let backendRestarts = [];
function superviseBackend() {
  const child = startBackend();
  child?.on('exit', (code) => {
    if (quitting || code === 0 || code === null) return;
    const now = Date.now();
    backendRestarts = backendRestarts.filter((t) => now - t < 5 * 60_000);
    if (backendRestarts.length >= 5) { log('the backend keeps exiting; not restarting it again'); return; }
    backendRestarts.push(now);
    log(`the backend exited (${code}); restarting it`);
    setTimeout(superviseBackend, 1500);
  });
  return child;
}

function startBackend() {
  const built = path.join(SERVER_DIR, 'dist', 'index.js');

  if (!DEV && fs.existsSync(built)) {
    log('starting backend (compiled)');
    return track('server', spawn(process.execPath, [built], {
      cwd: SERVER_DIR,
      // ELECTRON_RUN_AS_NODE makes the bundled Electron binary behave as plain
      // Node, so a packaged app needs no separate Node install.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(BACKEND_PORT) },
    }));
  }

  log('starting backend (tsx watch)');
  return track('server', npm(['run', 'dev'], SERVER_DIR));
}

function startRenderer() {
  if (!DEV) return null;
  log('starting Vite');
  return track('vite', npm(['run', 'dev:web', '--', '--port', String(VITE_PORT), '--strictPort'], ROOT));
}

/** Opt-in: the legacy Python agent is not part of this pipeline. */
function startPythonAgent() {
  if (process.env.FF_PYTHON !== '1') return null;
  const venv = path.join(ROOT, 'Mark-XXXIX-OR', '.venv', 'Scripts', 'python.exe');
  const script = path.join(ROOT, 'Mark-XXXIX-OR', 'main.py');
  if (!fs.existsSync(script)) return null;
  return track('python', spawn(fs.existsSync(venv) ? venv : 'python', [script, '--headless'], {
    cwd: path.join(ROOT, 'Mark-XXXIX-OR'),
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    shell: isWin,
  }));
}


/* ─── FLOATING DESKTOP WIDGET ─────────────────────────────────────────
   Sakhi's presence outside the app: a frameless, transparent window that
   floats above every other app — the orb hovering over a frosted-glass panel
   with the live transcript and a chat box. Saying "Sakhi" or pressing
   Ctrl+Space brings it up, listening; clicking into the chat box switches it
   to typing; ten quiet seconds of a call put it away. It opens top-right.

   It can be dragged anywhere and remembers where it was left. The window is
   larger than what it draws, and the empty part must not swallow clicks
   meant for the app underneath, so it ignores the mouse except while the
   pointer is over the card itself (the renderer reports that). */
let widget = null;

/* The island's window: room for it to open downward — wide enough for a row of
   eight profile faces when it asks which one — and only the island paints. */
const WIDGET_W = 680;
const WIDGET_H = 420;
/* v4: the floating island, anywhere on screen. A spot saved for an older
   layout is not reused. */
const WIDGET_POS_FILE = () => path.join(app.getPath('userData'), 'widget-position-v4.json');
/* The island sits this far inside its window, and this far from a screen edge. */
const ISLAND_PAD = 12;
const EDGE_GAP = 8;
/** Which way the island faces: the card opens toward the middle of the screen. */
let widgetSide = { h: 'center', v: 'top' };

function savedWidgetPosition() {
  try {
    const p = JSON.parse(fs.readFileSync(WIDGET_POS_FILE(), 'utf8'));
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    if (p.side && ['left', 'center', 'right'].includes(p.side.h) && ['top', 'bottom'].includes(p.side.v)) widgetSide = p.side;
    /* Only if that spot is still on a connected display — an unplugged
       monitor would otherwise strand it off-screen. */
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
      p.x + WIDGET_W > a.x + 40 && p.x < a.x + a.width - 40 &&
      p.y + WIDGET_H > a.y + 40 && p.y < a.y + a.height - 40);
    return onScreen ? p : null;
  } catch {
    return null;
  }
}

function createWidget() {
  if (widget && !widget.isDestroyed()) return widget;

  const { workArea } = screen.getPrimaryDisplay();
  /* Where it was left; the first time, top centre of the main screen. */
  const pos = savedWidgetPosition() ?? {
    x: workArea.x + Math.round((workArea.width - WIDGET_W) / 2),
    y: workArea.y + EDGE_GAP - ISLAND_PAD,
  };

  widget = new BrowserWindow({
    width: WIDGET_W,
    height: WIDGET_H,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  // "screen-saver" keeps it above full-screen apps, which "floating" does not.
  widget.setAlwaysOnTop(true, 'screen-saver');
  widget.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Click-through until the pointer is over the card.
  widget.setIgnoreMouseEvents(true, { forward: true });

  let saveTimer = null;
  widget.on('moved', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!widget || widget.isDestroyed()) return;
      const [x, y] = widget.getPosition();
      try { fs.writeFileSync(WIDGET_POS_FILE(), JSON.stringify({ x, y, side: widgetSide })); } catch { /* best effort */ }
    }, 300);
  });
  widget.webContents.on('did-finish-load', () => {
    if (widget && !widget.isDestroyed()) widget.webContents.send('widget:side', widgetSide);
  });

  const q = 'widget=1';
  if (DEV) widget.loadURL(`http://localhost:${VITE_PORT}?${q}`);
  else widget.loadFile(DIST_INDEX, { search: q });

  widget.on('closed', () => { widget = null; });
  return widget;
}

/* ─── The glass ───────────────────────────────────────────────────────
   The panel is frosted with what is actually behind it. A transparent window
   cannot blur the desktop (backdrop-filter stops at the page, and Windows'
   acrylic turns flat grey whenever the window is not focused — which, for an
   overlay, is always). So just before the overlay appears, the screen it will
   sit on is photographed at half resolution and handed to it; the renderer
   blurs it heavily and keeps it aligned as the overlay is dragged.

   The photo is taken while the overlay is still hidden, so it never captures
   itself. When Sakhi opens something behind a visible overlay, it is retaken
   with the overlay excluded from capture for that one moment. The frame stays
   in the overlay's memory — it is never saved or sent anywhere. */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function grabBackdrop() {
  if (!widget || widget.isDestroyed()) return;
  const visible = widget.isVisible();
  const d = screen.getDisplayMatching(widget.getBounds());
  try {
    if (visible) {
      widget.setContentProtection(true);
      await pause(90);
    }
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(d.bounds.width / 2), height: Math.round(d.bounds.height / 2) },
    });
    const src = sources.find((s) => String(s.display_id) === String(d.id)) ?? sources[0];
    if (!src || src.thumbnail.isEmpty() || !widget || widget.isDestroyed()) return;
    widget.webContents.send('widget:backdrop', {
      url: 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(72).toString('base64'),
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    });
  } catch (e) {
    console.warn('[Sakhi] glass snapshot failed — the panel keeps its drawn glass:', e.message);
  } finally {
    /* Back to visible to capture — unless Sakhi is reading the screen right
       now, which keeps her own windows out of the picture. */
    if (visible && widget && !widget.isDestroyed()) widget.setContentProtection(hiddenForReading);
  }
}

/* Whether the overlay should be up — a hide that lands while it is still
   being revealed wins. */
let widgetWanted = false;
let revealing = null;
function showWidget() {
  const w = createWidget();
  widgetWanted = true;
  if (w.isVisible() || revealing) return w;
  const loaded = w.webContents.isLoading()
    ? new Promise((r) => w.webContents.once('did-finish-load', r))
    : Promise.resolve();
  revealing = loaded
    .then(() => { if (widgetWanted && !w.isDestroyed() && !w.isVisible()) w.showInactive(); })
    .finally(() => { revealing = null; });
  return w;
}
function hideWidget() {
  widgetWanted = false;
  if (widget && !widget.isDestroyed()) widget.hide();
}

ipcMain.handle('widget:show', () => { showWidget(); return true; });

ipcMain.handle('widget:hide', () => {
  hideWidget();
  return true;
});

ipcMain.handle('widget:is', (e) =>
  Boolean(widget && !widget.isDestroyed() && e.sender.id === widget.webContents.id)
);

ipcMain.handle('browser:helperSetup', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || (win !== widget && win !== mainWindow())) return { ok: false, error: 'Open browser setup from Sakhi.' };
  const folder = path.join(ROOT, 'extensions', 'sakhi-youtube');
  if (!fs.existsSync(path.join(folder, 'manifest.json'))) return { ok: false, error: 'The browser helper folder is missing.' };
  clipboard.writeText(folder);
  const candidates = [
    [path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'chrome://extensions'],
    [path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'chrome://extensions'],
    [path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'edge://extensions'],
  ];
  const candidate = candidates.find(([exe]) => fs.existsSync(exe));
  if (candidate) {
    const child = spawn(candidate[0], [candidate[1]], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', error => console.warn('[Sakhi] Browser setup:', error.message));
    child.unref();
  }
  const error = await shell.openPath(folder);
  return error ? { ok: false, error } : { ok: true, folder };
});

ipcMain.on('widget:update', (_e, state) => {
  if (widget && !widget.isDestroyed()) widget.webContents.send('widget:state', state);
});

/* The renderer says whether the pointer is over something clickable. */
ipcMain.on('widget:interactive', (e, on) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  widget.setIgnoreMouseEvents(!on, { forward: true });
});

/* Dragging by hand: the renderer sends pointer deltas while the grip is held.
   Done this way rather than with -webkit-app-region, which on a transparent,
   click-through window swallows the clicks meant for the orb. */
ipcMain.on('widget:drag', (e, dx, dy) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const [x, y] = widget.getPosition();
  widget.setPosition(Math.round(x + dx), Math.round(y + dy));
});

/* The island was dropped. `rect` is where it is drawn inside the window.
   Its side is decided by where it now sits — top or bottom half, left,
   middle or right third — so the card always opens toward the middle of the
   screen; a drop near an edge snaps to it. The window is then re-anchored so
   the island stays exactly where it was let go. */
ipcMain.on('widget:dragEnd', (e, rect) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return;
  const [wx, wy] = widget.getPosition();
  const iw = Math.max(40, Math.round(rect.width)), ih = Math.max(24, Math.round(rect.height));
  let ix = wx + Math.round(rect.x), iy = wy + Math.round(rect.y);
  const { workArea: a } = screen.getDisplayNearestPoint({ x: ix + iw / 2, y: iy + ih / 2 });

  /* Inside the screen, and flush with an edge it was dropped near. */
  ix = Math.min(Math.max(ix, a.x + EDGE_GAP), a.x + a.width - iw - EDGE_GAP);
  iy = Math.min(Math.max(iy, a.y + EDGE_GAP), a.y + a.height - ih - EDGE_GAP);
  const SNAP = 64;
  /* Against the left or right edge it stands upright, so it is docked there
     the moment it comes near; anywhere else it is the wide pill. */
  const atLeft = ix - a.x < SNAP, atRight = a.x + a.width - (ix + iw) < SNAP;
  if (atLeft) ix = a.x + EDGE_GAP;
  else if (atRight) ix = a.x + a.width - iw - EDGE_GAP;
  if (iy - a.y < SNAP) iy = a.y + EDGE_GAP;
  if (a.y + a.height - (iy + ih) < SNAP) iy = a.y + a.height - ih - EDGE_GAP;

  const cy = iy + ih / 2 - a.y;
  widgetSide = {
    h: atLeft ? 'left' : atRight ? 'right' : 'center',
    v: cy < a.height / 2 ? 'top' : 'bottom',
  };
  const ox = widgetSide.h === 'left' ? ISLAND_PAD : widgetSide.h === 'right' ? WIDGET_W - ISLAND_PAD - iw : Math.round((WIDGET_W - iw) / 2);
  const oy = widgetSide.v === 'top' ? ISLAND_PAD : WIDGET_H - ISLAND_PAD - ih;
  widget.webContents.send('widget:side', widgetSide);
  widget.setPosition(Math.round(ix - ox), Math.round(iy - oy));
});

/* Something typed into the widget's chat box, handed to the main window,
   which owns the conversation. */
ipcMain.on('widget:chat', (e, text, files) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const win = mainWindow();
  if (win && !win.isDestroyed() && typeof text === 'string' && text.trim()) {
    const selected = (Array.isArray(files) ? files : []).slice(0, 8).filter(file => file && typeof file.name === 'string')
      .map(file => ({ id: String(file.id || '').slice(0, 100), name: file.name.slice(0, 240),
        path: typeof file.path === 'string' ? file.path : undefined,
        text: typeof file.text === 'string' ? file.text.slice(0, 20000) : undefined, size: file.size }));
    win.webContents.send('widget:chat', text.trim(), selected);
  }
});

/* The user clicked into the widget's chat box: they are going to type, so the
   main window stops listening (it goes back to waiting for "Sakhi"). */
ipcMain.on('widget:typing', (e) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const win = mainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('widget:typing');
});

/* The island's pause: the user is done talking — send it now. */
ipcMain.on('widget:finish', (e) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const win = mainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('widget:finish');
});

/* The island's stop, while Sakhi is speaking: cut her off and listen again. */
ipcMain.on('widget:stop', (e) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const win = mainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('widget:stop');
});

/* The widget's Voice button: back to listening, in the main window's call. */
ipcMain.on('widget:voice', (e) => {
  if (!widget || widget.isDestroyed() || e.sender.id !== widget.webContents.id) return;
  const win = mainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('widget:voice');
});

/* The island's close: the voice call or chat ends; the island folds back to
   its resting pill (it stays on screen — the main window decides that). */
ipcMain.on('widget:dismiss', () => {
  const win = mainWindow();
  if (win && !win.isDestroyed()) win.webContents.send('widget:dismiss');
});

/* ─── MAIN WINDOW CONTROL ─────────────────────────────────────────────
   Sakhi has to get out of her own way. Asked to open YouTube she would
   launch the browser BEHIND her own maximised window, so the thing the user
   asked for was invisible and looked like it had not happened.

   Standing down is not the same as closing: the floating widget takes over,
   so she is still on screen, still listening, and still interruptible while
   whatever she opened has the foreground. */

/** The window that is not the widget or the glow — i.e. the app itself. */
function mainWindow() {
  return BrowserWindow.getAllWindows().find(
    (w) => !w.isDestroyed() && (!widget || w.id !== widget.id) && (!glow || w.id !== glow.id)
  );
}

/* ─── SCREEN GLOW ─────────────────────────────────────────────────────
   While Sakhi is looking at the screen (a screenshot for the vision model) or
   driving it (a click, a keystroke), moving colour waves run around all four
   edges of the display — so the person always knows when the assistant is
   watching or touching the machine, whichever device asked for it.

   The backend announces it on GET /api/screen/activity (server-sent events).
   The window is transparent, click-through, never focusable, and excluded
   from screen capture: the vision model and the phone's mirror never see the
   glow, so it cannot confuse what they are looking at. */
/* A thin, quiet glow at the edges while Sakhi reads or uses the screen. Its
   words are on the island, not on the glow (ScreenGlow has no label now). */
const EDGE_GLOW = true;
let glow = null;
let glowHideTimer = null;
let glowRetry = null;
/** The newest activity from the backend — what the glow should be showing. */
let glowState = { mode: 'idle' };
let glowReady = false;
ipcMain.handle('glow:getState', (event) => {
  if (glow && !glow.isDestroyed() && event.sender.id === glow.webContents.id) {
    glowReady = true;
    setImmediate(applyGlow);
  }
  return glowState;
});

function createGlow() {
  if (glow && !glow.isDestroyed()) return glow;
  const { bounds } = screen.getPrimaryDisplay();
  glow = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false,
    focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
    hasShadow: false, backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  glow.setAlwaysOnTop(true, 'screen-saver');
  glow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  glow.setIgnoreMouseEvents(true);
  // This decorative full-screen window must also be excluded from native
  // hit-testing. It has no interactive controls; the widget retains Stop.
  glow.setEnabled(false);
  try { glow.setContentProtection(true); } catch { /* older Windows: still works, just visible to capture */ }
  const q = 'glow=1';
  if (DEV) glow.loadURL(`http://localhost:${VITE_PORT}?${q}`);
  else glow.loadFile(DIST_INDEX, { search: q });
  /* Loaded hidden at startup, so the first look at the screen lights up at
     once. Whatever arrived while it was loading is applied when it is ready —
     the newest state, so a look that already ended never sticks on. */
  glow.webContents.on('did-finish-load', () => applyGlow());
  glow.webContents.on('did-stop-loading', () => applyGlow());
  glow.webContents.on('did-start-loading', () => { glowReady = false; });
  glow.on('closed', () => { glow = null; glowReady = false; });
  return glow;
}

function applyGlow() {
  const w = glow;
  if (!w || w.isDestroyed() || (!glowReady && w.webContents.isLoading())) return;
  const on = glowState.mode && glowState.mode !== 'idle';
  w.webContents.send('glow:state', glowState);
  clearTimeout(glowHideTimer);
  if (on) {
    if (!w.isVisible()) w.showInactive();
  } else if (w.isVisible()) {
    /* Let the waves fade out before the window goes. */
    glowHideTimer = setTimeout(() => { if (glow && !glow.isDestroyed() && glowState.mode === 'idle') glow.hide(); }, 1100);
  }
}

/* ─── Out of the picture while Sakhi looks ────────────────────────────
   Asked "what's on my screen" from her own chat, the screenshot used to be of
   her own window covering everything. While the backend says `reading`, the
   app and the overlay are excluded from screen capture (they still show on
   the monitor), so the photo is of the user's apps underneath. */
let hiddenForReading = false;
function hideFromCapture(on) {
  if (hiddenForReading === on) return;
  hiddenForReading = on;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || (glow && w.id === glow.id)) continue;
    try { w.setContentProtection(on); } catch { /* older Windows: capture still works, Sakhi is just in it */ }
  }
}

function onScreenActivity(a) {
  glowState = a && a.mode ? a : { mode: 'idle' };
  if (glowState.mode === 'reading' && glowState.label === 'form-reading') standDownForScreen();
  hideFromCapture(glowState.mode === 'reading');
  /* Keep the screen outline visible alongside the island during every
     inspection, scroll and form action. */
  if (EDGE_GLOW) {
    if (glowState.mode !== 'idle') createGlow();
    applyGlow();
  }
}

function watchScreenActivity() {
  clearTimeout(glowRetry);
  const retry = () => { clearTimeout(glowRetry); glowRetry = setTimeout(watchScreenActivity, 3000); };
  const req = http.get(
    { host: 'localhost', port: BACKEND_PORT, path: '/api/screen/activity', headers: { Accept: 'text/event-stream', ...desktopHeaders() }, autoSelectFamily: true },
    (res) => {
      if (res.statusCode !== 200) { res.resume(); retry(); return; }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (line) { try { onScreenActivity(JSON.parse(line.slice(6))); } catch { /* malformed frame */ } }
        }
      });
      res.on('end', () => { onScreenActivity({ mode: 'idle' }); retry(); });
      res.on('error', retry);
    },
  );
  req.on('error', retry);
}

function standDownForScreen() {
  const win = mainWindow();
  if (!win) return false;
  // minimize() rather than hide(): the user can still find her in the taskbar.
  if (win.isVisible() && !win.isMinimized()) win.minimize();
  showWidget();
  return true;
}
ipcMain.handle('window:standDown', standDownForScreen);

/** Brings the app back — from the taskbar, or from the tray after a close. */
function showMain() {
  const win = mainWindow();
  if (!win) return false;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
  return true;
}

ipcMain.handle('window:restore', () => showMain());

/* The island's middle button opens a hidden/minimized app and puts an
   already visible app back in the taskbar. The voice renderer stays alive. */
ipcMain.handle('window:toggle', () => {
  const win = mainWindow();
  if (!win) return false;
  const inFront = win.isVisible() && !win.isMinimized();
  if (inFront) { win.minimize(); return 'minimized'; }
  return showMain();
});

/* ─── IN THE BACKGROUND ───────────────────────────────────────────────
   Closing the window does not stop Sakhi. The window owns the call, the
   wake word and the conversation, and the island is only their face — so a
   close hides the window instead of destroying it, and she keeps listening
   with the island at the top of the screen. The tray icon brings her back
   or quits her for real. */
let tray = null;
let quitting = false;
let toldAboutTray = false;
app.on('before-quit', () => { quitting = true; });

/** The flower in the app's blue → pink, cut from the logo's own outline. */
function trayImage() {
  const src = [path.join(ROOT, 'public', 'logo.png'), path.join(ROOT, 'dist', 'logo.png')].find((p) => fs.existsSync(p));
  if (!src) return nativeImage.createEmpty();
  const size = 32;
  const img = nativeImage.createFromPath(src).resize({ width: size, height: size, quality: 'best' });
  const px = img.toBitmap();
  const stops = [[0x7d, 0xd3, 0xfc], [0xc4, 0xb5, 0xfd], [0xf9, 0xa8, 0xd4]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const a = px[i + 3] / 255;
      /* Along the diagonal, through the three stops. */
      const t = ((x + y) / (2 * (size - 1))) * 2;
      const [p, q] = t < 1 ? [stops[0], stops[1]] : [stops[1], stops[2]];
      const f = t < 1 ? t : t - 1;
      /* Bitmaps are BGRA with premultiplied alpha. */
      px[i] = Math.round((p[2] + (q[2] - p[2]) * f) * a);
      px[i + 1] = Math.round((p[1] + (q[1] - p[1]) * f) * a);
      px[i + 2] = Math.round((p[0] + (q[0] - p[0]) * f) * a);
    }
  }
  return nativeImage.createFromBitmap(px, { width: size, height: size });
}

function createTray() {
  if (tray) return tray;
  try {
    tray = new Tray(trayImage());
  } catch (e) {
    console.warn('[Sakhi] no tray icon:', e.message);
    return null;
  }
  tray.setToolTip('Sakhi — say “Hey Sakhi” or press Ctrl+Space');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Sakhi', click: () => showMain() },
    { type: 'separator' },
    { label: 'Quit Sakhi', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => showMain());
  return tray;
}

/** A close hides the window; Sakhi stays on the island. */
function keepRunningOnClose(win) {
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    showWidget();
    /* Said once, the first time: where she went and how to quit. */
    if (!toldAboutTray && tray && isWin) {
      toldAboutTray = true;
      try {
        tray.displayBalloon({
          title: 'Sakhi is still listening',
          content: 'Say “Hey Sakhi” or press Ctrl+Space. Quit from this icon.',
          iconType: 'none',
        });
      } catch { /* balloons are best effort */ }
    }
  });
}

function createWindow(backendUp) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'Sakhi',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      /* The wake word runs in this window. Chromium throttles timers in a
         minimised or background window — to once a minute after a while —
         which would leave "Sakhi" unheard exactly when the user is working
         in another app, the moment it matters most. */
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  win.once('ready-to-show', () => win.show());
  keepRunningOnClose(win);

  // External links open in the real browser, not inside the app shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  /* The window that holds the microphone grant and whose requests carry the
     desktop session only ever shows Sakhi's own pages. A link or a redirect
     cannot take it somewhere else. */
  win.webContents.on('will-navigate', (event, url) => {
    const own = DEV ? url.startsWith(`http://localhost:${VITE_PORT}/`) : url.startsWith(require('node:url').pathToFileURL(DIST_INDEX).href);
    if (!own) event.preventDefault();
  });

  if (DEV) {
    win.loadURL(`http://localhost:${VITE_PORT}`);
  } else {
    win.loadFile(DIST_INDEX);
  }

  if (!backendUp) {
    log('WARNING: the backend never answered; the UI will show it as disconnected');
  }
  return win;
}

/**
 * The wake word needs the microphone, and Electron denies device access by
 * default — which is why "Hey Feter" could never trigger inside the app even
 * though it worked in a browser tab.
 */
function grantMediaPermissions() {
  const ses = session.defaultSession;

  /* Granted to Sakhi's own pages, not to whatever a window might be showing. */
  const ours = (wc) => {
    const url = wc?.getURL?.() || '';
    return url.startsWith(`http://localhost:${VITE_PORT}/`) || url.startsWith(require('node:url').pathToFileURL(DIST_INDEX).href);
  };
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    callback(ours(wc) && ['media', 'audioCapture', 'mediaKeySystem', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission));
  });

  ses.setPermissionCheckHandler((_wc, permission) =>
    ['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission)
  );
}

/* Launched again while already running (perhaps closed to the tray): show
   the window that is already there. */
app.on('second-instance', () => { showMain(); });

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  // The session credential stays in main. Inject only for our own local UI
  // and exact backend origin; never expose it through preload or page state.
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const target = new URL(details.url);
    const frameUrl = details.frame?.url || webContents.fromId(details.webContentsId)?.getURL() || '';
    const ownFrame = frameUrl.startsWith(`http://localhost:${VITE_PORT}/`) || frameUrl.startsWith(require('node:url').pathToFileURL(DIST_INDEX).href);
    const ownTarget = ['http:', 'ws:'].includes(target.protocol) && ['localhost', '127.0.0.1'].includes(target.hostname) && target.port === String(BACKEND_PORT);
    callback({ requestHeaders: { ...details.requestHeaders, ...(ownFrame && ownTarget ? desktopHeaders() : {}) } });
  });
  grantMediaPermissions();
  createTray();

  const alreadyUp = await new Promise((res) => {
    const req = http.get(
      { host: 'localhost', port: BACKEND_PORT, path: '/api/health', timeout: 600, autoSelectFamily: true },
      (r) => { r.resume(); res(true); }
    );
    req.on('error', () => res(false));
    req.on('timeout', () => { req.destroy(); res(false); });
  });

  if (!alreadyUp) {
    superviseBackend();
  } else {
    log(`backend already running on :${BACKEND_PORT}`);
  }

  startRenderer();
  startPythonAgent();

  const backendUp = await waitForPort(BACKEND_PORT, '/api/health').then(
    () => { log(`backend ready on :${BACKEND_PORT}`); return true; },
    (e) => { console.error('[Sakhi]', e.message); return false; }
  );

  if (DEV) {
    // Vite is quick, but the window must not load before it is listening or
    // Electron shows its own error page and does not retry.
    await waitForPort(VITE_PORT, '/', 30_000).catch((e) => console.error('[Sakhi]', e.message));
  }

  createWindow(backendUp);
  /* The edge glow is loaded (hidden) now rather than on first use: a look at
     the screen is over in a few seconds, and a window still loading the app
     bundle when it ends either never showed the glow or got stuck showing it. */
  if (EDGE_GLOW) createGlow();
  watchScreenActivity();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(backendUp);
  });

  /* Ctrl+Space: the keyboard twin of the wake word. The main window owns the
     voice session, so it decides: not listening -> the overlay comes up over
     whatever app is in front, listening; listening -> the call ends. (Showing
     the overlay from here as well made it flash on the way out.) */
  const ok = globalShortcut.register('CommandOrControl+Space', () => {
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('shortcut:toggle-voice');
  });
  if (!ok) console.warn('[Sakhi] Ctrl+Space is taken by another app — the shortcut is off; the wake word still works.');
});

/**
 * Kills the children as a process TREE, synchronously.
 *
 * Both details matter. `npm run dev` is a cmd.exe wrapper whose real work is a
 * grandchild, so killing the direct pid leaves tsx and Vite holding :3007 and
 * :5173 — the next launch then fails on a port that nothing appears to own.
 * And an async spawn during shutdown never gets to run: the quit completes
 * first and the kill is lost. spawnSync finishes before quit continues.
 */
let stopped = false;
function stopChildren() {
  if (stopped) return;
  stopped = true;

  for (const { name, child } of children) {
    if (!child || child.exitCode !== null) continue;
    try {
      if (isWin) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(-child.pid, 'SIGTERM');
      }
    } catch (e) {
      log(`could not stop ${name}: ${e.message}`);
    }
  }
  children.length = 0;
}

app.on('before-quit', stopChildren);
app.on('will-quit', stopChildren);
process.on('exit', stopChildren);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); });
