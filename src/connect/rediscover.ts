import { CONNECT_PORT, probeHost, storedPin, storeHost } from './host';
import { localAddresses, persistNativeSession } from '../mobile/nativeSession';

/**
 * Finding the paired computer again, without pairing again.
 *
 * A phone used to remember one address for its computer. A laptop does not
 * keep one: a different wifi, the phone's hotspot, a new lease from the same
 * router — each moves it, and the phone then showed "offline" next to a
 * computer that was on and waiting, until its QR was scanned again.
 *
 * What does not move is the computer's key, pinned when the phone paired. So
 * the phone looks for whoever holds it: first at every address it has known
 * the computer by, then across the network the phone itself is on. Asking a
 * machine for its public key gives nothing away, and an answer is not
 * believed for being an answer — only the pinned key counts, and the secure
 * channel then makes whoever answered prove they hold its private half
 * before a single request is sent.
 */

const KNOWN_KEY = 'sakhi.desktop.hosts';
const MAX_KNOWN = 16;

export function knownOrigins(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((o): o is string => typeof o === 'string' && /^http:\/\/[0-9a-fA-F.:[\]]+:\d+$/.test(o)) : [];
  } catch { return []; }
}

/** Remembers addresses the paired computer has answered at, newest first. */
export function rememberOrigins(origins: string[]) {
  const list = [...new Set([...origins, ...knownOrigins()])].slice(0, MAX_KNOWN);
  const value = JSON.stringify(list);
  try {
    if (localStorage.getItem(KNOWN_KEY) === value) return;
    localStorage.setItem(KNOWN_KEY, value);
  } catch { /* kept for this run only */ }
  void persistNativeSession({ [KNOWN_KEY]: value }).catch(() => { /* an older app without this key */ });
}

/** The origins for the computer's addresses as it reported them, on the port this phone reaches it by. */
export function originsFor(addresses: string[] | undefined): string[] {
  const pin = storedPin();
  if (!pin || !addresses) return [];
  let port = String(CONNECT_PORT);
  try { port = new URL(pin.origin).port || port; } catch { /* the default */ }
  return addresses.filter((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a)).map((a) => `http://${a}:${port}`);
}

const ipv4 = (origin: string): string | null => /^http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(origin)?.[1] ?? null;
const net24 = (address: string) => address.split('.').slice(0, 3).join('.');

/** The first candidate that answers with the pinned key, or null once all have answered otherwise or timed out. */
function firstMatch(candidates: string[], key: string, timeoutMs: number): Promise<string | null> {
  if (!candidates.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let left = candidates.length;
    for (const origin of candidates) {
      void probeHost(origin, timeoutMs).then((found) => {
        if (found?.key === key) return resolve(origin);
        if (--left === 0) resolve(null);
      });
    }
  });
}

let searching: Promise<string | null> | null = null;

/**
 * Where the paired computer is right now, or null if it did not answer.
 *
 * `scan: false` asks only the addresses already known — a second or two, for
 * start-up. With `scan`, the phone's own network is searched as well, which
 * is what finds a laptop on a wifi it has never been seen on (or one that has
 * just joined this phone's hotspot).
 *
 * When the computer is found somewhere new, the new address is saved. The
 * caller reloads the app, because every module read the old one when it
 * loaded.
 */
export function findDesktop(opts: { scan?: boolean; budgetMs?: number } = {}): Promise<string | null> {
  searching ??= search(opts).finally(() => { searching = null; });
  return searching;
}

async function search({ scan = true, budgetMs = 20_000 }: { scan?: boolean; budgetMs?: number }): Promise<string | null> {
  const pin = storedPin();
  if (!pin) return null;
  const deadline = Date.now() + budgetMs;
  let port = String(CONNECT_PORT);
  try { port = new URL(pin.origin).port || port; } catch { /* the default */ }

  const known = [...new Set([pin.origin, ...knownOrigins()])];
  let found = await firstMatch(known, pin.key, 1800);

  if (!found && scan) {
    /* The networks worth searching: the ones this phone is on now, then the
       ones the computer was last seen on (same router, new lease). */
    const own = (await localAddresses()).map((a) => a.address).filter((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a) && !a.startsWith('127.'));
    const seen = known.map(ipv4).filter((a): a is string => a !== null);
    const subnets = [...new Set([...own.map(net24), ...seen.map(net24)])].slice(0, 4);
    /* Last octets the computer has had before go first: a router usually hands the same machine the same address. */
    const favoured = [...new Set(seen.map((a) => Number(a.split('.')[3])))];
    for (const subnet of subnets) {
      const hosts = [...new Set([...favoured, ...Array.from({ length: 254 }, (_, i) => i + 1)])]
        .map((n) => `${subnet}.${n}`)
        .filter((a) => !own.includes(a))
        .map((a) => `http://${a}:${port}`)
        .filter((o) => !known.includes(o));
      /* Small batches with a patient timeout: a phone on a busy wifi takes
         well over a second to open its first connection to anything, and a
         probe that gives up sooner misses the laptop it was looking at. */
      for (let i = 0; i < hosts.length && !found; i += 32) {
        if (Date.now() > deadline) break;
        found = await firstMatch(hosts.slice(i, i + 32), pin.key, 1600);
      }
      if (found || Date.now() > deadline) break;
    }
  }

  if (!found) return null;
  rememberOrigins([found]);
  if (found !== pin.origin) await storeHost(found, pin.key);
  return found;
}
