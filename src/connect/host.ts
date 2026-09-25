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

/** The stored desktop origin, e.g. `http://192.168.1.20:3007`. */
export function storedHost(): string | null {
  if (!isPackaged()) return null;
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
}

export function storeHost(origin: string) {
  try { localStorage.setItem(HOST_KEY, origin.replace(/\/$/, '')); } catch { /* nothing to do */ }
}

export function clearHost() {
  try { localStorage.removeItem(HOST_KEY); } catch { /* nothing to do */ }
}

/**
 * Turns whatever the user typed into an origin worth trying.
 *
 * People type `192.168.1.20`, and they paste `http://192.168.1.20:5173/?m=1`
 * off the desktop screen. Both mean the same machine. The port is forced to
 * the API's, not the one in the pasted URL: 5173 is where the *page* lives,
 * and a packaged app has its own pages — it needs the backend.
 */
export function normaliseHost(input: string, apiPort = 3007): string | null {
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
export async function probeHost(origin: string, timeoutMs = 4000): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(`${origin}/api/health`, { signal: abort.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
