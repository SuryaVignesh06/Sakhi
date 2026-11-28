import { TMP, DIRS, PIN } from './trust-env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const SESSION = 'lock-alerts-desktop-session-token-0123456789';
process.env.SAKHI_DESKTOP_TOKEN = SESSION;
process.env.SAKHI_DATA_DIR = path.join(TMP, 'data');

const express = (await import('express')).default;
const { getAction, listActions } = await import('../remote/registry.js');

/* A lock stops every person — a paired phone included — and a wrong PIN is
   heard about on the phone.

   SAFETY: every remote action is replaced by a recorder before anything else
   is imported, and the file routes are only ever pointed at the temp world. */
const ran: string[] = [];
for (const a of listActions()) getAction(a.name)!.run = async () => { ran.push(a.name); return { summary: `recorded ${a.name}` }; };

const { api } = await import('../routes/index.js');
const { wrongPinNotice } = await import('../routes/connect.js');
const { errorHandler, guardRouter } = await import('../security/safeRoutes.js');
const { db } = await import('../db/client.js');
const { guard, setKnownFolders } = await import('../gateway/gateway.js');
const { updatePolicy, resetPolicyCache } = await import('../gateway/policy.js');
const { canLoosen } = await import('../gateway/catalog.js');
const { setAutonomy, getAutonomy } = await import('../tools/permissions.js');
const { setPin, verifyPin, onAuthFailure } = await import('../trust/pin.js');
const { lock, isLocked, unlock, issueProof } = await import('../trust/session.js');
const { remoteInputGate } = await import('../remote/screenInput.js');
const { queryAudit } = await import('../gateway/audit.js');
const { deviceBus } = await import('../remote/bus.js');
const { orchestrator } = await import('../orchestrator/orchestrator.js');
const { resetTrust, sleep } = await import('./trust-helpers.js');

let server: http.Server;
let base = '';
const devices = new Map<string, any>();
const actions = new Map<string, any>();
const hashOf = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const HOST = 'host-desktop';
const DESKTOP = { 'X-Sakhi-Session': SESSION };
const ALL = Object.fromEntries(['browser', 'keyboard', 'mouse', 'screen', 'screenshot', 'apps', 'files', 'clipboard', 'system', 'power', 'remote', 'media', 'security'].map((s) => [s, true]));

function addPhone(id: string, grants: Record<string, boolean> = ALL): Record<string, string> {
  const token = `tok-${id}-${crypto.randomUUID()}`;
  devices.set(id, { id, workspaceId: 'w', name: `Phone ${id}`, kind: 'mobile', platform: 'Android', revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), tokenHash: hashOf(token), tokenVersion: 1, permissions: JSON.stringify(grants) });
  /* As the encrypted channel forwards it: over loopback, marked, with the phone's token. */
  return { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'forwarded' };
}

before(async () => {
  devices.set(HOST, { id: HOST, name: 'This Desktop', kind: 'desktop', platform: 'win32', revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), tokenHash: null, permissions: '{}' });
  const empty = { findMany: async () => [], findUnique: async () => null, findFirst: async () => null, count: async () => 0, create: async () => ({}), update: async () => ({}), upsert: async () => ({}), delete: async () => ({}), deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }) };
  (db as any).raw = new Proxy({
    device: {
      ...empty,
      findUnique: async ({ where }: any) => [...devices.values()].find((d) => (where.id && d.id === where.id) || (where.tokenHash && d.tokenHash === where.tokenHash)) ?? null,
      findFirst: async () => devices.get(HOST),
      findMany: async () => [...devices.values()],
      update: async ({ where, data }: any) => { const d = devices.get(where.id); if (d) Object.assign(d, data); return d; },
    },
    remoteAction: {
      ...empty,
      create: async ({ data }: any) => { const row = { id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date(), result: null, prompt: null, error: null, ...data }; actions.set(row.id, row); return { ...row }; },
      findUnique: async ({ where }: any) => { const r = actions.get(where.id); return r ? { ...r } : null; },
      updateMany: async ({ where, data }: any) => { const r = actions.get(where.id); if (!r || where.state?.notIn?.includes(r.state)) return { count: 0 }; Object.assign(r, data, { updatedAt: new Date() }); return { count: 1 }; },
      update: async ({ where, data }: any) => Object.assign(actions.get(where.id), data, { updatedAt: new Date() }),
    },
  }, { get: (t: any, k: string) => t[k] ?? empty });
  for (const k of ['getSetting', 'recentMessages', 'logAgent', 'addMessage', 'setSetting']) (db as any)[k] = async () => null;
  (db as any).newConversation = async () => ({ id: 'c1' });
  setKnownFolders({ Documents: DIRS.docs, Downloads: DIRS.downloads });
  resetPolicyCache();
  updatePolicy({ restrictedPaths: [DIRS.vault], outsideScope: 'ask' }, canLoosen);

  guardRouter(api as never);
  const app = express();
  app.use(express.json());
  app.use('/api', api);
  app.use(errorHandler);
  server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

