/**
 * Where the desktop is, for a client that was not served by it.
 *
 * The web phone client never needs this: it was loaded from the desktop's own
 * LAN address, so the page origin already names the machine. A packaged app —
 * the APK in `apps/mobile` — is different. Its pages come from inside the
 * bundle, `window.location.hostname` is `localhost`, and localhost on a phone
 * is the phone. Left alone it would dial itself and report the desktop as
 * offline forever.
 *
 * So a packaged build stores the address it was paired with, and reads it back
 * on every launch. The web client never writes one, and never reads one —
 * `isPackaged()` gates both directions, so a stale value cannot leak into a
 * browser and break a desktop that was working.
 */

const HOST_KEY = 'sakhi.desktop.host';
/** The desktop's public key, pinned when this phone paired. Every connection is checked against it. */
const PIN_KEY = 'sakhi.desktop.key';
/** The desktop's encrypted listener. Its API port (3007) is not reachable from another machine at all. */
export const CONNECT_PORT = 3008;
import { persistNativeSession } from '../mobile/nativeSession';
import type { Pin } from './secure/channel';

/** Where the paired desktop is and the key it must prove it holds — or null until this phone has both. */
export function storedPin(): Pin | null {
  if (!isPackaged()) return null;
  try {
    const origin = localStorage.getItem(HOST_KEY);
    const key = localStorage.getItem(PIN_KEY);
    return origin && key ? { origin, key } : null;
  } catch { return null; }
}

/**
 * Whether this is the packaged app rather than a page served by the desktop.
 *
 * Capacitor puts a global on `window` before any application code runs. That
 * is a fact about the runtime, which is what we actually want to branch on —
 * unlike the user agent, which an in-app browser can make look identical.
 */
export function isPackaged(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { Capacitor?: unknown }).Capacitor);
}

/**
 * The stored desktop origin, e.g. `http://192.168.1.20:3008` — only once a
 * key is pinned for it. An address saved by an older version, with no key,
 * is not a desktop this phone can talk to safely: it reads as "not set", and
 * the phone asks to be paired again.
 */
export function storedHost(): string | null {
  return storedPin()?.origin ?? null;
}

/** Remembers a desktop together with the key it proved. One is never stored without the other. */
export async function storeHost(origin: string, key: string) {
  const clean = origin.replace(/\/$/, '');
  await persistNativeSession({ [HOST_KEY]: clean, [PIN_KEY]: key });
  try { localStorage.setItem(HOST_KEY, clean); localStorage.setItem(PIN_KEY, key); } catch { /* nothing to do */ }
}

export function clearHost() {
  void persistNativeSession({ [HOST_KEY]: null, [PIN_KEY]: null }).catch(() => {});
  try { localStorage.removeItem(HOST_KEY); localStorage.removeItem(PIN_KEY); } catch { /* nothing to do */ }
}

/**
 * Turns whatever the user typed into an origin worth trying.
 *
 * People type `192.168.1.20`, and they paste `http://192.168.1.20:5173/?m=1`
 * off the desktop screen. Both mean the same machine. The port is forced to
 * the API's, not the one in the pasted URL: 5173 is where the *page* lives,
 * and a packaged app has its own pages — it needs the backend.
 */
export function normaliseHost(input: string, apiPort = CONNECT_PORT): string | null {
  const raw = input.trim();
  if (!raw) return null;

  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (!url.hostname) return null;

  return `${url.protocol}//${url.hostname}:${apiPort}`;
}

/**
 * Checks that something Sakhi-shaped is actually there.
 *
 * Pairing against an unreachable address fails with a network error six
 * screens later, by which point the user has typed a code and has no reason
 * to suspect the address. One request now turns that into "nothing answered
 * at this address", next to the field they just filled in.
 */
export async function probeHost(origin: string, timeoutMs = 4000): Promise<{ key: string; fingerprint: string; name?: string } | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    /* The one thing asked in the clear: the public half of the desktop's key.
       It is not trusted because it was returned — it is compared with the QR,
       or shown to the user to compare with the desktop's screen. */
    const res = await fetch(`${origin}/sc/key`, { signal: abort.signal });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.key === 'string' && typeof body?.fingerprint === 'string' ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
