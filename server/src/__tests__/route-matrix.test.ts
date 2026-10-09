import { TMP } from './trust-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const SESSION = 'matrix-desktop-session-token-0123456789abcd';
process.env.SAKHI_DESKTOP_TOKEN = SESSION;
process.env.SAKHI_DATA_DIR = path.join(TMP, 'data');

const express = (await import('express')).default;
const { api } = await import('../routes/index.js');
const { connect } = await import('../routes/connect.js');
const { security } = await import('../routes/security.js');
const { trust } = await import('../routes/trust.js');
const { connectSecurity } = await import('../routes/connectSecurity.js');
const { errorHandler, guardRouter } = await import('../security/safeRoutes.js');
const { db } = await import('../db/client.js');
const { hub } = await import('../events/emitter.js');
const { onDeviceChanged, revokeDevice } = await import('../devices/registry.js');
const { deviceBus } = await import('../remote/bus.js');

/* Every route the API registers, asked for by callers who should not get it.
   The list of routes is read from the router itself, so a route added later
   is covered without anyone remembering to add it here. */

let server: http.Server;
let base = '';
const devices = new Map<string, any>();
const hashOf = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const HOST = 'host-desktop';

function addPhone(id: string, grants: Record<string, boolean>): string {
  const token = `tok-${id}-${crypto.randomUUID()}`;
  devices.set(id, { id, workspaceId: 'w', name: `Phone ${id}`, kind: 'mobile', platform: 'Android', revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), tokenHash: hashOf(token), tokenVersion: 1, permissions: JSON.stringify(grants) });
  return token;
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
      update: async ({ where, data }: any) => { const d = devices.get(where.id); if (d) Object.assign(d, { ...data, tokenVersion: 2 }); return d; },
    },
  }, { get: (t: any, k: string) => t[k] ?? empty });
  for (const k of ['getSetting', 'recentMessages', 'logAgent', 'addMessage']) (db as any)[k] = async () => null;
  (db as any).newConversation = async () => ({ id: 'c1' });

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

interface Route { method: string; path: string }
function routes(): Route[] {
  const mounts = new Map<unknown, string>([[connect, '/connect'], [security, '/security'], [trust, '/trust'], [connectSecurity, '/connect/security']]);
  const out: Route[] = [];
  const walk = (router: any, prefix: string) => {
    for (const layer of router.stack) {
      if (layer.route) {
        const p = typeof layer.route.path === 'string' ? layer.route.path : '/artifacts/x.png';
        for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: `${prefix}${p}`.replace(/:[A-Za-z]+/g, 'x') });
      } else if (layer.handle?.stack) walk(layer.handle, mounts.has(layer.handle) ? (prefix === '/connect' ? '/connect/security' : mounts.get(layer.handle)!) : prefix);
    }
  };
  walk(api, '');
  return out;
}

