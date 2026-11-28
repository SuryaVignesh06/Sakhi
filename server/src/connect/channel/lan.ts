import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { readProtected, writeProtected, logTrust } from '../../trust/vault.js';
import {
  b64u, CONFIRM_TEXT, exportPrivate, fingerprint, importPrivate, importPublic, newKeyPair, open, pack, publicRaw,
  ReplayWindow, seal, seqBytes, serverKeys, T, unpack, utf8,
} from './protocol.js';

/**
 * The only thing Sakhi exposes to the network.
 *
 * The API itself listens on 127.0.0.1 and nowhere else. A paired phone
 * reaches it through this listener, which speaks nothing but the Sakhi
 * Secure Channel (protocol.ts): a public key to pin, a handshake, and
 * encrypted records. Every request a phone makes arrives here as ciphertext,
 * is authenticated and decrypted, and is then replayed to the loopback API as
 * an ordinary request — marked as having come through the tunnel, so the API
 * never mistakes it for the desktop's own.
 *
 * Nothing here is an authorisation decision. A tunnelled request carries the
 * phone's device token like any other, and the API's own checks — device,
 * scope, lock, gateway — run exactly as they would have.
 */

/** Set on every request this listener forwards. Its presence can only ever reduce what a request may do. */
export const TUNNEL_HEADER = 'x-sakhi-tunnel';
export const viaTunnel = (req: { headers: Record<string, unknown> }): boolean => req.headers[TUNNEL_HEADER] !== undefined;

/* ─── THE DESKTOP'S IDENTITY ────────────────────────────────────────────
   One long-term P-256 key pair, made on first use and sealed with DPAPI in
   the gateway's own folder. Its public half is what a phone pins at pairing.
   If it is ever lost or reset, every phone's handshake fails closed and the
   phones have to be paired again — which is the correct outcome. */

const IDENTITY_FILE = 'connect-identity.vault';
interface StoredIdentity { v: 1; pkcs8: string; pub: string; createdAt: string }
const isIdentity = (v: unknown): v is StoredIdentity => {
  const x = v as StoredIdentity;
  return !!x && x.v === 1 && typeof x.pkcs8 === 'string' && typeof x.pub === 'string';
};

export interface Identity { priv: CryptoKey; pub: Uint8Array; key: string; fingerprint: string }
let identity: Promise<Identity> | null = null;

async function loadIdentity(create: boolean): Promise<Identity> {
  const stored = readProtected(IDENTITY_FILE, isIdentity);
  if (stored.state === 'unavailable') throw new Error('The desktop identity key cannot be read. Reset it from Devices to pair phones again.');
  let rec = stored.state === 'ok' ? stored.value : null;
  if (!rec) {
    if (!create) throw new Error('No desktop identity yet.');
    const pair = await newKeyPair(true);
    rec = { v: 1, pkcs8: b64u.enc(await exportPrivate(pair.privateKey)), pub: b64u.enc(await publicRaw(pair.publicKey)), createdAt: new Date().toISOString() };
    writeProtected(IDENTITY_FILE, rec);
    logTrust({ operation: 'connect.identity', risk: 'high', message: 'A desktop identity key was created for paired phones.' });
  }
  const pub = b64u.dec(rec.pub);
  return { priv: await importPrivate(b64u.dec(rec.pkcs8)), pub, key: rec.pub, fingerprint: await fingerprint(pub) };
}

export function desktopIdentity(): Promise<Identity> {
  identity ??= loadIdentity(true);
  identity.catch(() => { identity = null; });
  return identity;
}

/** Makes a new identity. Every paired phone's pin stops matching; the caller revokes them. */
export async function rotateIdentity(): Promise<Identity> {
  const pair = await newKeyPair(true);
  writeProtected(IDENTITY_FILE, { v: 1, pkcs8: b64u.enc(await exportPrivate(pair.privateKey)), pub: b64u.enc(await publicRaw(pair.publicKey)), createdAt: new Date().toISOString() } satisfies StoredIdentity);
  identity = null;
  for (const l of listeners) l.dropAll();
  logTrust({ operation: 'connect.identity.rotate', risk: 'high', message: 'The desktop identity key was reset. Phones must be paired again.' });
  return desktopIdentity();
}

