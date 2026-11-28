import './trust-env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { WebSocketServer } from 'ws';
import { desktopIdentity, startLan, TUNNEL_HEADER, type LanListener } from '../connect/channel/lan.js';
import * as proto from '../connect/channel/protocol.js';
import { desktopAuthenticated } from '../security/localAuth.js';
import { isLocalRequest } from '../gateway/principal.js';
import { authenticate, tokenFrom, DEVICE_IDLE_MS } from '../devices/registry.js';
import { db } from '../db/client.js';
/* The phone's own client code, loaded from the frontend tree as it is — the
   same module the app bundles. Imported by URL because the server project
   does not (and should not) compile the frontend. */
interface Pin { origin: string; key: string }
type ChannelError = Error & { code: string };
const client: any = await import(new URL('../../../src/connect/secure/channel.ts', import.meta.url).href);
const { Channel, ChannelError, installSecureFetch, SecureEventSource } = client as { Channel: any; ChannelError: any; installSecureFetch: (get: () => Pin | null) => void; SecureEventSource: any };

/* The Sakhi Secure Channel, end to end: the real network listener, the real
   phone-side client code, real sockets. The API behind it is a stand-in that
   records exactly what reaches it. */

const TOKEN = 'device-token-fixture-7d1f0c';
const SECRET_TEXT = 'my-pin-is-in-this-request-body-582039';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let apiServer: http.Server;
let apiPort = 0;
let lan: LanListener;
let pin: Pin;
let valid = new Set([TOKEN]);
const seen: { method: string; path: string; headers: http.IncomingHttpHeaders; body: string; local: boolean; desktop: boolean }[] = [];
const sseClients = new Set<http.ServerResponse>();
const innerSockets: { auth?: string; tunnel: boolean; url: string }[] = [];

before(async () => {
  const app = express();
  app.use(express.raw({ type: '*/*', limit: '40mb' }));
  app.get('/api/stream', (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.status(401).json({ error: 'no' }); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': connected\n\n');
    sseClients.add(res);
    res.on('close', () => sseClients.delete(res));
  });
  app.all('/api/*', (req, res) => {
    seen.push({
      method: req.method, path: req.originalUrl, headers: req.headers, body: Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '',
      /* What the real API's own checks conclude about a forwarded request. */
      local: isLocalRequest(req), desktop: desktopAuthenticated(req),
    });
    if (req.path === '/api/binary') { res.type('application/octet-stream').send(Buffer.from([0, 255, 1, 254, 2])); return; }
    if (req.path === '/api/empty') { res.status(204).end(); return; }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.status(401).json({ error: 'A device token is required.' }); return; }
    res.json({ ok: true, echo: Buffer.isBuffer(req.body) ? req.body.toString('utf8') : null });
  });
  apiServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  apiServer.on('upgrade', (req, socket, head) => {
    innerSockets.push({ auth: req.headers.authorization, tunnel: req.headers[TUNNEL_HEADER] !== undefined, url: req.url ?? '' });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (m, isBinary) => ws.send(isBinary ? m : `echo:${m.toString()}`, { binary: isBinary }));
      ws.send('hello');
    });
  });
  await new Promise<void>((r) => apiServer.listen(0, '127.0.0.1', () => r()));
  apiPort = (apiServer.address() as AddressInfo).port;

  lan = await startLan({ port: 0, host: '127.0.0.1', targetPort: apiPort, revalidateMs: 60, authenticate: async (t) => (valid.has(t) ? { id: 'phone-1' } : null) });
  pin = { origin: `http://127.0.0.1:${lan.port}`, key: (await desktopIdentity()).key };
});

after(async () => {
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  await lan.close();
  apiServer.closeAllConnections?.();
  await new Promise((r) => apiServer.close(r));
});

const auth = { authorization: `Bearer ${TOKEN}` };

