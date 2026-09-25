/**
 * The phone's screen, held for the laptop to look at.
 *
 * ── Which direction this goes ───────────────────────────────────────────
 * remote/screen.ts already does the other one: the DESKTOP captures itself
 * and the phone watches. That works because the desktop can run a native
 * helper and read its own framebuffer.
 *
 * This is the reverse, and the reverse is not symmetrical. The phone client
 * is a web app — inside a browser tab or a Capacitor WebView — and a web app
 * cannot read the framebuffer of the device it is running on. It can only
 * offer what the platform gives it, which is one of two things:
 *
 *   'display'  getDisplayMedia succeeded. The user picked their screen in the
 *              system dialog and this is the WHOLE phone, other apps and all.
 *   'app'      getDisplayMedia is unavailable, which is the common case on
 *              Android. The phone sends a rendering of the Sakhi app's own
 *              page instead. Sakhi is mirrored; the rest of the phone is not.
 *
 * The mode travels with every frame precisely so the laptop can say which of
 * those the user is looking at. A mirror that quietly shows less than it
 * claims is worse than no mirror.
 *
 * ── Why the frame lives in memory and not on disk ───────────────────────
 * It is a JPEG that is stale in half a second. Writing it down would mean a
 * file to clean up, a file to leak, and a file to get out of sync with the
 * device that is no longer streaming. One slot per device, overwritten, and
 * gone when the process ends, which is the correct lifetime for a live view.
 */

/** How the phone is producing frames, and how much of the phone they show. */
export type ScreenMode = 'display' | 'app';

export interface DeviceFrame {
  /** Base64 JPEG, no data: prefix. The client adds the one it needs. */
  image: string;
  width: number;
  height: number;
  mode: ScreenMode;
  /** Epoch ms the phone captured it. */
  at: number;
}

export interface DeviceScreenStatus {
  streaming: boolean;
  mode: ScreenMode | null;
  /**
   * Why it is not streaming, in the phone's own words.
   *
   * Carried rather than inferred: "the phone declined the screen prompt",
   * "this browser has no screen capture" and "the phone went away" are three
   * different things for the user to do something about, and only the phone
   * can tell them apart.
   */
  reason: string | null;
  at: number;
}

/**
 * A frame older than this is not shown.
 *
 * Four seconds is several missed frames at any rate worth calling live. Past
 * it the phone has stopped, slept, or lost the network, and a still picture
 * of a screen that has since changed is a lie the laptop would have no way to
 * notice.
 */
export const FRAME_STALE_MS = 4000;

/** A frame larger than this is refused rather than held. */
const MAX_FRAME_BYTES = 3 * 1024 * 1024;

const frames = new Map<string, DeviceFrame>();
const statuses = new Map<string, DeviceScreenStatus>();

export function putFrame(deviceId: string, frame: Omit<DeviceFrame, 'at'> & { at?: number }): boolean {
  if (!frame.image || frame.image.length > MAX_FRAME_BYTES) return false;
  frames.set(deviceId, {
    image: frame.image,
    width: Math.max(1, Math.trunc(frame.width) || 1),
    height: Math.max(1, Math.trunc(frame.height) || 1),
    mode: frame.mode === 'display' ? 'display' : 'app',
    at: frame.at ?? Date.now(),
  });
  return true;
}

/** The newest frame, or null when there is none or it has gone stale. */
export function getFrame(deviceId: string): DeviceFrame | null {
  const f = frames.get(deviceId);
  if (!f) return null;
  if (Date.now() - f.at > FRAME_STALE_MS) {
    frames.delete(deviceId);
    return null;
  }
  return f;
}

export function putStatus(deviceId: string, status: Omit<DeviceScreenStatus, 'at'>) {
  statuses.set(deviceId, { ...status, at: Date.now() });
  /* Stopping drops the last frame with it. Leaving it behind would let the
     laptop keep painting a picture of a phone that has stopped sending. */
  if (!status.streaming) frames.delete(deviceId);
}

export function getStatus(deviceId: string): DeviceScreenStatus {
  const s = statuses.get(deviceId);
  if (!s) return { streaming: false, mode: null, reason: null, at: 0 };

  /* A phone that crashed or was closed never sends "stopped". The absence of
     recent frames is the only evidence there is, so it is what is believed
     over whatever the phone last claimed about itself. */
  if (s.streaming && !getFrame(deviceId)) {
    return { ...s, streaming: false, reason: s.reason ?? 'The phone stopped sending frames.' };
  }
  return s;
}

/** Called when a device is unpaired, so nothing of its screen outlives it. */
export function forgetDevice(deviceId: string) {
  frames.delete(deviceId);
  statuses.delete(deviceId);
}

/* ─── INPUT ───────────────────────────────────────────────────────────── */

/**
 * One thing the laptop wants to do to the phone's screen.
 *
 * Coordinates are normalised 0..1 of the frame, exactly as the desktop mirror
 * does it, so neither side has to know the other's pixel size or display
 * scaling — and a phone that rotates mid-session does not invalidate them.
 */
export type PhoneInput =
  | { type: 'tap'; x: number; y: number }
  | { type: 'longpress'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'back' }
  | { type: 'home' };

/** Keeps a malformed or oversized batch from ever reaching the phone. */
export function sanitiseInput(raw: unknown): PhoneInput[] {
  if (!Array.isArray(raw)) return [];

  const unit = (v: unknown) => Math.min(1, Math.max(0, Number(v) || 0));
  const out: PhoneInput[] = [];

  for (const e of raw.slice(0, 32)) {
    if (!e || typeof e !== 'object') continue;
    const t = (e as { type?: unknown }).type;
    const o = e as Record<string, unknown>;

    switch (t) {
      case 'tap':
      case 'longpress':
        out.push({ type: t, x: unit(o.x), y: unit(o.y) });
        break;
      case 'scroll':
        out.push({
          type: 'scroll',
          x: unit(o.x),
          y: unit(o.y),
          /* Clamped: a trackpad fling should scroll the phone, not teleport
             it to the bottom of a very long page. */
          dy: Math.min(2000, Math.max(-2000, Number(o.dy) || 0)),
        });
        break;
      case 'text':
        if (typeof o.text === 'string' && o.text) out.push({ type: 'text', text: o.text.slice(0, 2000) });
        break;
      case 'key':
        if (typeof o.key === 'string' && o.key) out.push({ type: 'key', key: o.key.slice(0, 32) });
        break;
      case 'back':
      case 'home':
        out.push({ type: t });
        break;
      default:
        break; // Unknown verb: dropped, not forwarded.
    }
  }

  return out;
}