async function status(r: Route, headers: Record<string, string>): Promise<number> {
  try {
    const res = await fetch(`${base}${r.path}`, {
      method: r.method, signal: AbortSignal.timeout(2500),
      headers: { ...(r.method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: r.method === 'GET' || r.method === 'HEAD' ? undefined : '{}',
    });
    void res.body?.cancel().catch(() => {});
    return res.status;
  } catch { return 0; }       // it held the connection open: a stream was started
}

/* What anyone may reach with no credential at all: liveness, and the pairing
   handshake (which is useless without the code on the desktop's screen and
   the desktop pressing Connect). */
const PUBLIC = new Set(['GET /health', 'POST /connect/pair/claim', 'POST /connect/pair/confirm', 'POST /connect/pair/collect', 'GET /connect/pair/session/x']);
/* What a paired phone may reach outside /connect: speech, and the read-only lists its composer shows. */
const PHONE_OK = /^(GET \/(health|providers|providers\/x\/models|models|voices|speech\/status)|POST \/(stt|tts|tts\/stream|speech\/preload))$/;

test('the route list is complete enough to mean something', () => {
  const all = routes();
  assert.ok(all.length > 150, `only ${all.length} routes found`);
  for (const must of ['GET /events', 'POST /chat', 'GET /conversations', 'GET /security/audit', 'POST /trust/auth/verify', 'GET /trust/status', 'GET /connect/stream', 'GET /connect/files/content', 'POST /connect/security/verify', 'GET /connect/chat/stream', 'GET /schedule', 'GET /projects']) {
    assert.ok(all.some((r) => `${r.method} ${r.path}` === must), `${must} is missing from the walk`);
  }
});

test('with no credential, no route answers — GET, event streams and downloads included', async () => {
  const leaks: string[] = [];
  for (const r of routes()) {
    const key = `${r.method} ${r.path}`;
    if (PUBLIC.has(key)) continue;
    const s = await status(r, {});
    if (s !== 401 && s !== 403) leaks.push(`${key} -> ${s || 'stream opened'}`);
  }
  assert.deepEqual(leaks, []);
});

test('a wrong, guessed or cross-origin session does not open the desktop\'s API', async () => {
  const sample = routes().filter((r) => !r.path.startsWith('/connect') && !PUBLIC.has(`${r.method} ${r.path}`)).filter((_, i) => i % 6 === 0);
  for (const headers of [{ 'X-Sakhi-Session': 'x'.repeat(SESSION.length) }, { Cookie: 'sakhi_session=nope' }, { 'X-Sakhi-Session': SESSION, Origin: 'http://evil.example' }, { Authorization: `Bearer ${SESSION}` }] as Record<string, string>[]) {
    for (const r of sample) {
      const s = await status(r, headers);
      assert.ok(s === 401 || s === 403, `${r.method} ${r.path} answered ${s} to ${Object.keys(headers).join('+')}`);
    }
  }
});

test('a paired phone — even one with every permission — reaches nothing of the desktop\'s own API', async () => {
  const all = Object.fromEntries(['browser', 'keyboard', 'mouse', 'screen', 'screenshot', 'apps', 'files', 'clipboard', 'system', 'power', 'remote', 'media', 'security'].map((s) => [s, true]));
  const token = addPhone('max', all);
  /* As the encrypted channel forwards it: over loopback, marked, with the phone's token. */
  const asPhone = { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'forwarded' };
  const leaks: string[] = [];
  for (const r of routes()) {
    const key = `${r.method} ${r.path}`;
    if (r.path.startsWith('/connect') || PHONE_OK.test(key)) continue;
    const s = await status(r, asPhone);
    if (s !== 401 && s !== 403) leaks.push(`${key} -> ${s || 'stream opened'}`);
  }
  assert.deepEqual(leaks, [], 'a phone reached a desktop-only route');

  /* And smuggling the desktop's credential through the tunnel does not help. */
  for (const key of ['GET /trust/status', 'GET /security/audit', 'POST /trust/lock', 'GET /conversations', 'GET /events', 'POST /chat', 'POST /autonomy', 'POST /security/policy']) {
    const [method, p] = key.split(' ');
    const s = await status({ method, path: p }, { ...asPhone, 'X-Sakhi-Session': SESSION });
    assert.ok(s === 401 || s === 403, `${key} answered ${s} to a tunnelled request carrying the desktop session`);
  }
  /* The same credential, not through the tunnel, is the desktop. */
  assert.equal(await status({ method: 'GET', path: '/trust/status' }, { 'X-Sakhi-Session': SESSION }), 200);
});

test('a phone gets only what its own permissions cover', async () => {
  const token = addPhone('plain', { media: true, system: true });
  const h = { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'forwarded' };
  for (const [key, want] of [
    ['GET /connect/files/list', 403], ['GET /connect/files/content', 403], ['POST /connect/files/upload', 403], ['DELETE /connect/files', 403],
    ['GET /connect/screen/frame', 403], ['POST /connect/screen/input', 403],
    ['GET /connect/security/status', 403], ['POST /connect/security/lock', 403], ['GET /connect/security/events', 403], ['POST /connect/security/verify', 403],
    ['GET /connect/chat/stream', 403], ['POST /connect/chat', 403],
    ['POST /connect/devices/x/permissions', 403],                 // only the desktop changes permissions
    ['POST /connect/devices/max/lock', 403], ['POST /connect/devices/max/control', 403], ['GET /connect/devices/max/lock-status', 403],   // another phone
    ['POST /connect/pair/session', 403],                          // pairing starts on the desktop
  ] as [string, number][]) {
    const [method, p] = key.split(' ');
    assert.equal(await status({ method, path: p }, h), want, key);
  }
  /* A screen-mirroring phone still has no files and no security controls. */
  const mirror = addPhone('mirror', { remote: true, screen: true, mouse: true, keyboard: true });
  const hm = { Authorization: `Bearer ${mirror}`, 'x-sakhi-tunnel': 'forwarded' };
  assert.equal(await status({ method: 'GET', path: '/connect/files/list' }, hm), 403);
  assert.equal(await status({ method: 'GET', path: '/connect/security/status' }, hm), 403);
});

test('a phone\'s chat stream carries its own turn and nothing else', async () => {
  const token = addPhone('chatty', { remote: true });
  addPhone('other', { remote: true });
  const res = await fetch(`${base}/connect/chat/stream?turnId=turn-1`, { headers: { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'forwarded' } });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  await reader.read();                                            // ": connected"
  hub.emit('response.chunk', { text: 'DESKTOP-PRIVATE' });                                  // the desktop's own conversation
  hub.emit('response.chunk', { text: 'OTHER-PHONE' }, 'mobile:other:turn-1');               // another phone, same turn id
  hub.emit('response.chunk', { text: 'OTHER-TURN' }, 'mobile:chatty:turn-2');               // this phone, another turn
  hub.emit('trust.changed', { state: 'LOCKED' });
  hub.emit('response.chunk', { text: 'MINE' }, 'mobile:chatty:turn-1');
  let text = '';
  for (let i = 0; i < 20 && !text.includes('MINE'); i++) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  assert.match(text, /MINE/);
  assert.doesNotMatch(text, /DESKTOP-PRIVATE|OTHER-PHONE|OTHER-TURN|LOCKED/, 'a phone was sent events that were not its own');
  /* No turn id, or one shaped to reach another channel: refused. */
  for (const q of ['', '?turnId=', '?turnId=a:b', '?turnId=../main']) {
    assert.equal(await status({ method: 'GET', path: `/connect/chat/stream${q}` }, { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'x' }), 400, q);
  }
});

test('revoking a phone stops its token at once and closes what it had open', async () => {
  const token = addPhone('leaving', { remote: true });
  const h = { Authorization: `Bearer ${token}`, 'x-sakhi-tunnel': 'forwarded' };
  const res = await fetch(`${base}/connect/stream`, { headers: h });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  await reader.read();
  assert.equal(deviceBus.isOnline('leaving'), true);
  const told: string[] = [];
  const off = onDeviceChanged((id) => told.push(id));
  /* The bus is closed by the same hook the running server registers. */
  const offBus = onDeviceChanged((id) => deviceBus.disconnect(id));

  assert.equal(await revokeDevice('leaving'), true);
  off(); offBus();
  assert.deepEqual(told, ['leaving']);
  let ended = false;
  for (let i = 0; i < 20 && !ended; i++) ended = (await reader.read()).done;
  assert.equal(ended, true, 'the revoked phone\'s open stream was left running');
  assert.equal(deviceBus.isOnline('leaving'), false);
  assert.equal(await status({ method: 'GET', path: '/connect/workspace' }, h), 401);
  assert.equal(await status({ method: 'GET', path: '/connect/stream' }, h), 401);
});

test('a database failure on a real route is a controlled 503, and the next request is served', async () => {
  const good = (db as any).raw;
  (db as any).raw = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => { const e: any = new Error('The table `main.CustomAgent` does not exist in the current database.'); e.name = 'PrismaClientKnownRequestError'; e.code = 'P2021'; throw e; } }) });
  const desk = { 'X-Sakhi-Session': SESSION };
  try {
    const r = await fetch(`${base}/agents/custom`, { headers: desk });       // the route that used to end the process
    const body = await r.json();
    assert.deepEqual([r.status, body.code], [503, 'STORAGE_UNAVAILABLE']);
    assert.doesNotMatch(JSON.stringify(body), /CustomAgent|Prisma|main\./);
    /* Authentication does not fall open when the device table cannot be read. */
    const noDb = await status({ method: 'GET', path: '/connect/workspace' }, { Authorization: 'Bearer anything', 'x-sakhi-tunnel': 'x' });
    assert.ok(noDb === 401 || noDb === 503, `a device request was answered ${noDb} while the device table was unreadable`);
  } finally { (db as any).raw = good; }
  assert.equal((await fetch(`${base}/agents/custom`, { headers: desk })).status, 200);
});
