import {
  b64u, clientKeys, concat, CONFIRM_TEXT, newKeyPair, open, pack, publicRaw, seal, seqBytes, T, unpack, utf8,
  type SessionKeys,
} from './protocol';

/**
 * The phone's end of the Sakhi Secure Channel.
 *
 * Everything the phone says to the desktop goes through here: requests,
 * event streams, and the two sockets (device events, live screen). The
 * desktop's API is not reachable any other way — it listens on loopback only
 * — and this module will not send a byte of a request until the handshake has
 * proved the other end holds the key that was pinned when the phone paired.
 *
 * What is pinned is the desktop's public key, taken from the pairing QR (or
 * confirmed by fingerprint against the desktop's screen). A different
 * machine at the same address, or a machine in the middle, fails the
 * handshake and gets nothing: no token, no PIN, no request.
 */

export interface Pin {
  /** The secure listener, e.g. `http://192.168.1.20:3008`. */
  origin: string;
  /** The desktop's public key, as pinned at pairing (base64url). */
  key: string;
}

export class ChannelError extends Error {
  constructor(message: string, readonly code: 'IDENTITY' | 'NETWORK' | 'REJECTED' | 'UNSUPPORTED') {
    super(message);
    this.name = 'ChannelError';
  }
}

interface Live extends SessionKeys { seq: number }
type Fetch = typeof fetch;

/**
 * The platform's own fetch, taken when this module first loads — before
 * anything in the app has had a chance to wrap `fetch`.
 *
 * The channel must travel on this and nothing else. A wrapper that decorates
 * requests to the desktop (a session cookie, an Authorization header) would
 * otherwise decorate the channel's own records too: the device token would
 * leave the phone outside the ciphertext, and a WebView refuses the reply
 * anyway — a credentialed request cannot be answered with the listener's
 * `Access-Control-Allow-Origin: *` — which the app can only report as "the
 * computer is not reachable".
 */
const platformFetch: Fetch | null = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

/** How every record leaves the phone: no cookie, no HTTP credential, no cached copy. Everything that matters is inside the ciphertext. */
const WIRE = { credentials: 'omit', cache: 'no-store' } as const;

const FORWARD = ['authorization', 'content-type', 'accept', 'range'];
const IDENTITY_MESSAGE =
  'This is not the computer this phone was paired with, or its identity was reset. Nothing was sent. Pair again from the computer\'s screen.';

export function channelSupported(): boolean {
  return typeof globalThis.crypto?.subtle?.deriveBits === 'function';
}

export class Channel {
  private live: Promise<Live> | null = null;

  constructor(
    readonly pin: Pin,
    private net: Fetch = platformFetch ?? globalThis.fetch.bind(globalThis),
    private Socket: typeof WebSocket = globalThis.WebSocket,
  ) {}

