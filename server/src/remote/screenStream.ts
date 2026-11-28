import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { screenAgent, focusInfo } from './agent.js';
import { applyScreenInput, type ScreenInputEvent } from './screenInput.js';
import { isWindowsLocked } from './power/index.js';

/**
 * The phone's live mirror, pushed down one socket.
 *
 * It used to be polled: the phone asked for a frame, the laptop captured,
 * encoded and answered, and only then could the next request go — a round
 * trip of wifi latency on top of every frame, and the same picture fetched
 * again and again while nothing moved. Now the laptop sends a frame the
 * moment the screen (or the pointer) changes, and nothing while it is still.
 *
 * Flow control is by acknowledgement. Each viewer may have at most
 * {@link IN_FLIGHT} frames it has not yet drawn; past that, frames are not
 * queued for it — it simply gets the newest one when it catches up. A phone
 * on slow wifi therefore sees fewer frames, never older ones.
 *
 * While the picture is moving it is sent at a quality that keeps it moving;
 * once it settles, one sharper copy follows so text is crisp to read.
 *
 * Touch comes back up the same socket, applied in order with the HTTP route's
 * input (see screenInput.ts). After a tap the focused control is looked up
 * off the input path and sent back as `focus`, so typing straight after a
 * tap is never held up by the lookup.
 *
 * Wire format, server → phone:
 *   binary  [u32 seq][u32 screenWidth][u32 screenHeight][u32 0][JPEG…]  (little-endian)
 *   text    {"t":"focus","focus":{…}} · {"t":"error","code":"locked"|…,"message":"…"}
 * phone → server (text):
 *   {"t":"ack"} · {"t":"size","w":1280} · {"t":"input","events":[…]}
 */

const IN_FLIGHT = 2;
/** About 30 frames a second at most — more is wifi spent on nothing visible. */
const MIN_FRAME_MS = 33;
/** How long one capture waits for the screen to change before asking again. */
const WAIT_MS = 250;
const MOVING_QUALITY = 55;
const STILL_QUALITY = 80;

interface Viewer {
  authorize: () => Promise<boolean>;
  /** Asked before every input batch: the gateway's control window (screenInput.ts). */
  authorizeInput: () => Promise<boolean>;
  /** The phone watching, for judging its presses. Null: the desktop itself. */
  deviceId: string | null;
  ws: WebSocket;
  width: number;
  /** Frames sent and frames drawn. */
  sent: number;
  drawn: number;
  /** Has not got the current picture: new, or skipped while it was behind. */
  stale: boolean;
}

/* Locked or not, asked at most every two seconds (it costs a process). A
   locked laptop shows the secure desktop, which nothing can capture — the
   duplication goes black rather than failing — so the stream has to ask. */
let lockAt = 0;
let lockValue = false;
async function locked(): Promise<boolean> {
  if (Date.now() - lockAt < 2000) return lockValue;
  lockAt = Date.now();
  lockValue = await isWindowsLocked().catch(() => false);
  return lockValue;
}

const clampWidth = (w: unknown) => Math.max(240, Math.min(1920, Math.round(Number(w) || 1280)));