/* ─── SESSIONS ──────────────────────────────────────────────────────── */

interface Session {
  id: string; sid: Uint8Array; c2s: CryptoKey; s2c: CryptoKey;
  recv: ReplayWindow; send: number; createdAt: number; usedAt: number;
  /** Long-lived things riding this session: streams and sockets. */
  open: Set<Tunnel>;
}
interface Tunnel { token?: string; deviceId?: string; close: () => void }

const IDLE_MS = 30 * 60_000;
const MAX_AGE_MS = 12 * 3_600_000;
const MAX_SESSIONS = 256;
const MAX_BODY = 32 * 1024 * 1024;
const FORWARDED = ['authorization', 'content-type', 'accept', 'range'];
const RETURNED = /^(content-type|content-range|content-disposition|accept-ranges|cache-control|x-screen-[\w-]+|retry-after)$/;

export interface LanOptions {
  port: number;
  host?: string;
  /** The loopback API this listener forwards to. */
  targetPort: number;
  /** Resolves a bearer token to a device id, or null. Asked when a long-lived tunnel opens and periodically after. */
  authenticate: (token: string) => Promise<{ id: string } | null>;
  revalidateMs?: number;
}

export interface LanListener {
  port: number;
  close(): Promise<void>;
  /** Ends every stream and socket a device has open. Called when it is revoked or its permissions change. */
  dropDevice(deviceId: string): void;
  dropAll(): void;
  sessions(): number;
}

const listeners = new Set<LanListener>();
/** For the API: close a device's live tunnels wherever they are. */
export function dropDeviceTunnels(deviceId: string) { for (const l of listeners) l.dropDevice(deviceId); }

const cors = (res: http.ServerResponse) => {
  /* No cookies, no ambient credentials: everything that matters is inside the ciphertext. */
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  /* A page asking a machine on the local network: newer WebViews want this said. */
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Cache-Control', 'no-store');
};
/** The Android app this computer was built with, offered to a phone that does not have it (or has an old one). */
const APK_FILE = path.resolve(process.cwd(), '..', 'apk', 'sakhi-debug.apk');

