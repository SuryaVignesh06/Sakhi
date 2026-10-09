import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * The link to the user's own browser.
 *
 * Sakhi can open a page in the person's Chrome, but until now it could not see
 * or touch what was on it: Chrome lets only its own extensions into a page,
 * and UI Automation does not see web content. So "open YouTube" worked and
 * "now open the first video" had nothing to act with.
 *
 * The Sakhi browser helper extension (extensions/sakhi-youtube) connects here
 * over a local WebSocket and runs the page driver in the tab in front when
 * asked. One connection per browser profile that has the helper; the one the
 * person used last is the one that is driven.
 *
 * Only this computer may connect (loopback), and only an extension: the
 * Origin header of a browser WebSocket is set by the browser and cannot be
 * forged by a web page, so a page open in some tab cannot pose as the helper
 * and receive what Sakhi would have typed.
 */

export interface BrowserTab {
  url: string;
  title: string;
  focused: boolean;
  loading?: boolean;
  /** When the helper last reported this tab. */
  at: number;
}

interface Conn {
  id: string;
  ws: WebSocket;
  browser: string;
  version: string;
  connectedAt: number;
  /** When a window of this browser last had focus — picks which one to drive. */
  focusedAt: number;
  tab: BrowserTab | null;
}

interface Pending {
  conn: string;
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeUnavailable extends Error {
  readonly code = 'no_bridge';
  constructor(msg = 'The Sakhi browser helper is not connected.') {
    super(msg);
    this.name = 'BridgeUnavailable';
  }
}

class BrowserBridge {
  private conns = new Map<string, Conn>();
  private pending = new Map<string, Pending>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  handles(req: IncomingMessage): boolean {
    return (req.url ?? '').split('?')[0] === '/browser-bridge';
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const remote = req.socket.remoteAddress ?? '';
    const loopback = remote === '::1' || remote === '127.0.0.1' || remote === '::ffff:127.0.0.1';
    const origin = String(req.headers.origin ?? '');
      const expected = process.env.SAKHI_BROWSER_BRIDGE_TOKEN ?? '';
      const supplied = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(x => x.trim()).find(x => x.startsWith('sakhi.'))?.slice(6) ?? '';
      const a = Buffer.from(expected), b = Buffer.from(supplied);
      const authenticated = a.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
      if (!authenticated || !loopback || !/^(chrome|moz)-extension:\/\//.test(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
  }

  private accept(ws: WebSocket) {
    const conn: Conn = {
      id: randomUUID(), ws, browser: 'chrome', version: '?',
      connectedAt: Date.now(), focusedAt: 0, tab: null,
    };
    this.conns.set(conn.id, conn);

    ws.on('message', (raw) => {
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'hello') {
        conn.browser = String(msg.browser ?? 'chrome');
        conn.version = String(msg.version ?? '?');
        console.log(`[bridge] ${conn.browser} helper ${conn.version} connected`);
      } else if (msg.type === 'tab') {
        conn.tab = {
          url: String(msg.url ?? ''), title: String(msg.title ?? ''),
          focused: Boolean(msg.focused), loading: Boolean(msg.loading), at: Date.now(),
        };
        if (conn.tab.focused) conn.focusedAt = Date.now();
      } else if (msg.type === 'result' && typeof msg.id === 'string') {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(String(msg.error ?? 'The browser helper could not do that.')));
      }
    });

    ws.on('close', () => {
      this.conns.delete(conn.id);
      for (const [id, p] of this.pending) {
        if (p.conn !== conn.id) continue;
        this.pending.delete(id);
        clearTimeout(p.timer);
        p.reject(new BridgeUnavailable('The browser closed before it finished.'));
      }
    });
    ws.on('error', () => { /* close follows */ });
  }

  connected(): boolean {
    return this.conns.size > 0;
  }

  /** The browser the person is using: focused most recently, else the newest. */
  private active(): Conn | null {
    let best: Conn | null = null;
    for (const c of this.conns.values()) {
      if (!best || c.focusedAt > best.focusedAt || (c.focusedAt === best.focusedAt && c.connectedAt > best.connectedAt)) {
        best = c;
      }
    }
    return best;
  }

  /** The tab in front in the browser being driven, as last reported. */
  activeTab(): (BrowserTab & { browser: string }) | null {
    const c = this.active();
    return c?.tab ? { ...c.tab, browser: c.browser } : null;
  }

  status() {
    return {
      connected: this.connected(),
      browsers: [...this.conns.values()].map((c) => ({
        browser: c.browser, version: c.version, tab: c.tab, focusedAt: c.focusedAt || null,
      })),
    };
  }

  call<T = any>(op: string, args: Record<string, unknown> = {}, timeoutMs = 20_000, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const c = this.active();
    if (!c) return Promise.reject(new BridgeUnavailable());
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const cancel = () => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ type: 'cancel', id })); };
      const clean = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
      const onAbort = () => {
        if (!this.pending.delete(id)) return;
        clean(); cancel(); reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        clean(); cancel();
        reject(new Error('The browser did not answer in time.'));
      }, timeoutMs);
      this.pending.set(id, { conn: c.id, resolve: value => { clean(); resolve(value); }, reject: error => { clean(); reject(error); }, timer });
      signal?.addEventListener('abort', onAbort, { once: true });
      c.ws.send(JSON.stringify({ type: 'call', id, op, args }));
    });
  }
}

export const browserBridge = new BrowserBridge();