class ScreenStream {
  private viewers = new Set<Viewer>();
  private running = false;
  private wake: (() => void) | null = null;
  private seq = 0;
  private wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  /** Takes over an upgrade already authorised by the caller. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, authorize: () => Promise<boolean>, authorizeInput: () => Promise<boolean>, deviceId: string | null) {
    const width = clampWidth(new URL(req.url ?? '/', 'http://localhost').searchParams.get('w'));
    this.wss.handleUpgrade(req, socket, head, (ws) => this.add(ws, width, authorize, authorizeInput, deviceId));
  }

  private add(ws: WebSocket, width: number, authorize: () => Promise<boolean>, authorizeInput: () => Promise<boolean>, deviceId: string | null) {
    const v: Viewer = { ws, width, authorize, authorizeInput, deviceId, sent: 0, drawn: 0, stale: true };
    this.viewers.add(v);
    ws.on('message', (data: RawData, binary: boolean) => { if (!binary) this.onMessage(v, data.toString()); });
    ws.on('close', () => { this.viewers.delete(v); this.poke(); });
    ws.on('error', () => { /* close follows */ });
    this.poke();
    void this.run();
  }

  private onMessage(v: Viewer, text: string) {
    let m: { t?: string; w?: number; events?: ScreenInputEvent[] };
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'ack') {
      v.drawn = Math.min(v.sent, v.drawn + 1);
      this.poke();
    } else if (m.t === 'size') {
      const w = clampWidth(m.w);
      if (w !== v.width) { v.width = w; v.stale = true; this.poke(); }
    } else if (m.t === 'input' && Array.isArray(m.events)) {
      void Promise.all([v.authorize(), v.authorizeInput()]).then(([allowed, gated]) => {
        if (!allowed || !gated) { v.ws.close(1008, 'Permission revoked'); return false; }
        return applyScreenInput(m.events!.slice(0, 200), { deviceId: v.deviceId });
      }).then(async (clicked) => {
        if (!clicked) return;
        await new Promise((r) => setTimeout(r, 180));
        const focus = await focusInfo();
        if (focus && v.ws.readyState === WebSocket.OPEN) v.ws.send(JSON.stringify({ t: 'focus', focus }));
      }).catch(() => { /* one lost batch is not worth closing the mirror for */ });
    }
  }

  private poke() {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  private sleep(ms: number) {
    return new Promise<void>((r) => {
      const t = setTimeout(() => { this.wake = null; r(); }, ms);
      this.wake = () => { clearTimeout(t); r(); };
    });
  }

  private ready(): Viewer[] {
    return [...this.viewers].filter((v) => v.ws.readyState === WebSocket.OPEN && v.sent - v.drawn < IN_FLIGHT);
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    /* The last frame sent was taken mid-motion; once the screen stops, a
       sharper copy follows. */
    let moving = false;
    let sharpen = false;
    let failures = 0;
    let lastAt = 0;
    let wasLocked = false;
    try {
      while (this.viewers.size) {
        await Promise.all([...this.viewers].map(async v => {
          if (!await v.authorize().catch(() => false)) { this.viewers.delete(v); v.ws.close(1008, 'Permission revoked'); }
        }));
        const ready = this.ready();
        if (!ready.length) { await this.sleep(1000); continue; }
        const gap = MIN_FRAME_MS - (Date.now() - lastAt);
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));

        /* Locked: say so once, show nothing, and pick up by itself on unlock. */
        if (await locked()) {
          if (!wasLocked) {
            wasLocked = true;
            const msg = JSON.stringify({ t: 'error', code: 'locked', message: 'The laptop is locked.' });
            for (const v of this.viewers) if (v.ws.readyState === WebSocket.OPEN) v.ws.send(msg);
          }
          await this.sleep(2000);
          continue;
        }
        if (wasLocked) {
          wasLocked = false;
          for (const v of this.viewers) { v.stale = true; if (v.ws.readyState === WebSocket.OPEN) v.ws.send('{"t":"unlocked"}'); }
        }

        const width = Math.max(...ready.map((v) => v.width));
        const force = ready.some((v) => v.stale);
        /* The sharp copy is asked for once the screen has stopped. */
        const quality = sharpen ? STILL_QUALITY : MOVING_QUALITY;
        let f: { sw: number; sh: number; jpg: Buffer } | null;
        try {
          f = await screenAgent.nextFrame(width, quality, force || sharpen ? 0 : WAIT_MS);
          failures = 0;
        } catch (e) {
          failures += 1;
          const code = (e as { code?: string })?.code ?? 'failed';
          const msg = JSON.stringify({ t: 'error', code, message: (e as Error)?.message ?? 'The screen could not be read.' });
          for (const v of this.viewers) if (v.ws.readyState === WebSocket.OPEN) v.ws.send(msg);
          await this.sleep(Math.min(3000, 400 * failures));
          continue;
        }
        if (!f) {
          /* Settled: one sharper frame of the still picture, then quiet. */
          if (moving) sharpen = true;
          continue;
        }
        moving = !sharpen;
        sharpen = false;
        lastAt = Date.now();

        const seq = ++this.seq;
        const head = Buffer.alloc(16);
        head.writeUInt32LE(seq >>> 0, 0);
        head.writeUInt32LE(f.sw, 4);
        head.writeUInt32LE(f.sh, 8);
        const packet = Buffer.concat([head, f.jpg]);
        const now = this.ready();
        for (const v of this.viewers) {
          if (now.includes(v)) {
            v.ws.send(packet, { binary: true });
            v.sent += 1;
            v.stale = false;
          } else {
            v.stale = true;
          }
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** How many phones are watching (for tests and the status line). */
  get viewerCount() { return this.viewers.size; }
}

export const screenStream = new ScreenStream();