beforeEach(() => { resetTrust(); setAutonomy('assisted'); ran.length = 0; actions.clear(); });

async function call(method: string, p: string, headers: Record<string, string>, body?: unknown, raw?: Buffer) {
  const res = await fetch(`${base}${p}`, {
    method, signal: AbortSignal.timeout(8000),
    headers: { ...(raw ? { 'Content-Type': 'application/octet-stream' } : body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: (raw ?? (body !== undefined ? JSON.stringify(body) : undefined)) as never,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json };
}
const q = encodeURIComponent;
const lockNow = async () => { assert.equal((await setPin(PIN, { firstTime: true })).ok, true); assert.equal(lock().ok, true); assert.equal(isLocked(), true); };

/* ─── LOCKED MEANS LOCKED, FOR A PHONE TOO ────────────────────────── */

test('a locked Sakhi runs nothing for a paired phone: queued actions, files, the direct channel', async () => {
  await lockNow();
  const phone = addPhone('l1');
  const typed = await call('POST', '/connect/actions', phone, { action: 'input.type', params: { text: 'typed while locked' } });
  const power = await call('POST', '/connect/actions', phone, { action: 'power.shutdown', params: {}, confirmed: true });
  const list = await call('GET', `/connect/files/list?path=${q(DIRS.docs)}`, phone);
  const read = await call('GET', `/connect/files/content?path=${q(path.join(DIRS.docs, 'notes.txt'))}`, phone);
  await sleep(250);
  assert.deepEqual([typed.status, power.status, list.status, read.status], [403, 403, 403, 403]);
  assert.match(read.json?.error ?? '', /locked/i);
  assert.deepEqual(ran, [], 'a phone action executed while Sakhi was locked');

  const input = await guard({
    tool: 'remote', args: { events: [{ type: 'click', x: 0.5, y: 0.5 }] }, origin: 'router', channel: 'mobile:l1:direct',
    signal: new AbortController().signal, noPrompt: true,
    remote: { name: 'screen.control', title: 'Direct paired-device operation', permission: 'remote', risk: 'medium' } as never,
  });
  assert.equal(input.allowed, false);
  assert.equal(input.decision.reasonCode, 'LOCKED');
});

test('unlocked, the same phone works as before', async () => {
  const phone = addPhone('u1');
  const made = await call('POST', '/connect/actions', phone, { action: 'clipboard.write', params: { text: 'hello' } });
  assert.equal(made.status, 202);
  await sleep(250);
  assert.deepEqual(ran, ['clipboard.write']);
  assert.equal((await call('GET', `/connect/files/list?path=${q(DIRS.docs)}`, phone)).status, 200);
});

test('security settings cannot be widened on a locked Sakhi', async () => {
  await lockNow();
  assert.equal((await call('POST', '/autonomy', DESKTOP, { level: 'autonomous' })).status, 423);
  assert.equal((await call('POST', '/security/policy', DESKTOP, { approvedRoots: [DIRS.outside], restrictedPaths: [] })).status, 423);
  assert.equal(getAutonomy(), 'assisted');
});

/* ─── A ROUTE IS JUDGED AS THE ROUTE IT REACHES ───────────────────── */

test('spelling a phone route in capitals or with a trailing slash does not step round the gateway', async () => {
  const phone = addPhone('v1');
  const outside = path.join(DIRS.outside, 'other.txt');
  for (const route of ['/connect/files/content', '/connect/FILES/content', '/connect/files/Content', '/connect/files/content/']) {
    const r = await call('GET', `${route}?path=${q(outside)}`, phone);
    assert.equal(r.status, 403, `${route} served a file outside the approved folders`);
  }
  const src = path.join(DIRS.docs, 'variant-src.txt');
  fs.writeFileSync(src, 'fixture');
  for (const route of ['/connect/files/rename', '/connect/files/rename/', '/connect/files/RENAME']) {
    assert.equal((await call('POST', route, phone, { path: src, name: 'variant-renamed.txt' })).status, 403, route);
  }
  assert.equal(fs.existsSync(src), true);
  assert.equal((await call('POST', `/connect/files/Upload?path=${q(DIRS.docs)}&name=variant-up.txt`, phone, undefined, Buffer.from('x'))).status, 403);
  assert.equal(fs.existsSync(path.join(DIRS.docs, 'variant-up.txt')), false);
});

/* ─── THE IDLE LOCK ───────────────────────────────────────────────── */

test('the idle lock lands at once, even with a task running — the task is held back by the gateway, not the screen left open', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  let release: () => void = () => {};
  const busy = orchestrator.run(() => new Promise<{ text: string }>((r) => { release = () => r({ text: 'done' }); }), { channel: 'main' } as never);
  await sleep(30);
  const locked = await call('POST', '/trust/lock', DESKTOP, { reason: 'idle' });
  assert.equal(locked.status, 200);
  assert.equal(isLocked(), true, 'a running task kept the computer unlocked');
  release();
  await busy;
  assert.equal(isLocked(), true);
  /* And a request made now is held for the PIN rather than run. */
  const chat = await call('POST', '/chat', DESKTOP, { message: 'hello' });
  assert.equal(chat.json?.authRequired, true);
});

test('without a PIN there is nothing to lock with, and the idle lock says so', async () => {
  const r = await call('POST', '/trust/lock', DESKTOP, { reason: 'idle' });
  assert.equal(r.status, 400);
  assert.equal(isLocked(), false);
});

/* ─── A WRONG PIN REACHES THE PHONE ───────────────────────────────── */

/** A stand-in for a phone's open event stream. */
function connectPhone(deviceId: string) {
  const lines: string[] = [];
  const handlers: Record<string, () => void> = {};
  const res: any = { writeHead: () => {}, write: (s: string) => { lines.push(s); return true; }, on: (e: string, fn: () => void) => { handlers[e] = fn; }, end: () => {} };
  deviceBus.addSse(res, deviceId);
  const alerts = () => lines.filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).filter((e) => e.type === 'device.control' && e.command === 'alert');
  return { alerts, close: () => handlers.close?.() };
}

test('a wrong PIN is told to a connected phone at once, and never says what was typed', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  addPhone('n1');
  const phone = connectPhone('n1');
  const seen: number[] = [];
  const off = onAuthFailure((f) => seen.push(f.failures));
  const wrong = '135790';
  assert.equal((await verifyPin(wrong, 'unlock')).ok, false);
  await sleep(120);
  off();
  assert.deepEqual(seen, [1]);
  const got = phone.alerts();
  assert.equal(got.length, 1);
  assert.equal(got[0].payload.kind, 'wrong-pin');
  assert.match(got[0].payload.message, /wrong PIN was entered on your laptop \(attempt 1\)/);
  assert.equal(JSON.stringify(got).includes(wrong), false, 'the notice carried what was typed');
  assert.equal(JSON.stringify(got).includes(PIN), false);
  phone.close();
  /* A correct PIN tells nobody anything. */
  const quiet = connectPhone('n1');
  assert.equal((await verifyPin(PIN, 'unlock')).ok, true);
  await sleep(120);
  assert.equal(quiet.alerts().length, 0);
  quiet.close();
});

