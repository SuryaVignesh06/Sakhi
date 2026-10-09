import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';

/**
 * "Sakhi is looking at / touching the screen right now."
 *
 * Every screenshot taken for a vision model is `reading`; every synthetic
 * click, keystroke or scroll is `acting`. The desktop shell listens (see
 * GET /api/screen/activity, used by electron/main.cjs) and draws the moving
 * colour waves around the four edges of the screen while it lasts — so it is
 * always visible when the assistant is watching or driving the machine, from
 * whichever device asked.
 *
 * `idle` follows by itself a moment after the last pulse; callers never have
 * to remember to switch it off.
 */

export type ScreenMode = 'reading' | 'acting' | 'pointing' | 'idle';
/** A spot on the primary screen, normalised 0..1, with what is there. */
export interface ScreenSpot { x: number; y: number; w: number; h: number; label: string }
export interface ScreenActivity { mode: ScreenMode; label?: string; at: number; spot?: ScreenSpot }

const bus = new EventEmitter();
bus.setMaxListeners(50);
let current: ScreenActivity = { mode: 'idle', at: Date.now() };
let idleTimer: NodeJS.Timeout | null = null;
const activeWork = new Map<symbol, { mode: 'reading' | 'acting'; label: string }>();

const HOLD_MS: Record<Exclude<ScreenMode, 'idle'>, number> = { reading: 2600, acting: 1800, pointing: 9000 };

/** Mark a spot on the user's screen for a few seconds ("it's here"). */
export function screenPoint(spot: ScreenSpot): void {
  current = { mode: 'pointing', label: 'pointing', spot, at: Date.now() };
  bus.emit('activity', current);
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    current = { mode: 'idle', at: Date.now() };
    bus.emit('activity', current);
  }, HOLD_MS.pointing);
}

export function screenPulse(mode: Exclude<ScreenMode, 'idle' | 'pointing'>, label?: string): void {
  const changed = current.mode !== mode || current.label !== label;
  current = { mode, label, at: Date.now() };
  if (changed) bus.emit('activity', current);
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    current = { mode: 'idle', at: Date.now() };
    bus.emit('activity', current);
  }, HOLD_MS[mode]);
}

/** Wraps a piece of work so the glow stays on for as long as it runs. */
export async function whileOnScreen<T>(mode: Exclude<ScreenMode, 'idle' | 'pointing'>, label: string, work: () => Promise<T>): Promise<T> {
  const token = Symbol(label);
  activeWork.set(token, { mode, label });
  screenPulse(mode, label);
  const keep = setInterval(() => {
    if ([...activeWork.keys()].at(-1) === token) screenPulse(mode, label);
  }, 1200);
  try {
    return await work();
  } finally {
    clearInterval(keep);
    activeWork.delete(token);
    const remaining = [...activeWork.values()].at(-1);
    if (remaining) screenPulse(remaining.mode, remaining.label);
    else if (current.mode !== 'pointing') {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        current = { mode: 'idle', at: Date.now() };
        bus.emit('activity', current);
      }, 450);
    }
  }
}

export function currentScreenActivity(): ScreenActivity {
  return current;
}

/** SSE stream of activity changes. Loopback only — it is for the desktop shell. */
export function screenActivityStream(req: Request, res: Response): void {
  const ip = req.ip ?? req.socket?.remoteAddress ?? '';
  if (!['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(ip)) {
    res.status(403).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (a: ScreenActivity) => res.write(`data: ${JSON.stringify(a)}\n\n`);
  send(current);
  bus.on('activity', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('activity', send);
  });
}