/** A network attacker's view: forwards everything and keeps a copy; may tamper. */
async function relay(tamper?: (path: string, body: Buffer, dir: 'up' | 'down') => Buffer) {
  const captured: { path: string; up: Buffer; down: Buffer }[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let up: Buffer = Buffer.concat(chunks);
    if (tamper) up = tamper(req.url ?? '', up, 'up');
    const r = await fetch(`${pin.origin}${req.url}`, { method: req.method, headers: { 'Content-Type': String(req.headers['content-type'] ?? 'application/octet-stream') }, body: req.method === 'POST' ? (up as unknown as BodyInit) : undefined });
    let down: Buffer = Buffer.from(await r.arrayBuffer());
    if (tamper) down = tamper(req.url ?? '', down, 'down');
    captured.push({ path: req.url ?? '', up, down });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/octet-stream' });
    res.end(down);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, captured, close: () => new Promise((r) => server.close(r)) };
}

/* ─── THE HANDSHAKE AUTHENTICATES THE DESKTOP ─────────────────────── */

test('a request travels encrypted, arrives intact, and is answered', async () => {
  seen.length = 0;
  const ch = new Channel(pin);
  const r = await ch.fetch('/api/echo?x=1', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'X-Sakhi-Session': 'steal-the-desktop' }, body: JSON.stringify({ note: SECRET_TEXT }) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, echo: JSON.stringify({ note: SECRET_TEXT }) });
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].method, seen[0].path, seen[0].headers['content-type']], ['POST', '/api/echo?x=1', 'application/json']);

  const bin = await ch.fetch('/api/binary', { headers: auth });
  assert.deepEqual([...new Uint8Array(await bin.arrayBuffer())], [0, 255, 1, 254, 2]);
  assert.equal((await ch.fetch('/api/empty', { headers: auth })).status, 204);
  /* An API refusal comes back as the API's own status, through the channel. */
  assert.equal((await ch.fetch('/api/echo')).status, 401);
});

test('a forwarded request is never mistaken for the desktop, and cannot carry the desktop\'s credential', async () => {
  seen.length = 0;
  process.env.SAKHI_DESKTOP_TOKEN ??= 'x';
  await new Channel(pin).fetch('/api/echo', { headers: { ...auth, 'X-Sakhi-Session': 'anything', Cookie: 'sakhi_session=anything', [TUNNEL_HEADER]: '' } });
  const got = seen[0];
  assert.notEqual(got.headers[TUNNEL_HEADER], undefined, 'the forwarded request is not marked');
  assert.equal(got.headers['x-sakhi-session'], undefined, 'a desktop session header was forwarded');
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.local, false, 'a phone\'s request was judged to be local to this computer');
  assert.equal(got.desktop, false, 'a phone\'s request was judged to be the desktop');

  /* The marker wins even over a correct desktop credential on loopback. */
  const { sessionFile } = await import('../security/localAuth.js');
  void sessionFile;
  assert.equal(desktopAuthenticated({ headers: { 'x-sakhi-tunnel': 'x', 'x-sakhi-session': process.env.SAKHI_DESKTOP_TOKEN }, socket: { remoteAddress: '127.0.0.1' } } as never), false);
  assert.equal(isLocalRequest({ ip: '127.0.0.1', headers: { 'x-sakhi-tunnel': 'x' } }), false);
  assert.equal(isLocalRequest({ ip: '127.0.0.1', headers: {} }), true);
});

test('a machine that is not the paired desktop gets nothing: no token, no request, no retry in the clear', async () => {
  /* An impostor at the address the phone trusts, with its own key, happy to complete a handshake. */
  const mine = await proto.newKeyPair(true);
  const S2 = await proto.publicRaw(mine.publicKey);
  const hits: { path: string; body: string }[] = [];
  const impostor = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    hits.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString('latin1') });
    if (req.url === '/sc/hello') {
      const { e } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const f = await proto.newKeyPair();
      const F = await proto.publicRaw(f.publicKey);
      const keys = await proto.serverKeys(mine.privateKey, f.privateKey, S2, proto.b64u.dec(e), F);
      const c = await proto.seal(keys.s2c, 's', keys.sid, 0, proto.T.CONFIRM, new Uint8Array(0), proto.utf8.enc(proto.CONFIRM_TEXT));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ v: 1, f: proto.b64u.enc(F), c: proto.b64u.enc(c) }));
      return;
    }
    res.writeHead(200); res.end('{}');
  });
  await new Promise<void>((r) => impostor.listen(0, '127.0.0.1', () => r()));
  const at = `http://127.0.0.1:${(impostor.address() as AddressInfo).port}`;
  try {
    const ch = new Channel({ origin: at, key: pin.key });          // the phone still pins the REAL desktop's key
    await assert.rejects(() => ch.fetch('/api/echo', { method: 'POST', headers: auth, body: SECRET_TEXT }), (e: ChannelError) => e.code === 'IDENTITY');
    await assert.rejects(() => ch.fetch('/api/echo', { headers: auth }), (e: ChannelError) => e.code === 'IDENTITY');
    assert.deepEqual([...new Set(hits.map((h) => h.path))], ['/sc/hello'], 'something other than the handshake was sent to an unverified machine');
    const everything = hits.map((h) => h.body).join('|');
    assert.equal(everything.includes(TOKEN), false, 'the device token was sent before the desktop was authenticated');
    assert.equal(everything.includes(SECRET_TEXT), false);
  } finally { await new Promise((r) => impostor.close(r)); }

  /* The real desktop, asked for by a phone that pinned some other key, says so — and that phone refuses too. */
  const stale = new Channel({ origin: pin.origin, key: proto.b64u.enc(S2) });
  await assert.rejects(() => stale.fetch('/api/echo', { headers: auth }), (e: ChannelError) => e.code === 'IDENTITY');
});