test('a phone that was not connected hears about it when it next connects', async () => {
  assert.equal((await setPin(PIN, { firstTime: true })).ok, true);
  addPhone('n2');
  assert.equal((await verifyPin('246801', 'unlock')).ok, false);
  await sleep(120);
  const phone = connectPhone('n2');
  assert.equal(phone.alerts().length, 0, 'delivered before the phone was listening');
  await sleep(1500);
  const got = phone.alerts();
  assert.equal(got.length, 1);
  assert.equal(got[0].payload.kind, 'wrong-pin');
  phone.close();
});

test('the notice names where it happened and how long further attempts are blocked', () => {
  const laptop = wrongPinNotice({ failures: 4, why: 'unlock', lockedForMs: 30_000, at: Date.now() });
  assert.match(laptop.title, /laptop/);
  assert.match(laptop.message, /attempt 4\)\. Further attempts are blocked for 30 seconds/);
  const phone = wrongPinNotice({ failures: 1, why: 'unlock (phone)', lockedForMs: 0, at: Date.now() });
  assert.match(phone.title, /paired phone/);
  assert.doesNotMatch(phone.message, /blocked/);
});

/* ─── THE LIVE MIRROR'S INPUT ─────────────────────────────────────── */

const mirrorRecords = (id: string) => queryAudit({ limit: 500 }).entries.filter((e) => e.operation === 'screen.control' && e.principal.id === id);

