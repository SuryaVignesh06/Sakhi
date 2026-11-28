import { TMP, PIN } from './trust-env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const SESSION = 'phone-power-desktop-session-token-0123456789';
process.env.SAKHI_DESKTOP_TOKEN = SESSION;
process.env.SAKHI_DATA_DIR = path.join(TMP, 'data');
process.env.SAKHI_APPROVAL_NOTICE_MS = '40';

const express = (await import('express')).default;
const { getAction, listActions } = await import('../remote/registry.js');

/* Locking and sleeping the laptop from the phone, the phone hearing that
   something is waiting for a yes, and the pairing QR never pointing at a VPN.

   SAFETY: every remote action is a recorder before anything else is imported
   — nothing here locks, sleeps or shuts down this computer. */
const ran: string[] = [];
for (const a of listActions()) getAction(a.name)!.run = async () => { ran.push(a.name); return { summary: `recorded ${a.name}` }; };

const { api } = await import('../routes/index.js');
const { errorHandler, guardRouter } = await import('../security/safeRoutes.js');
const { db } = await import('../db/client.js');
const { setPin } = await import('../trust/pin.js');
const { lock, isLocked } = await import('../trust/session.js');
const { setAutonomy, requestApproval, answerPermission } = await import('../tools/permissions.js');
const { deviceBus } = await import('../remote/bus.js');
const { networkFacts } = await import('../workspace/identity.js');
const { openSession, setPairingIdentity } = await import('../devices/pairing.js');
const { resetTrust, sleep } = await import('./trust-helpers.js');

let server: http.Server;
let base = '';
const devices = new Map<string, any>();
const actions = new Map<string, any>();
const sessions = new Map<string, any>();
const hashOf = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const HOST = 'host-desktop';
const ALL = Object.fromEntries(['browser', 'keyboard', 'mouse', 'screen', 'screenshot', 'apps', 'files', 'clipboard', 'system', 'power', 'remote', 'media', 'security'].map((s) => [s, true]));

function addPhone(id: string, grants: Record<string, boolean> = ALL): Record<string, string> {
  const token = `tok-${id}-${crypto.randomUUID()}`;
  devices.set(id, { id, workspaceId: 'w', name: `Phone ${id}`, kind: 'mobile', platform: 'Android', revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), tokenHash: hashOf(token), tokenVersion: 1, permissions: JSON.stringify(grants) });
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
    pairingSession: {
      ...empty,
      create: async ({ data }: any) => { const row = { id: crypto.randomUUID(), state: 'pending', claimName: null, claimKind: null, claimPlatform: null, hostConfirmed: false, clientConfirmed: false, ...data }; sessions.set(row.id, row); return row; },
    },
  }, { get: (t: any, k: string) => t[k] ?? empty });
  for (const k of ['getSetting', 'recentMessages', 'logAgent', 'addMessage', 'setSetting']) (db as any)[k] = async () => null;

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

async function call(method: string, p: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(`${base}${p}`, {
    method, signal: AbortSignal.timeout(8000),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json };
}
const lockNow = async () => { assert.equal((await setPin(PIN, { firstTime: true })).ok, true); assert.equal(lock().ok, true); assert.equal(isLocked(), true); };
const stateOf = (r: { json: any }) => actions.get(r.json?.action?.id)?.state;

function connectPhone(deviceId: string) {
  const lines: string[] = [];
  const handlers: Record<string, () => void> = {};
  const res: any = { writeHead: () => {}, write: (s: string) => { lines.push(s); return true; }, on: (e: string, fn: () => void) => { handlers[e] = fn; }, end: () => {} };
  deviceBus.addSse(res, deviceId);
  const alerts = () => lines.filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).filter((e) => e.type === 'device.control' && e.command === 'alert');
  return { alerts, close: () => handlers.close?.() };
}

/* ─── LOCK AND SLEEP FROM THE PHONE ───────────────────────────────── */

test('the phone locks the laptop at once — no approval waits at the computer, in any mode', async () => {
  const phone = addPhone('p1');
  for (const mode of ['assisted', 'manual'] as const) {
    setAutonomy(mode);
    ran.length = 0;
    const r = await call('POST', '/connect/actions', phone, { action: 'power.lock', params: {} });
    assert.equal(r.status, 202);
    await sleep(250);
    assert.deepEqual(ran, ['power.lock'], `lock waited for approval in ${mode} mode`);
    assert.equal(stateOf(r), 'completed');
  }
});

test('with Sakhi locked, the phone can still lock the laptop and put it to sleep — and nothing else', async () => {
  await lockNow();
  const phone = addPhone('p2');
  const locked = await call('POST', '/connect/actions', phone, { action: 'power.lock', params: {} });
  const slept = await call('POST', '/connect/actions', phone, { action: 'power.sleep', params: {} });
  const typed = await call('POST', '/connect/actions', phone, { action: 'input.type', params: { text: 'x' } });
  const off = await call('POST', '/connect/actions', phone, { action: 'power.shutdown', params: {} });
  await sleep(300);
  assert.deepEqual([locked.status, slept.status, typed.status, off.status], [202, 202, 403, 403]);
  assert.deepEqual(ran.sort(), ['power.lock', 'power.sleep']);
});

test('the lock exception does not stand in for the power permission', async () => {
  await lockNow();
  const phone = addPhone('p3', { ...ALL, power: false });
  const r = await call('POST', '/connect/actions', phone, { action: 'power.lock', params: {} });
  await sleep(200);
  assert.equal(r.status, 403);
  assert.deepEqual(ran, []);
});