const PAIR_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sakhi</title>
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;box-sizing:border-box;background:#050508;color:#f5f5f7;font-family:system-ui,sans-serif;text-align:center}
h1{font-size:24px;margin:0}p{margin:0;max-width:330px;line-height:1.5;color:#b4b4c0;font-size:15px}
a{display:block;width:100%;max-width:330px;box-sizing:border-box;padding:15px 20px;border-radius:999px;font-weight:700;font-size:16px;text-decoration:none}
a.p{background:#fff;color:#050508}a.s{background:#1b1b22;color:#f5f5f7;border:1px solid #33333d}</style></head>
<body><h1 id="h">Connect to Sakhi</h1><p id="m">Tap the button to finish in the Sakhi app.</p>
<a id="a" class="p" href="#">Open in Sakhi</a><a id="d" class="s" href="/app.apk">Install or update the Sakhi app</a>
<p id="n">First time, or the button does nothing? Install the app from this computer, then scan the QR again.</p>
<script>var q=location.hash.slice(1),a=document.getElementById('a'),m=document.getElementById('m'),h=document.getElementById('h');
if(/[?&]noapp=1/.test(location.search)){h.textContent='Install the Sakhi app';m.textContent='This phone has no Sakhi app, or an old one. Install it from this computer, then scan the QR again.';a.style.display='none';document.getElementById('d').className='p';document.getElementById('n').style.display='none';}
else if(!q){m.textContent='This link has no pairing code. Scan the QR on the computer again.';a.style.display='none';}
else{var back=location.origin+'/pair?noapp=1';a.href='intent://pair?'+q+'#Intent;scheme=sakhi;S.browser_fallback_url='+encodeURIComponent(back)+';end';}</script></body></html>`;

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

interface InnerRequest { m: string; p: string; h?: Record<string, string> }

export async function startLan(opts: LanOptions): Promise<LanListener> {
  const me = await desktopIdentity();
  const sessions = new Map<string, Session>();
  const hellos = new Map<string, number[]>();
  const secret = crypto.randomBytes(18).toString('hex');

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.usedAt > IDLE_MS && !s.open.size || now - s.createdAt > MAX_AGE_MS) { for (const t of s.open) t.close(); sessions.delete(id); }
    }
    for (const [ip, times] of hellos) if (!times.some((t) => now - t < 60_000)) hellos.delete(ip);
  }, 60_000);
  sweep.unref?.();

  /* A device that was revoked, or whose token has aged out, loses the
     connections it already holds — not just the next one it tries to open. */
  const revalidate = setInterval(async () => {
    for (const s of sessions.values()) for (const t of [...s.open]) {
      if (!t.token) continue;
      const ok = await opts.authenticate(t.token).catch(() => null);
      if (!ok) t.close();
    }
  }, opts.revalidateMs ?? 20_000);
  revalidate.unref?.();

  const lookup = (raw: Uint8Array): Session | null => {
    if (raw.length < 16) return null;
    const s = sessions.get(b64u.enc(raw.subarray(0, 16)));
    if (!s) return null;
    s.usedAt = Date.now();
    return s;
  };

  /** Opens and replay-checks one client record. */
  async function receive(s: Session, record: Uint8Array, want: number[]): Promise<{ type: number; seq: number; plaintext: Uint8Array } | 'rejected' | 'replay'> {
    let r;
    try { r = await open(s.c2s, 'c', s.sid, new Uint8Array(0), record); } catch { return 'rejected'; }
    if (!want.includes(r.type)) return 'rejected';
    if (!s.recv.accept(r.seq)) return 'replay';
    return r;
  }
  const send = (s: Session, type: number, bind: Uint8Array, plaintext: Uint8Array) => seal(s.s2c, 's', s.sid, ++s.send, type, bind, plaintext);

  function inner(reqHeader: InnerRequest, ip: string): { path: string; headers: Record<string, string> } | null {
    const p = String(reqHeader.p ?? '');
    /* Only the API, never this listener's own routes, and nothing that tries to climb. */
    if (!p.startsWith('/api/') || p.startsWith('/api/sc') || p.includes('..') || /[\r\n]/.test(p)) return null;
    const headers: Record<string, string> = { [TUNNEL_HEADER]: secret, 'x-forwarded-for': ip };
    for (const k of FORWARDED) {
      const v = reqHeader.h?.[k];
      if (typeof v === 'string' && !/[\r\n]/.test(v)) headers[k] = v;
    }
    return { path: p, headers };
  }
  const bearer = (h?: Record<string, string>) => (h?.authorization?.toLowerCase().startsWith('bearer ') ? h.authorization.slice(7).trim() : undefined);

  async function track(s: Session, token: string | undefined, close: () => void): Promise<Tunnel> {
    let done = false;
    const t: Tunnel = { token, close: () => { if (done) return; done = true; s.open.delete(t); close(); } };
    s.open.add(t);
    if (token) t.deviceId = (await opts.authenticate(token).catch(() => null))?.id;
    return t;
  }

  const server = http.createServer(async (req, res) => {
    const ip = req.socket.remoteAddress ?? '';
    const url = (req.url ?? '').split('?')[0];
    try {
      if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return; }

      if (req.method === 'GET' && url === '/pair') {
        /* Opened by a phone's camera from the pairing QR. A static page: the
           pairing link is in the address's fragment, which never reaches this
           server, and the page only passes it to the Sakhi app. */
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(PAIR_PAGE);
        return;
      }
      if (req.method === 'GET' && url === '/app.apk') {
        /* The app itself: nothing secret, and the same file for everyone. */
        let size = 0;
        try { size = fs.statSync(APK_FILE).size; } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('The app file is not on this computer yet.'); return; }
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(size), 'Content-Disposition': 'attachment; filename="Sakhi.apk"', 'Cache-Control': 'no-store' });
        fs.createReadStream(APK_FILE).on('error', () => res.destroy()).pipe(res);
        return;
      }

      if (req.method === 'GET' && url === '/sc/key') {
        /* Public by nature: it is the half of the key that is meant to be known. */
        return json(res, 200, { v: 1, key: me.key, fingerprint: me.fingerprint, name: os.hostname() });
      }

      if (req.method === 'POST' && url === '/sc/hello') {
        const now = Date.now();
        const times = (hellos.get(ip) ?? []).filter((t) => now - t < 60_000);
        if (times.length >= 30) return json(res, 429, { sc: 'SLOW_DOWN' });
        hellos.set(ip, [...times, now]);

        const body = JSON.parse((await readBody(req, 2048)).toString('utf8')) as { v?: number; e?: string; k?: string };
        if (body.v !== 1 || typeof body.e !== 'string') return json(res, 400, { sc: 'REJECTED' });
        /* A phone that pinned a different key is talking to the wrong desktop, or to a desktop whose identity was reset. */
        if (body.k !== me.key) return json(res, 409, { sc: 'IDENTITY' });
        const E = b64u.dec(body.e);
        await importPublic(E);
        const f = await newKeyPair();
        const F = await publicRaw(f.publicKey);
        const keys = await serverKeys(me.priv, f.privateKey, me.pub, E, F);
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = [...sessions.values()].filter((x) => !x.open.size).sort((a, b) => a.usedAt - b.usedAt)[0];
          if (!oldest) return json(res, 503, { sc: 'BUSY' });
          sessions.delete(oldest.id);
        }
        const s: Session = { id: b64u.enc(keys.sid), sid: keys.sid, c2s: keys.c2s, s2c: keys.s2c, recv: new ReplayWindow(), send: 0, createdAt: now, usedAt: now, open: new Set() };
        sessions.set(s.id, s);
        /* Proof of the static key: only its holder derives the key this is sealed under. */
        const confirm = await seal(s.s2c, 's', s.sid, 0, T.CONFIRM, new Uint8Array(0), utf8.enc(CONFIRM_TEXT));
        return json(res, 200, { v: 1, f: b64u.enc(F), c: b64u.enc(confirm) });
      }

      if (req.method === 'POST' && (url === '/sc/call' || url === '/sc/stream')) {
        const raw = new Uint8Array(await readBody(req, MAX_BODY));
        const s = lookup(raw);
        if (!s) return json(res, 401, { sc: 'SESSION' });
        const r = await receive(s, raw.subarray(16), [T.REQUEST]);
        if (r === 'rejected') return json(res, 400, { sc: 'REJECTED' });
        if (r === 'replay') return json(res, 409, { sc: 'REPLAY' });
        const { header, body } = unpack<InnerRequest>(r.plaintext);
        const target = inner(header, ip);
        const bind = seqBytes(r.seq);
        cors(res);
        if (!target) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(await send(s, T.RESPONSE, bind, pack({ s: 404, h: { 'content-type': 'application/json' } }, utf8.enc(JSON.stringify({ error: 'No such route.' })))));
          return;
        }
        const method = String(header.m ?? 'GET').toUpperCase();
        const proxy = http.request({ host: '127.0.0.1', port: opts.targetPort, path: target.path, method, headers: { ...target.headers, ...(body.length ? { 'content-length': String(body.length) } : {}) } });
        proxy.on('error', async () => {
          if (res.headersSent) { res.end(); return; }
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(await send(s, T.RESPONSE, bind, pack({ s: 502, h: { 'content-type': 'application/json' } }, utf8.enc(JSON.stringify({ error: 'Sakhi is not answering on the desktop.' })))));
        });
        proxy.on('response', async (up) => {
          const h: Record<string, string> = {};
          for (const [k, v] of Object.entries(up.headers)) if (RETURNED.test(k) && typeof v === 'string') h[k] = v;
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });

          if (url === '/sc/call') {
            const chunks: Buffer[] = [];
            up.on('data', (c: Buffer) => chunks.push(c));
            up.on('end', async () => res.end(await send(s, T.RESPONSE, bind, pack({ s: up.statusCode ?? 502, h }, new Uint8Array(Buffer.concat(chunks))))));
            return;
          }

          /* A stream: headers first, then each chunk as its own record, in order. */
          const frame = (rec: Uint8Array) => { const len = Buffer.alloc(4); len.writeUInt32BE(rec.length); res.write(Buffer.concat([len, rec])); };
          let chain: Promise<void> = send(s, T.RESPONSE, bind, pack({ s: up.statusCode ?? 502, h })).then(frame);
          const tunnel = await track(s, bearer(header.h), () => { proxy.destroy(); up.destroy(); res.end(); });
          up.on('data', (c: Buffer) => { chain = chain.then(async () => frame(await send(s, T.STREAM_DATA, bind, new Uint8Array(c)))); });
          const finish = () => { chain = chain.then(async () => { try { frame(await send(s, T.STREAM_END, bind, new Uint8Array(0))); } catch { /* gone */ } tunnel.close(); }); };
          up.on('end', finish);
          up.on('error', finish);
          res.on('close', () => tunnel.close());
        });
        proxy.end(body.length ? Buffer.from(body) : undefined);
        return;
      }

      json(res, 404, { sc: 'NOT_FOUND' });
    } catch {
      if (!res.headersSent) json(res, 400, { sc: 'REJECTED' }); else res.end();
    }
  });

  /* ── Sockets: the device channel and the live screen ─────────────── */
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').split('?')[0] !== '/sc/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (outer) => {
      let s: Session | null = null;
      let innerWs: WebSocket | null = null;
      let tunnel: Tunnel | null = null;
      let bind: Uint8Array = new Uint8Array(0);
      let chain: Promise<unknown> = Promise.resolve();
      const end = () => { try { outer.close(); } catch { /* closed */ } try { innerWs?.close(); } catch { /* closed */ } tunnel?.close(); };
      const timer = setTimeout(() => { if (!innerWs) end(); }, 10_000);

      outer.on('message', (data: Buffer) => {
        chain = chain.then(async () => {
          const raw = new Uint8Array(data);
          if (!s) {
            s = lookup(raw);
            if (!s) return end();
            const r = await receive(s, raw.subarray(16), [T.WS_OPEN]);
            if (typeof r === 'string') return end();
            const { header } = unpack<{ p: string; q?: Record<string, string>; h?: Record<string, string> }>(r.plaintext);
            if (header.p !== '/device-events' && header.p !== '/screen-stream') return end();
            bind = seqBytes(r.seq);
            const query = new URLSearchParams(Object.entries(header.q ?? {}).filter(([k, v]) => k === 'w' && /^\d{2,5}$/.test(String(v))).map(([k, v]) => [k, String(v)])).toString();
            const token = bearer(header.h);
            const session = s;
            innerWs = new WebSocket(`ws://127.0.0.1:${opts.targetPort}${header.p}${query ? `?${query}` : ''}`, {
              headers: { [TUNNEL_HEADER]: secret, ...(token ? { authorization: `Bearer ${token}` } : {}) },
            });
            tunnel = await track(session, token, end);
            innerWs.on('open', async () => { clearTimeout(timer); outer.send(await send(session, T.WS_OPENED, bind, new Uint8Array(0))); });
            let out: Promise<unknown> = Promise.resolve();
            innerWs.on('message', (m: Buffer, isBinary: boolean) => {
              out = out.then(async () => { if (outer.readyState === 1) outer.send(await send(session, isBinary ? T.WS_BINARY : T.WS_TEXT, bind, new Uint8Array(m))); }).catch(end);
            });
            innerWs.on('close', end);
            innerWs.on('error', end);
            /* The API refused the upgrade (no token, missing permission): say nothing more than "closed". */
            innerWs.on('unexpected-response', end);
            return;
          }
          const r = await receive(s, raw, [T.WS_TEXT, T.WS_BINARY]);
          if (typeof r === 'string') return end();
          if (innerWs?.readyState === 1) innerWs.send(r.type === T.WS_TEXT ? utf8.dec(r.plaintext) : r.plaintext);
        }).catch(end);
      });
      outer.on('close', end);
      outer.on('error', end);
    });
  });

  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.port, opts.host ?? '0.0.0.0', () => resolve()); });

  const listener: LanListener = {
    port: (server.address() as { port: number }).port,
    sessions: () => sessions.size,
    dropDevice(deviceId) { for (const s of sessions.values()) for (const t of [...s.open]) if (t.deviceId === deviceId) t.close(); },
    dropAll() { for (const s of sessions.values()) for (const t of [...s.open]) t.close(); sessions.clear(); },
    async close() {
      clearInterval(sweep); clearInterval(revalidate);
      listener.dropAll();
      listeners.delete(listener);
      wss.close();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
  listeners.add(listener);
  return listener;
}