test('mirror input is a gateway decision for that phone, logged once per control window, not per tap', async () => {
  addPhone('m1', { remote: true });
  const gate = remoteInputGate('m1');
  assert.equal(await gate(), true);
  assert.equal(await gate(), true);
  assert.equal(await gate(), true);
  const records = mirrorRecords('m1');
  assert.equal(records.length, 1, 'one control window, one decision');
  assert.equal(records[0].decision, 'ALLOW');
  assert.equal(records[0].origin, 'remote-input');
  assert.equal(records[0].principal.kind, 'device');
});

test('mirror input is refused without the permission, for a revoked or unknown phone, and while locked', async () => {
  addPhone('m2', { remote: false, keyboard: true, mouse: true });
  assert.equal(await remoteInputGate('m2')(), false, 'input without "Screen mirroring & control"');
  assert.equal(mirrorRecords('m2')[0]?.reasonCode, 'DEVICE_SCOPE_MISSING');
  assert.equal(await remoteInputGate('never-paired')(), false);

  addPhone('m3', { remote: true });
  const gate = remoteInputGate('m3');
  assert.equal(await gate(), true);
  devices.get('m3').revokedAt = new Date();
  assert.equal(await remoteInputGate('m3')(), false, 'a revoked phone opened a new control window');

  addPhone('m4', { remote: true });
  const open = remoteInputGate('m4');
  assert.equal(await open(), true);
  await lockNow();
  assert.equal(await open(), false, 'a control window that was open survived the lock');
  assert.equal(await remoteInputGate('m4')(), false);
  assert.equal(unlock(issueProof('unlock')).ok, true);
  /* The lock count moved: the old window is void, and a new decision is taken. */
  const before = mirrorRecords('m4').length;
  assert.equal(await open(), true);
  assert.equal(mirrorRecords('m4').length, before + 1);
});

test('the mirror socket sends input only through that gate', () => {
  const stream = fs.readFileSync(path.resolve('src/remote/screenStream.ts'), 'utf8');
  const server = fs.readFileSync(path.resolve('src/index.ts'), 'utf8');
  /* The one place the socket applies input is behind both checks. */
  assert.match(stream, /m\.t === 'input'[\s\S]{0,240}Promise\.all\(\[v\.authorize\(\), v\.authorizeInput\(\)\]\)[\s\S]{0,160}applyScreenInput\(/);
  assert.equal((stream.match(/applyScreenInput\(/g) ?? []).length, 1, 'another input path was added to the mirror socket');
  assert.match(server, /remoteInputGate\(token \? device\.id : null\)/);
});