  /** Proves the other end is the pinned desktop and derives the session keys. Nothing else is sent first. */
  private handshake(): Promise<Live> {
    this.live ??= (async () => {
      if (!channelSupported()) throw new ChannelError('This browser cannot open a secure connection to the computer. Use the Sakhi app.', 'UNSUPPORTED');
      const S = b64u.dec(this.pin.key);
      const e = await newKeyPair();
      const E = await publicRaw(e.publicKey);
      let res: Response;
      try {
        res = await this.net(`${this.pin.origin}/sc/hello`, {
          ...WIRE, method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ v: 1, e: b64u.enc(E), k: this.pin.key }),
        });
      } catch (err) { throw new ChannelError(`The computer is not reachable. Check that both are on the same wifi. [${(err as Error)?.message ?? 'no detail'}]`, 'NETWORK'); }
      if (res.status === 409) throw new ChannelError(IDENTITY_MESSAGE, 'IDENTITY');
      if (!res.ok) throw new ChannelError('The computer refused the secure connection.', 'NETWORK');
      const body = (await res.json()) as { f?: string; c?: string };
      try {
        const keys = await clientKeys(e.privateKey, E, S, b64u.dec(String(body.f)));
        /* Only the holder of the pinned key could have sealed this. */
        const confirm = await open(keys.s2c, 's', keys.sid, new Uint8Array(0), b64u.dec(String(body.c)));
        if (confirm.type !== T.CONFIRM || confirm.seq !== 0 || utf8.dec(confirm.plaintext) !== CONFIRM_TEXT) throw new Error('bad confirmation');
        return { ...keys, seq: 0 };
      } catch { throw new ChannelError(IDENTITY_MESSAGE, 'IDENTITY'); }
    })();
    this.live.catch(() => { this.live = null; });
    return this.live;
  }

  /** Call after pairing or unpairing: the next request starts a fresh session. */
  reset() { this.live = null; }

  private async sealRequest(s: Live, type: number, header: unknown, body?: Uint8Array) {
    const seq = ++s.seq;
    return { seq, bytes: concat(s.sid, await seal(s.c2s, 'c', s.sid, seq, type, new Uint8Array(0), pack(header, body))) };
  }

  /** One request, one response, both encrypted. A session the desktop has forgotten is re-established once. */
  async request(method: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array, signal?: AbortSignal):
    Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }> {
    for (let attempt = 0; ; attempt++) {
      const s = await this.handshake();
      const req = await this.sealRequest(s, T.REQUEST, { m: method, p: path, h: headers }, body);
      let res: Response;
      try { res = await this.net(`${this.pin.origin}/sc/call`, { ...WIRE, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: req.bytes as BodyInit, signal }); }
      catch (e) { if ((e as Error).name === 'AbortError') throw e; throw new ChannelError('The computer is not reachable.', 'NETWORK'); }
      if (res.status === 401 && attempt === 0) { this.live = null; continue; }   // the desktop restarted or the session aged out
      if (!res.ok) throw new ChannelError('The computer refused the request.', 'REJECTED');
      const r = await open(s.s2c, 's', s.sid, seqBytes(req.seq), new Uint8Array(await res.arrayBuffer())).catch(() => null);
      if (!r || r.type !== T.RESPONSE) throw new ChannelError('The reply could not be verified, so it was discarded.', 'REJECTED');
      const { header, body: out } = unpack<{ s: number; h: Record<string, string> }>(r.plaintext);
      return { status: header.s, headers: header.h ?? {}, body: out };
    }
  }

  /** `fetch`, through the channel. */
  async fetch(pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { if (FORWARD.includes(k.toLowerCase())) headers[k.toLowerCase()] = v; });
    let body: Uint8Array | undefined;
    if (init.body !== undefined && init.body !== null) {
      const probe = new Response(init.body as BodyInit);
      if (!headers['content-type'] && probe.headers.get('content-type')) headers['content-type'] = probe.headers.get('content-type')!;
      body = new Uint8Array(await probe.arrayBuffer());
    }
    const r = await this.request((init.method ?? 'GET').toUpperCase(), pathAndQuery, headers, body, init.signal ?? undefined);
    const empty = r.status === 204 || r.status === 304 || r.status === 205;
    return new Response(empty ? null : (r.body as BodyInit), { status: r.status, headers: r.headers });
  }

  /**
   * A long-lived response (an event stream), delivered chunk by chunk.
   * Returns a function that closes it.
   */
  stream(path: string, headers: Record<string, string>, on: { open?: (status: number) => void; data: (chunk: Uint8Array) => void; end: (error?: Error) => void }): () => void {
    const abort = new AbortController();
    (async () => {
      const s = await this.handshake();
      const req = await this.sealRequest(s, T.REQUEST, { m: 'GET', p: path, h: headers });
      const res = await this.net(`${this.pin.origin}/sc/stream`, { ...WIRE, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: req.bytes as BodyInit, signal: abort.signal });
      if (res.status === 401) { this.live = null; throw new ChannelError('The secure session ended.', 'NETWORK'); }
      if (!res.ok || !res.body) throw new ChannelError('The computer refused the stream.', 'REJECTED');
      const reader = res.body.getReader();
      const bind = seqBytes(req.seq);
      let buf: Uint8Array = new Uint8Array(0);
      let last = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf = concat(buf, value);
        while (buf.length >= 4) {
          const n = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0);
          if (buf.length < 4 + n) break;
          const r = await open(s.s2c, 's', s.sid, bind, buf.subarray(4, 4 + n));
          buf = buf.slice(4 + n);
          /* In order, each once: a frame replayed or dropped by the network ends the stream. */
          if (r.seq <= last) throw new ChannelError('The stream was tampered with.', 'REJECTED');
          last = r.seq;
          if (r.type === T.RESPONSE) on.open?.(unpack<{ s: number }>(r.plaintext).header.s);
          else if (r.type === T.STREAM_DATA) on.data(r.plaintext);
          else if (r.type === T.STREAM_END) { on.end(); return; }
        }
      }
      on.end();
    })().catch((e) => { if (!abort.signal.aborted) on.end(e as Error); });
    return () => abort.abort();
  }

  /** A WebSocket-shaped object whose frames are encrypted records. */
  socket(path: '/device-events' | '/screen-stream', query: Record<string, string>, headers: Record<string, string>): SecureSocket {
    return new SecureSocket(this, path, query, headers, this.Socket);
  }

  /** For SecureSocket. */
  _session = () => this.handshake();
  _sealFrame = async (s: Live, type: number, plaintext: Uint8Array) => seal(s.c2s, 'c', s.sid, ++s.seq, type, new Uint8Array(0), plaintext);
  _sealOpen = (s: Live, header: unknown) => this.sealRequest(s, T.WS_OPEN, header);
}

