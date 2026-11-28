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
  /* The page's own storage first, so a phone whose native store fails still
     remembers the computer for this run instead of stopping here. */
  try { localStorage.setItem(HOST_KEY, clean); localStorage.setItem(PIN_KEY, key); } catch { /* nothing to do */ }
  try { await persistNativeSession({ [HOST_KEY]: clean, [PIN_KEY]: key }); } catch { /* kept in page storage */ }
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
export async function probeHost(origin: string, timeoutMs = 7000): Promise<{ key: string; fingerprint: string; name?: string } | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    /* The one thing asked in the clear: the public half of the desktop's key.
       It is not trusted because it was returned — it is compared with the QR,
       or shown to the user to compare with the desktop's screen. */
    const res = await fetch(`${origin}/sc/key`, { signal: abort.signal, credentials: 'omit', cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.key === 'string' && typeof body?.fingerprint === 'string' ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The connection code: the computer's wifi address and the six-digit pairing
 * code in one short string, so typing it is enough — no address to find.
 * "BWB-482913" is 192.168.60.35 with code 482913: on the usual 192.168.x.y
 * home network the address is two base-36 characters or three; any other
 * private address is the whole IPv4 number in base 36. It finds the computer;
 * it proves nothing — the key fingerprint check still decides trust.
 */
export function connectionCode(address: string | undefined, code: string | undefined): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address ?? '');
  if (!m || !code || !/^\d{6}$/.test(code)) return null;
  const [a, b, c, d] = m.slice(1).map(Number);
  const host = a === 192 && b === 168 ? ((c << 8) | d).toString(36) : ((a * 2 ** 24) + (b << 16) + (c << 8) + d).toString(36);
  return `${host.toUpperCase()}-${code}`;
}

/** Reads a typed connection code back into an address and a pairing code, or null. */
export function readConnectionCode(text: string): { address: string; code: string } | null {
  const m = /^([0-9a-z]{1,7})(\d{6})$/i.exec(text.replace(/[\s\-·.]/g, ''));
  if (!m) return null;
  const n = parseInt(m[1], 36);
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
  const address = m[1].length <= 4
    ? `192.168.${(n >> 8) & 255}.${n & 255}`
    : `${Math.floor(n / 2 ** 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  return { address, code: m[2] };
}