test('someone relaying the traffic sees only ciphertext, and cannot change it unnoticed', async () => {
  seen.length = 0;
  const tap = await relay();
  try {
    const ch = new Channel({ origin: tap.origin, key: pin.key });
    const r = await ch.fetch('/api/echo', { method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain' }, body: SECRET_TEXT });
    assert.equal((await r.json()).echo, SECRET_TEXT);
    const wire = tap.captured.map((c) => c.up.toString('latin1') + c.down.toString('latin1')).join('|');
    for (const leak of [TOKEN, SECRET_TEXT, 'Bearer', '/api/echo', 'authorization']) assert.equal(wire.includes(leak), false, `"${leak}" is readable on the wire`);
  } finally { await tap.close(); }

  /* Flip one bit of the request in flight: the desktop rejects it and the API never sees it. */
  seen.length = 0;
  const bad = await relay((p, body, dir) => { if (p === '/sc/call' && dir === 'up') { const b = Buffer.from(body); b[b.length - 5] ^= 1; return b; } return body; });
  try {
    await assert.rejects(() => new Channel({ origin: bad.origin, key: pin.key }).fetch('/api/echo', { headers: auth }), ChannelError);
    assert.equal(seen.length, 0, 'a tampered request reached the API');
  } finally { await bad.close(); }

  /* Flip one bit of the reply: the phone discards it rather than believing it. */
  const lied = await relay((p, body, dir) => { if (p === '/sc/call' && dir === 'down') { const b = Buffer.from(body); b[b.length - 3] ^= 1; return b; } return body; });
  try {
    await assert.rejects(() => new Channel({ origin: lied.origin, key: pin.key }).fetch('/api/echo', { headers: auth }), /could not be verified/);
  } finally { await lied.close(); }
});

test('a captured request cannot be replayed, and a reply cannot be swapped onto another request', async () => {
  seen.length = 0;
  const tap = await relay();
  let call: { up: Buffer; down: Buffer };
  try {
    await new Channel({ origin: tap.origin, key: pin.key }).fetch('/api/echo', { method: 'POST', headers: auth, body: 'approve card 1' });
    call = tap.captured.find((c) => c.path === '/sc/call')!;
  } finally { await tap.close(); }
  assert.equal(seen.length, 1);

  for (let i = 0; i < 3; i++) {
    const again = await fetch(`${pin.origin}/sc/call`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: call.up as unknown as BodyInit });
    assert.equal(again.status, 409, 'a replayed request was accepted');
    assert.deepEqual(await again.json(), { sc: 'REPLAY' });
  }
  assert.equal(seen.length, 1, 'a replayed request reached the API');

  /* Give the phone the (genuine, well-formed) reply to its first request as the answer to its second. */
  let n = 0;
  let first: Buffer | null = null;
  const swap = await relay((p, body, dir) => {
    if (p !== '/sc/call' || dir !== 'down') return body;
    n += 1;
    if (n === 1) { first = body; return body; }
    return first!;
  });
  try {
    const ch = new Channel({ origin: swap.origin, key: pin.key });
    assert.equal((await ch.fetch('/api/echo', { method: 'POST', headers: auth, body: 'one' })).status, 200);
    await assert.rejects(() => ch.fetch('/api/echo', { method: 'POST', headers: auth, body: 'two' }), /could not be verified/);
  } finally { await swap.close(); }
});

test('records made for one session, direction or type do not open as another', async () => {
  const a = await proto.newKeyPair(), b = await proto.newKeyPair(true), f = await proto.newKeyPair();
  const [E, S, F] = [await proto.publicRaw(a.publicKey), await proto.publicRaw(b.publicKey), await proto.publicRaw(f.publicKey)];
  const c = await proto.clientKeys(a.privateKey, E, S, F);
  const s = await proto.serverKeys(b.privateKey, f.privateKey, S, E, F);
  assert.deepEqual([...c.sid], [...s.sid]);
  const none = new Uint8Array(0);
  const rec = await proto.seal(c.c2s, 'c', c.sid, 7, proto.T.REQUEST, none, proto.utf8.enc('hi'));
  assert.equal(proto.utf8.dec((await proto.open(s.c2s, 'c', s.sid, none, rec)).plaintext), 'hi');
  await assert.rejects(() => proto.open(s.s2c, 'c', s.sid, none, rec));                       // other direction's key
  await assert.rejects(() => proto.open(s.c2s, 's', s.sid, none, rec));                       // other direction
  await assert.rejects(() => proto.open(s.c2s, 'c', new Uint8Array(16), none, rec));          // other session
  await assert.rejects(() => proto.open(s.c2s, 'c', s.sid, proto.seqBytes(1), rec));          // other binding
  const retyped = Uint8Array.from(rec); retyped[0] = proto.T.WS_TEXT;
  await assert.rejects(() => proto.open(s.c2s, 'c', s.sid, none, retyped));                   // type is authenticated
  const renumbered = Uint8Array.from(rec); renumbered[8] ^= 1;
  await assert.rejects(() => proto.open(s.c2s, 'c', s.sid, none, renumbered));                // so is the sequence number
  await assert.rejects(() => proto.importPublic(new Uint8Array(65).fill(4)));                 // not a point on the curve

  const w = new proto.ReplayWindow(8);
  assert.deepEqual([1, 3, 2, 3, 1, 0, 40, 31, 33, 40].map((n) => w.accept(n)), [true, true, true, false, false, false, true, false, true, false]);
  assert.match(await proto.fingerprint(S), /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
  assert.notEqual(await proto.fingerprint(S), await proto.fingerprint(E));
});

test('only the API is reachable through the channel, and nothing but the channel is reachable from the network', async () => {
  seen.length = 0;
  const ch = new Channel(pin);
  for (const p of ['/sc/key', '/api/sc/hello', '/api/../etc', '/desktop-login', '/events', 'http://169.254.169.254/latest', '/api/echo\r\nx-sakhi-session: y']) {
    const r = await ch.request('GET', p, auth);
    assert.equal(r.status, 404, p);
  }
  assert.equal(seen.length, 0, 'a path outside the API was forwarded');

  /* Straight at the listener, no channel: there is no API here to talk to. */
  for (const [m, p] of [['GET', '/api/health'], ['GET', '/api/trust/status'], ['POST', '/api/chat'], ['GET', '/api/events'], ['POST', '/api/connect/pair/claim'], ['GET', '/']] as const) {
    const r = await fetch(`${pin.origin}${p}`, { method: m, headers: auth });
    assert.equal(r.status, 404, `${m} ${p} answered on the network listener`);
  }
  assert.equal(seen.length, 0);
  /* The one thing it says in the clear is the public half of its key. */
  const key = await (await fetch(`${pin.origin}/sc/key`)).json();
  assert.deepEqual([key.key, key.fingerprint], [pin.key, (await desktopIdentity()).fingerprint]);
  assert.equal(JSON.stringify(key).includes('pkcs8'), false);
  /* And a session id with no keys behind it is worth nothing. */
  assert.equal((await fetch(`${pin.origin}/sc/call`, { method: 'POST', body: new Uint8Array(64) })).status, 401);
});

test('the desktop\'s private key is sealed on disk, and the same identity comes back after a restart', async () => {
  const { trustFile, readProtected } = await import('../trust/vault.js');
  const raw = fs.readFileSync(trustFile('connect-identity.vault'));
  assert.equal(raw.subarray(0, 14).toString(), 'SAKHI-TRUST-1\n');
  assert.equal(raw.includes(Buffer.from('pkcs8')), false, 'the identity key is on disk unsealed');
  const stored = readProtected('connect-identity.vault', (v): v is { pub: string } => typeof (v as { pub?: unknown })?.pub === 'string');
  assert.equal(stored.state === 'ok' && stored.value.pub, pin.key);
});

test('a session the desktop has forgotten is re-established, without the request being lost or sent in the clear', async () => {
  seen.length = 0;
  const ch = new Channel(pin);
  assert.equal((await ch.fetch('/api/echo', { headers: auth })).status, 200);
  lan.dropAll();                                    // as after a desktop restart
  const r = await ch.fetch('/api/echo', { method: 'POST', headers: auth, body: 'after restart' });
  assert.equal((await r.json()).echo, 'after restart');
  assert.equal(seen.filter((s) => s.body === 'after restart').length, 1, 'the retried request ran twice');
});

/* ─── STREAMS AND SOCKETS ─────────────────────────────────────────── */

const pushSse = (data: unknown) => { for (const r of sseClients) r.write(`data: ${JSON.stringify(data)}\n\n`); };

test('an event stream comes through the channel, with the token in a header and nothing in a URL', async () => {
  const got: string[] = [];
  let opened = 0, errors = 0;
  const es = new SecureEventSource(new Channel(pin), '/api/stream', () => auth, 50);
  es.onopen = () => { opened++; };
  es.onmessage = (ev: { data: string }) => got.push(ev.data);
  es.onerror = () => { errors++; };
  for (let i = 0; i < 100 && !sseClients.size; i++) await sleep(10);
  pushSse({ n: 1 }); pushSse({ n: 2, text: SECRET_TEXT });
  for (let i = 0; i < 100 && got.length < 2; i++) await sleep(10);
  assert.deepEqual(got.map((g) => JSON.parse(g).n), [1, 2]);
  assert.equal(opened, 1);

  /* The device is revoked: the stream it already holds is closed. */
  lan.dropDevice('phone-1');
  for (let i = 0; i < 100 && !errors; i++) await sleep(10);
  assert.ok(errors >= 1, 'a revoked device kept its open stream');
  es.close();
  await sleep(80);
});

test('a stream opened by a token that later stops being valid is closed without waiting for a new request', async () => {
  let ended = false;
  const stop = new Channel(pin).stream('/api/stream', auth, { data: () => {}, end: () => { ended = true; } });
  for (let i = 0; i < 100 && !sseClients.size; i++) await sleep(10);
  assert.equal(ended, false);
  valid = new Set();                                 // expired, or revoked in the database
  for (let i = 0; i < 100 && !ended; i++) await sleep(10);
  valid = new Set([TOKEN]);
  assert.equal(ended, true, 'the stream outlived the session that opened it');
  stop();
});

test('a stream without a valid token delivers the API\'s refusal and no events', async () => {
  let status = 0, data = 0;
  await new Promise<void>((resolve) => {
    new Channel(pin).stream('/api/stream', { authorization: 'Bearer nope' }, { open: (s: number) => { status = s; }, data: () => { data++; }, end: () => resolve() });
  });
  assert.equal(status, 401);
});

test('a socket is bridged with its token in a header; frames are encrypted both ways; revocation closes it', async () => {
  innerSockets.length = 0;
  const ws = new Channel(pin).socket('/screen-stream', { w: '720', token: 'in-the-url' }, auth);
  const got: (string | number[])[] = [];
  let closed = false;
  ws.onmessage = (ev: { data: string | ArrayBuffer }) => got.push(typeof ev.data === 'string' ? ev.data : [...new Uint8Array(ev.data)]);
  ws.onclose = () => { closed = true; };
  await new Promise<void>((r) => { ws.onopen = () => r(); });
  ws.send('ping');
  ws.send(new Uint8Array([9, 8, 7]));
  for (let i = 0; i < 100 && got.length < 3; i++) await sleep(10);
  assert.deepEqual(got, ['hello', 'echo:ping', [9, 8, 7]]);
  assert.deepEqual([innerSockets[0].auth, innerSockets[0].tunnel, innerSockets[0].url], [`Bearer ${TOKEN}`, true, '/screen-stream?w=720'], 'the token did not arrive in a header, or arrived in the URL');

  lan.dropDevice('phone-1');
  for (let i = 0; i < 100 && !closed; i++) await sleep(10);
  assert.equal(closed, true, 'a revoked device kept its socket');

  /* No token: the API refuses the upgrade, and the phone just sees it close. */
  const none = new Channel(pin).socket('/device-events', {}, {});
  let noneOpened = false;
  await new Promise<void>((r) => { none.onopen = () => { noneOpened = true; }; none.onclose = () => r(); });
  assert.equal(noneOpened, false);
  /* And only the two known sockets can be asked for. */
  const other = new Channel(pin).socket('/events' as never, {}, auth);
  await new Promise<void>((r) => { other.onclose = () => r(); });
});

/* ─── THE APP CANNOT GO ROUND IT ──────────────────────────────────── */

test('with the secure fetch installed, the desktop is only ever reached through the channel, and plain HTTP to the network is refused', async () => {
  seen.length = 0;
  const real = globalThis.fetch;
  installSecureFetch(() => pin);
  try {
    const r = await fetch(`${pin.origin}/api/echo`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: '{"a":1}' });
    assert.deepEqual(await r.json(), { ok: true, echo: '{"a":1}' });
    assert.notEqual(seen[0].headers[TUNNEL_HEADER], undefined, 'the request did not go through the channel');
    const viaRequest = await fetch(new Request(`${pin.origin}/api/echo`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: 'from a Request' }));
    assert.equal((await viaRequest.json()).echo, 'from a Request');

    for (const url of ['http://192.168.1.20:3007/api/connect/devices', 'http://10.0.0.5:3008/api/stt', 'http://desktop.local:3007/api/chat']) {
      await assert.rejects(() => fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } }), /unencrypted/);
    }
  } finally { globalThis.fetch = real; }
});