export class SecureSocket {
  readyState = 0;
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null = null;
  private _onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private ws: WebSocket | null = null;
  private s: Live | null = null;
  private out: Promise<unknown> = Promise.resolve();
  private closeListeners = new Set<() => void>();

  /* Callers treat this as a WebSocket, and a WebSocket can be listened to as
     well as assigned to: the live screen re-opens itself from a `close`
     listener. Without this the mirror ran, and then never came back after
     its first drop. Only `close` is listened for anywhere. */
  get onclose(): (() => void) | null { return this._onclose; }
  set onclose(fn: (() => void) | null) { this._onclose = fn; }
  addEventListener(type: string, fn: () => void) { if (type === 'close') this.closeListeners.add(fn); }
  removeEventListener(type: string, fn: () => void) { if (type === 'close') this.closeListeners.delete(fn); }
  private closed() {
    try { this._onclose?.(); } finally { for (const fn of [...this.closeListeners]) { try { fn(); } catch { /* one listener's fault is not another's */ } } }
  }

  constructor(channel: Channel, path: string, query: Record<string, string>, headers: Record<string, string>, Socket: typeof WebSocket) {
    (async () => {
      const s = this.s = await channel._session();
      const opened = await channel._sealOpen(s, { p: path, q: query, h: headers });
      const bind = seqBytes(opened.seq);
      const ws = this.ws = new Socket(`${channel.pin.origin.replace(/^http/, 'ws')}/sc/ws`);
      ws.binaryType = 'arraybuffer';
      let last = 0;
      let incoming: Promise<unknown> = Promise.resolve();
      ws.onopen = () => ws.send(opened.bytes as unknown as ArrayBuffer);
      ws.onmessage = (ev) => {
        incoming = incoming.then(async () => {
          const r = await open(s.s2c, 's', s.sid, bind, new Uint8Array(ev.data as ArrayBuffer));
          if (r.seq <= last) throw new Error('replayed frame');
          last = r.seq;
          if (r.type === T.WS_OPENED) { this.readyState = 1; this.onopen?.(); }
          else if (r.type === T.WS_TEXT) this.onmessage?.({ data: utf8.dec(r.plaintext) });
          else if (r.type === T.WS_BINARY) this.onmessage?.({ data: r.plaintext.slice().buffer as ArrayBuffer });
        }).catch(() => this.close());
      };
      ws.onclose = () => { if (this.readyState !== 3) { this.readyState = 3; this.closed(); } };
      ws.onerror = () => this.onerror?.();
    })().catch(() => { this.readyState = 3; this.onerror?.(); this.closed(); });
  }