test('a paired phone can ask whether Sakhi is locked and whether an owner PIN is configured', async () => {
  const plain = addPhone('p4', { ...ALL, security: false });
  const owner = addPhone('p5');
  assert.deepEqual((await call('GET', '/connect/lock-state', plain)).json, { locked: false, canUnlock: false, pinSet: false });
  await lockNow();
  assert.deepEqual((await call('GET', '/connect/lock-state', plain)).json, { locked: true, canUnlock: true, pinSet: true });
  assert.deepEqual((await call('GET', '/connect/lock-state', owner)).json, { locked: true, canUnlock: true, pinSet: true });
  assert.equal((await call('GET', '/connect/lock-state', {})).status, 401);
});

/* ─── SOMETHING WAITING FOR A YES REACHES THE PHONE ───────────────── */

test('an approval left waiting is told to every phone — what it is only to the ones that may answer it — and withdrawn once answered', async () => {
  addPhone('a1');
  addPhone('a2', { ...ALL, security: false });
  const owner = connectPhone('a1');
  const other = connectPhone('a2');
  const ask = requestApproval({ tool: 'filesystem', reason: 'Delete report.docx. Shall I go ahead?', signal: new AbortController().signal, binding: 'b1', ttlMs: 60_000, autoEligible: false, risk: 'high' });
  await sleep(200);
  const [o] = owner.alerts().filter((e) => e.payload.kind === 'approval');
  const [x] = other.alerts().filter((e) => e.payload.kind === 'approval');
  assert.equal(o.payload.canApprove, true);
  assert.match(o.payload.message, /Delete report\.docx/);
  assert.equal(x.payload.canApprove, false);
  assert.doesNotMatch(x.payload.message, /report\.docx/, 'a phone that may not oversee was told what was asked');

  assert.equal(answerPermission(o.payload.id, false).ok, true);
  assert.equal((await ask).status, 'denied');
  await sleep(50);
  assert.ok(owner.alerts().some((e) => e.payload.kind === 'approval-resolved' && e.payload.id === o.payload.id));
  owner.close(); other.close();
});

test('an approval answered within a few seconds at the computer never reaches a phone', async () => {
  addPhone('a3');
  const phone = connectPhone('a3');
  const ask = requestApproval({ tool: 'filesystem', reason: 'Quick one', signal: new AbortController().signal, binding: 'b2', ttlMs: 60_000, autoEligible: false });
  const id = (await import('../tools/permissions.js')).listPending()[0].id;
  answerPermission(id, true);
  await ask;
  await sleep(150);
  assert.equal(phone.alerts().length, 0);
  phone.close();
});

test('a phone not connected when an approval was raised hears of it when it connects, unless it was answered meanwhile', async () => {
  addPhone('a4');
  const ask = requestApproval({ tool: 'filesystem', reason: 'Later', signal: new AbortController().signal, binding: 'b3', ttlMs: 60_000, autoEligible: false });
  await sleep(150);
  const phone = connectPhone('a4');
  await sleep(1400);
  const [held] = phone.alerts().filter((e) => e.payload.kind === 'approval');
  assert.ok(held, 'the waiting approval was not delivered on connect');
  phone.close();
  answerPermission(held.payload.id, false);
  await ask;
  const again = connectPhone('a4');
  await sleep(1400);
  assert.equal(again.alerts().filter((e) => e.payload.kind === 'approval').length, 0, 'an answered approval was delivered later');
  again.close();
});

/* ─── WHICH ADDRESS THE QR CARRIES ────────────────────────────────── */

const nic = (address: string, mac = '18:93:41:8d:5f:8b') => [{ address, family: 'IPv4', internal: false, mac, netmask: '255.255.255.0', cidr: `${address}/24` }];

test('a VPN adapter is never mistaken for the wifi', () => {
  const n = networkFacts({
    'HotspotShield WinTun': nic('100.127.255.253', '00:00:00:00:00:00'),
    'Wi-Fi': nic('192.168.60.35'),
    'vEthernet (WSL)': nic('172.20.0.1'),
  } as never);
  assert.deepEqual(n.lan, ['192.168.60.35']);
  assert.deepEqual(n.tunnel, ['100.127.255.253']);
  assert.equal(n.vpn, 'HotspotShield WinTun');
  assert.deepEqual(networkFacts({ 'Wi-Fi': nic('10.1.2.3'), Ethernet: nic('192.168.1.9') } as never).lan, ['192.168.1.9', '10.1.2.3']);
});

test('with only a VPN up, there is no QR and the session says why', async () => {
  const real = os.networkInterfaces;
  setPairingIdentity({ port: 3008, key: 'k'.repeat(87), fingerprint: 'TEST-FP' });
  try {
    (os as any).networkInterfaces = () => ({ 'HotspotShield WinTun': nic('100.127.255.253', '00:00:00:00:00:00') });
    const vpnOnly = await openSession();
    assert.equal(vpnOnly.url, null);
    assert.deepEqual(vpnOnly.network, { reach: 'vpn-only', vpn: 'HotspotShield WinTun' });

    (os as any).networkInterfaces = () => ({ 'HotspotShield WinTun': nic('100.127.255.253', '00:00:00:00:00:00'), 'Wi-Fi': nic('192.168.60.35') });
    const both = await openSession();
    assert.match(both.url ?? '', /^sakhi:\/\/pair\?h=192\.168\.60\.35,100\.127\.255\.253&p=3008&/);
    assert.equal(both.network.reach, 'lan');

    (os as any).networkInterfaces = () => ({});
    assert.deepEqual((await openSession()).network, { reach: 'none', vpn: null });
  } finally {
    (os as any).networkInterfaces = real;
    setPairingIdentity(null);
  }
});