/* The failure that kept every phone from pairing: the app's entry wrapped
   `fetch` so that requests to the computer were sent credentialed, with the
   device token as a header — and the channel's own records went out through
   that wrapper. A WebView cannot accept the listener's `Allow-Origin: *`
   reply to a credentialed request, so the handshake failed on a wifi that was
   working, and the token was headed for the network outside the ciphertext.
   Node's fetch has no CORS, which is why nothing here noticed. */
test('the channel\'s own records carry no credential, even when the app decorates every request to the computer', async () => {
  seen.length = 0;
  const real = globalThis.fetch;
  const outer: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  const tap = http.createServer(async (req, res) => {
    outer.push({ path: req.url ?? '', headers: req.headers });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const r = await real(`${pin.origin}${req.url}`, { method: req.method, headers: { 'Content-Type': String(req.headers['content-type'] ?? 'application/octet-stream') }, body: req.method === 'POST' ? (Buffer.concat(chunks) as unknown as BodyInit) : undefined });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/octet-stream' });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => tap.listen(0, '127.0.0.1', () => r()));
  const viaTap: Pin = { origin: `http://127.0.0.1:${(tap.address() as AddressInfo).port}`, key: pin.key };

  /* What the desktop build does to requests bound for its own API (src/main.tsx). */
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    real(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), Authorization: `Bearer ${TOKEN}`, Cookie: 'sakhi_session=desktop' }, credentials: 'include' })) as typeof fetch;
  delete (globalThis as { __sakhiSecureFetch?: boolean }).__sakhiSecureFetch;
  (installSecureFetch as (get: () => Pin | null, token: () => string | null) => void)(() => viaTap, () => TOKEN);
  try {
    /* A call that names no device, like most of the app's: the token is added — to the request inside. */
    const r = await fetch(`${viaTap.origin}/api/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":2}' });
    assert.deepEqual(await r.json(), { ok: true, echo: '{"a":2}' });
    assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(outer.some((o) => o.path === '/sc/hello') && outer.some((o) => o.path === '/sc/call'), 'the request did not travel as channel records');
    for (const o of outer) {
      assert.equal(o.headers.authorization, undefined, `${o.path} carried the device token outside the ciphertext`);
      assert.equal(o.headers.cookie, undefined, `${o.path} carried a cookie`);
    }
  } finally {
    globalThis.fetch = real;
    tap.closeAllConnections?.();
    await new Promise((r) => tap.close(r));
  }

  /* And said outright on every record, whatever carries it. */
  const sent: RequestInit[] = [];
  const spy = ((input: RequestInfo | URL, init?: RequestInit) => { sent.push(init ?? {}); return real(input, init); }) as typeof fetch;
  const ch = new Channel(pin, spy);
  await ch.fetch('/api/echo', { method: 'POST', headers: auth, body: 'x' });
  const stop = ch.stream('/api/stream', auth, { data() {}, end() {} });
  await sleep(150);
  stop();
  assert.ok(sent.length >= 3, 'the handshake, a call and a stream were expected');
  for (const init of sent) assert.equal(init.credentials, 'omit');

  /* The phone build must not put the desktop's wrapper back around fetch. */
  const entry = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/main.tsx'), 'utf8');
  assert.match(entry, /if \(isPackaged\(\)\) \{[\s\S]*?installSecureFetch\([\s\S]*?\} else \{[\s\S]*?credentials: 'include'/, 'src/main.tsx decorates fetch in the phone app again');
});

test('an encrypted socket can be listened to for its close, like the socket it stands in for', async () => {
  const s = new Channel(pin).socket('/device-events', {}, auth);
  await new Promise<void>((r) => { s.onopen = () => r(); });
  let assigned = 0, listened = 0;
  s.onclose = () => { assigned++; };
  s.addEventListener('close', () => { listened++; });
  s.close();
  assert.deepEqual([assigned, listened], [1, 1]);
});

/* ─── TOKENS ──────────────────────────────────────────────────────── */

test('a device token is read from the Authorization header only — never from a URL', () => {
  assert.equal(tokenFrom({ headers: { authorization: 'Bearer abc' }, query: {} }), 'abc');
  assert.equal(tokenFrom({ headers: {}, query: { token: 'abc' } }), undefined, 'a token in the query string was accepted');
  for (const f of ['../../../src/connect/api.ts', '../../../src/mobile/ScreenTab.tsx', '../../../src/mobile/FilesTab.tsx', '../../../src/mobile/useCommand.ts']) {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, f), 'utf8');
    assert.doesNotMatch(src, /[?&]token=/, `${path.basename(f)} still puts a token in a URL`);
  }
});

test('a device session expires when unused, and a revoked device does not authenticate', async (t) => {
  const original = db.raw;
  t.after(() => { (db as any).raw = original; });
  const rows: Record<string, any> = {};
  (db as any).raw = { device: { findUnique: async ({ where }: any) => Object.values(rows).find((r: any) => r.tokenHash === where.tokenHash) ?? null, update: async () => ({}) } };
  const crypto = await import('node:crypto');
  const mk = (id: string, token: string, extra: object) => { rows[id] = { id, name: id, kind: 'mobile', platform: 'Android', permissions: '{}', revokedAt: null, createdAt: new Date(), lastSeenAt: new Date(), tokenHash: crypto.createHash('sha256').update(token).digest('hex'), ...extra }; };
  mk('fresh', 'tok-fresh', {});
  mk('stale', 'tok-stale', { lastSeenAt: new Date(Date.now() - DEVICE_IDLE_MS - 60_000) });
  mk('gone', 'tok-gone', { revokedAt: new Date() });
  assert.equal((await authenticate('tok-fresh'))?.id, 'fresh');
  assert.equal(await authenticate('tok-stale'), null, 'a session unused past its limit still authenticated');
  assert.equal(await authenticate('tok-gone'), null);
  assert.equal(await authenticate('tok-unknown'), null);
  assert.equal(await authenticate(undefined), null);
});

test('the protocol file is identical on both sides', () => {
  const server = fs.readFileSync(path.resolve(import.meta.dirname, '../connect/channel/protocol.ts'), 'utf8').replace(/\r\n/g, '\n');
  const client = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/connect/secure/protocol.ts'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(client, server, 'server/src/connect/channel/protocol.ts and src/connect/secure/protocol.ts have drifted apart');
});
