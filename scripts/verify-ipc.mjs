// scripts/verify-ipc.mjs — Phase 0 IPC Contract Verifier (Prompt v8 Section 1.2)
// Scans electron/main.cjs, electron/preload.cjs, and src/ for IPC mismatches, dead handlers, and missing preload bindings.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PATH = path.join(ROOT, 'electron', 'main.cjs');
const PRELOAD_PATH = path.join(ROOT, 'electron', 'preload.cjs');
const SRC_DIR = path.join(ROOT, 'src');

const mainSrc = fs.readFileSync(MAIN_PATH, 'utf8');
const preloadSrc = fs.readFileSync(PRELOAD_PATH, 'utf8');

function walkFiles(dir, exts = ['.js', '.jsx', '.ts', '.tsx']) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some(e => ent.name.endsWith(e))) out.push(full);
  }
  return out;
}

// 1. Collect main IPC channels (including helper emitters)
const mainHandlers = new Set();
const mainListeners = new Set();
const mainEmits = new Set();

for (const m of mainSrc.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)) mainHandlers.add(m[1]);
for (const m of mainSrc.matchAll(/ipcMain\.on\(\s*['"]([^'"]+)['"]/g)) mainListeners.add(m[1]);
for (const m of mainSrc.matchAll(/(?:\.webContents\.send|broadcast(?:Widget|ToAll)?)\(\s*['"]([^'"]+)['"]/g)) mainEmits.add(m[1]);
for (const m of mainSrc.matchAll(/webContents\.send\(\s*['"]([^'"]+)['"]/g)) mainEmits.add(m[1]);

// 2. Evaluate preload.cjs in a lightweight sandbox to get exact runtime sakhiBridge object tree & captured ipcRenderer channels!
const preloadInvokes = new Set();
const preloadSends = new Set();
const preloadOns = new Set();
let capturedBridge = null;

const fakeElectron = {
  contextBridge: {
    exposeInMainWorld: (name, api) => {
      if (name === 'sakhi') capturedBridge = api;
    }
  },
  ipcRenderer: {
    invoke: (ch) => { preloadInvokes.add(ch); return Promise.resolve(); },
    send: (ch) => { preloadSends.add(ch); },
    on: (ch) => { preloadOns.add(ch); },
    removeListener: () => {}
  },
  webUtils: { getPathForFile: () => '' }
};

vm.runInNewContext(preloadSrc, {
  require: (mod) => (mod === 'electron' ? fakeElectron : {}),
  module: { exports: {} },
  exports: {},
  console,
  process,
  Buffer,
  Date,
  Math,
  Map,
  Set
});

// Trigger every leaf function on capturedBridge once so all ipcRenderer.invoke/send/on channels register!
const bridgePaths = new Set();
function walkBridge(obj, prefix = []) {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    const cur = [...prefix, key];
    const dotted = cur.join('.');
    bridgePaths.add(dotted);
    const val = obj[key];
    if (typeof val === 'function') {
      try {
        const res = val(() => {}, {});
        // Exercise fluent emitters (e.g., ai.ask(...).cancel())
        if (res && typeof res === 'object') {
          if (typeof res.cancel === 'function') try { res.cancel(); } catch {}
          if (typeof res.onToken === 'function') try { res.onToken(() => {}); } catch {}
        }
      } catch {}
    } else if (val && typeof val === 'object') {
      walkBridge(val, cur);
    }
  }
}
walkBridge(capturedBridge);

// Also extract literal invoke/send/on calls via regex (covers conditional calls like onGlowState)
for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)) preloadInvokes.add(m[1]);
for (const m of preloadSrc.matchAll(/ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g)) preloadSends.add(m[1]);
for (const m of preloadSrc.matchAll(/ipcRenderer\.on\(\s*['"]([^'"]+)['"]/g)) preloadOns.add(m[1]);

// 3. Scan renderer src/ for window.sakhi.<path>(...) calls
const rendererSrcFiles = walkFiles(SRC_DIR);
const rendererUsages = [];
for (const file of rendererSrcFiles) {
  if (file.endsWith('mock-bridge.js')) continue;
  const txt = fs.readFileSync(file, 'utf8');
  const lines = txt.split(/\r?\n/);
  lines.forEach((lineTxt, idx) => {
    for (const m of lineTxt.matchAll(/window\.sakhi(?:\??\.([a-zA-Z0-9_]+))(?:\??\.([a-zA-Z0-9_]+))?(?:\??\.([a-zA-Z0-9_]+))?(?=\s*\()/g)) {
      const dotted = [m[1], m[2], m[3]].filter(Boolean).join('.');
      if (dotted) rendererUsages.push({ file: path.relative(ROOT, file), line: idx + 1, path: dotted });
    }
  });
}

const errors = [];
const warnings = [];

for (const ch of preloadInvokes) {
  if (!mainHandlers.has(ch)) errors.push(`[Preload->Main] ipcRenderer.invoke('${ch}') has NO ipcMain.handle('${ch}')`);
}
for (const ch of preloadSends) {
  if (!mainListeners.has(ch)) errors.push(`[Preload->Main] ipcRenderer.send('${ch}') has NO ipcMain.on('${ch}')`);
}
for (const ch of preloadOns) {
  if (!mainEmits.has(ch)) warnings.push(`[Main->Preload] ipcRenderer.on('${ch}') has NO send('${ch}') in main.cjs`);
}
for (const ch of mainHandlers) {
  if (!preloadInvokes.has(ch)) warnings.push(`[UnusedMainHandler] ipcMain.handle('${ch}') is never invoked by preload.cjs`);
}
for (const ch of mainListeners) {
  if (!preloadSends.has(ch)) warnings.push(`[UnusedMainListener] ipcMain.on('${ch}') is never sent by preload.cjs`);
}

const missingBindings = new Map();
for (const u of rendererUsages) {
  if (!bridgePaths.has(u.path)) {
    if (!missingBindings.has(u.path)) missingBindings.set(u.path, []);
    missingBindings.get(u.path).push(`${u.file}:${u.line}`);
  }
}
for (const [bPath, locs] of missingBindings.entries()) {
  errors.push(`[Renderer->Preload] window.sakhi.${bPath}() missing in preload.cjs (${locs.slice(0, 3).join(', ')})`);
}

const strict = process.argv.includes('--strict');
console.log(`[verify-ipc] Main handles=${mainHandlers.size}, listeners=${mainListeners.size}, emits=${mainEmits.size}`);
console.log(`[verify-ipc] Preload invokes=${preloadInvokes.size}, sends=${preloadSends.size}, ons=${preloadOns.size}, bridgePaths=${bridgePaths.size}`);
console.log(`[verify-ipc] Renderer window.sakhi.* calls scanned=${rendererUsages.length}`);

if (warnings.length) {
  console.log(`\n[verify-ipc] Warnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  WARN: ${w}`);
}
if (errors.length) {
  console.error(`\n[verify-ipc] Errors (${errors.length}):`);
  for (const e of errors) console.error(`  FAIL: ${e}`);
  process.exit(1);
}
if (strict && warnings.length) {
  console.error(`\n[verify-ipc] Failing (--strict) due to ${warnings.length} warnings.`);
  process.exit(1);
}
console.log('\n[verify-ipc] PASS (0 missing bindings or broken IPC channels)');