  send(data: string | ArrayBuffer | Uint8Array) {
    if (this.readyState !== 1 || !this.ws || !this.s) return;
    const s = this.s, ws = this.ws;
    const text = typeof data === 'string';
    const bytes = text ? utf8.enc(data as string) : data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    this.out = this.out.then(async () => { const rec = await seal(s.c2s, 'c', s.sid, ++s.seq, text ? T.WS_TEXT : T.WS_BINARY, new Uint8Array(0), bytes); if (ws.readyState === 1) ws.send(rec as unknown as ArrayBuffer); });
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    try { this.ws?.close(); } catch { /* already closed */ }
    this.closed();
  }
}

/** An EventSource-shaped reader for a stream that comes through the channel. Reconnects like the real one. */
export class SecureEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  private closed = false;
  private stop: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private channel: Channel, private path: string, private headers: () => Record<string, string>, private retryMs = 3000) { this.connect(); }

  private connect() {
    if (this.closed) return;
    let text = '';
    const dec = new TextDecoder();
    this.stop = this.channel.stream(this.path, { accept: 'text/event-stream', ...this.headers() }, {
      open: (status) => { if (status === 200) this.onopen?.(); },
      data: (chunk) => {
        text += dec.decode(chunk, { stream: true });
        let at: number;
        while ((at = text.indexOf('\n\n')) >= 0) {
          const block = text.slice(0, at);
          text = text.slice(at + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
          if (data) this.onmessage?.({ data });
        }
      },
      end: () => {
        if (this.closed) return;
        this.onerror?.();
        this.timer = setTimeout(() => this.connect(), this.retryMs);
      },
    });
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stop?.();
  }
}

/* ─── ONE CHANNEL FOR THE APP, AND NO WAY ROUND IT ─────────────────── */

let current: { pin: Pin; channel: Channel } | null = null;

export function channelFor(pin: Pin): Channel {
  if (!current || current.pin.origin !== pin.origin || current.pin.key !== pin.key) {
    current = { pin, channel: new Channel(pin) };
  }
  return current.channel;
}

const isLoopbackHost = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

/**
 * Routes every request the app makes to the paired desktop through the
 * channel, and refuses any other plain-HTTP request to a machine on the
 * network. Installed once, in the packaged app, before anything is fetched.
 *
 * It replaces `fetch` rather than asking each caller to opt in, so a call
 * site added later cannot quietly talk to the desktop in the clear.
 *
 * `getToken` is this phone's device token. A request that does not name the
 * device itself gets it here — as a header of the request that is encrypted,
 * never of the record that carries it.
 */
export function installSecureFetch(getPin: () => Pin | null, getToken?: () => string | null): void {
  const w = globalThis as typeof globalThis & { __sakhiSecureFetch?: boolean };
  if (w.__sakhiSecureFetch) return;
  w.__sakhiSecureFetch = true;
  const native = platformFetch ?? globalThis.fetch.bind(globalThis);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try { url = new URL(raw, globalThis.location?.href ?? 'http://localhost/'); } catch { return native(input, init); }
    const pin = getPin();

    if (pin && url.origin === pin.origin && !url.pathname.startsWith('/sc/')) {
      const merged: RequestInit = typeof input === 'object' && !(input instanceof URL)
        ? { method: input.method, headers: input.headers, body: init?.body ?? (input.method !== 'GET' && input.method !== 'HEAD' ? await input.clone().arrayBuffer() : undefined), signal: input.signal, ...init }
        : init ?? {};
      const headers = new Headers(merged.headers);
      const token = getToken?.();
      if (token && !headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
      return channelFor(pin).fetch(url.pathname + url.search, { ...merged, headers });
    }
    /* The channel's own handshake and records travel as plain HTTP — they are ciphertext. Nothing else may. */
    const ownChannel = pin && url.origin === pin.origin && url.pathname.startsWith('/sc/');
    const keyProbe = url.pathname === '/sc/key';
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname) && !ownChannel && !keyProbe) {
      throw new TypeError('Blocked: this app does not send unencrypted requests over the network.');
    }
    /* Asking a machine on the network for its public key carries nothing of this phone's with it. */
    return native(input, keyProbe || ownChannel ? { ...init, ...WIRE } : init);
  }) as typeof fetch;
}
