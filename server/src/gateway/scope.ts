import fs from 'node:fs';
import net from 'node:net';
import { isBlockedAddress } from '../security/netGuard.js';
import os from 'node:os';
import path from 'node:path';
import { securityDir } from './context.js';

/**
 * Filesystem scope: which paths a tool may touch.
 *
 * A check on the string a model wrote is not a boundary. `..`, a junction, a
 * Windows short name (`PROGRA~1`), a trailing dot, an alternate data stream
 * and a `\\?\` prefix all name a different file than the one the string
 * appears to. So nothing here is decided on the requested string: the path is
 * resolved to the real location on disk first — following every link in the
 * part of it that exists — and only that canonical path is compared against
 * the approved and restricted roots.
 */

const IS_WIN = process.platform === 'win32';
const HOME = path.resolve(os.homedir());

export type PathVerdict =
  | { kind: 'invalid'; reason: string }
  | { kind: 'restricted'; canonical: string; rule: string }
  | { kind: 'approved'; canonical: string; root: string }
  | { kind: 'unlisted'; canonical: string };

/** Case-folded on Windows, where `C:\Users` and `c:\users` are one folder. */
export const fold = (p: string): string => (IS_WIN ? p.toLowerCase() : p);

/** True when `child` is `root` or lies inside it. Both must be canonical. */
export function isInside(child: string, root: string): boolean {
  const c = fold(child);
  const r = fold(root).replace(/[\\/]+$/, '');
  return c === r || c.startsWith(r + path.sep);
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Rejects path spellings that mean something other than they look like.
 *
 * Returned as a reason rather than thrown, because "this path is malformed"
 * is a policy outcome the caller has to record, not an exception.
 */
export function lexicalProblem(raw: string): string | null {
  if (!raw.trim()) return 'A path is required.';
  if (raw.includes('\0')) return 'The path contains a null byte.';
  if (/^(\\\\|\/\/)/.test(raw)) return 'Network and device paths (\\\\server, \\\\?\\, \\\\.\\) are not allowed.';
  if (IS_WIN) {
    /* A colon is legal exactly once: after the drive letter. Anywhere else it
       names an alternate data stream — `notes.txt:hidden` — which is a second
       file riding on the first and invisible to every check on the name. */
    const rest = /^[a-zA-Z]:/.test(raw) ? raw.slice(2) : raw;
    if (rest.includes(':')) return 'Alternate data streams are not allowed.';
    for (const seg of raw.split(/[\\/]+/)) {
      if (RESERVED.test(seg)) return `"${seg}" is a reserved device name.`;
    }
  }
  return null;
}

/**
 * The real path a request would reach.
 *
 * `realpath` only works on things that exist, and a write usually targets
 * something that does not yet. So the deepest existing ancestor is resolved —
 * that is where any symlink or junction would be — and the not-yet-existing
 * tail is appended to it unchanged.
 */
export function canonicalise(input: string, base: string = HOME): { ok: true; path: string } | { ok: false; reason: string } {
  const raw = String(input ?? '');
  const problem = lexicalProblem(raw);
  if (problem) return { ok: false, reason: problem };

  const expanded = raw.trim().replace(/^~(?=[/\\]|$)/, HOME);
  /* Windows silently drops trailing dots and spaces from each name, so
     `secret.txt.` opens `secret.txt`. Dropping them here makes the path that
     is judged the path that would be opened. */
  const cleaned = IS_WIN
    ? expanded.split(/([\\/]+)/).map((s) => (/^[\\/]+$/.test(s) || s === '.' || s === '..' ? s : s.replace(/[. ]+$/, ''))).join('')
    : expanded;
  let target = path.resolve(base, cleaned);

  const tail: string[] = [];
  let cursor = target;
  for (let i = 0; i < 256; i++) {
    try {
      const real = fs.realpathSync.native(cursor);
      target = tail.length ? path.join(real, ...tail.reverse()) : real;
      return { ok: true, path: target };
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      tail.push(path.basename(cursor));
      cursor = parent;
    }
  }
  return { ok: true, path: target };
}

/* ─── RESTRICTED LOCATIONS ───────────────────────────────────────────
   Never readable or writable by an agent, whatever is approved elsewhere.
   These are matched on location, not on what a file is called: a credential
   store is restricted because of where it is, and renaming a file does not
   move it out. */

function homeRel(...parts: string[]): string {
  return path.join(HOME, ...parts);
}

function builtinRestricted(extra: string[]): { path: string; rule: string }[] {
  const local = process.env.LOCALAPPDATA ?? homeRel('AppData', 'Local');
  const roaming = process.env.APPDATA ?? homeRel('AppData', 'Roaming');
  const list: { path: string; rule: string }[] = [
    // Credential stores.
    ...['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', path.join('.config', 'gcloud'), path.join('.config', 'gh')]
      .map((d) => ({ path: homeRel(d), rule: 'fs.credentials' })),
    ...['.netrc', '.npmrc', '.git-credentials', '.pypirc']
      .map((f) => ({ path: homeRel(f), rule: 'fs.credentials' })),
    // Windows' own secret stores.
    ...['Crypto', 'Protect', 'Credentials', 'Vault', 'SystemCertificates']
      .map((d) => ({ path: path.join(roaming, 'Microsoft', d), rule: 'fs.os-secrets' })),
    ...['Credentials', 'Vault']
      .map((d) => ({ path: path.join(local, 'Microsoft', d), rule: 'fs.os-secrets' })),
    // Browser profiles: saved passwords, cookies and sessions live here.
    { path: path.join(local, 'Google', 'Chrome', 'User Data'), rule: 'fs.browser-profile' },
    { path: path.join(local, 'Microsoft', 'Edge', 'User Data'), rule: 'fs.browser-profile' },
    { path: path.join(local, 'BraveSoftware'), rule: 'fs.browser-profile' },
    { path: path.join(roaming, 'Mozilla', 'Firefox', 'Profiles'), rule: 'fs.browser-profile' },
    // Sakhi's own state: the key vault, connector config, policy and audit log.
    { path: securityDir(), rule: 'fs.gateway-state' },
    { path: path.join(local, 'Sakhi'), rule: 'fs.gateway-state' },
    { path: homeRel('.sakhi'), rule: 'fs.gateway-state' },
    { path: process.env.SAKHI_DATA_DIR ?? path.join(process.cwd(), '.data'), rule: 'fs.gateway-state' },
    { path: path.join(process.cwd(), '.env'), rule: 'fs.gateway-state' },
    { path: path.join(process.cwd(), 'prisma'), rule: 'fs.gateway-state' },
  ];
  if (IS_WIN) {
    for (const p of [
      process.env.SystemRoot ?? 'C:\\Windows',
      process.env.ProgramFiles ?? 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
      process.env.ProgramData ?? 'C:\\ProgramData',
    ]) list.push({ path: path.resolve(p), rule: 'fs.system' });
  } else {
    for (const p of ['/bin', '/sbin', '/usr', '/etc', '/var', '/System', '/Library', '/boot', '/dev', '/proc']) {
      list.push({ path: p, rule: 'fs.system' });
    }
  }
  for (const p of extra) list.push({ path: p, rule: 'fs.user-restricted' });
  return list;
}

export interface ScopeConfig {
  approvedRoots: string[];
  restrictedPaths: string[];
}

/** Resolves a root once, so a root that is itself a junction still matches. */
function realRoot(p: string): string {
  const c = canonicalise(p);
  return c.ok ? c.path : path.resolve(p);
}

/**
 * Judges one path. Restricted wins over approved: a restricted folder inside
 * an approved one stays restricted, which is what lets a user approve
 * Documents and still fence off one folder within it.
 */
export function judgePath(input: string, cfg: ScopeConfig, base?: string): PathVerdict {
  const c = canonicalise(input, base);
  if (!c.ok) return { kind: 'invalid', reason: c.reason };

  for (const r of builtinRestricted(cfg.restrictedPaths)) {
    if (isInside(c.path, realRoot(r.path))) return { kind: 'restricted', canonical: c.path, rule: r.rule };
  }
  for (const root of cfg.approvedRoots) {
    const real = realRoot(root);
    if (isInside(c.path, real)) return { kind: 'approved', canonical: c.path, root: real };
  }
  return { kind: 'unlisted', canonical: c.path };
}

/**
 * A check for many paths under one policy: the restricted roots are resolved
 * once, and each call costs one path resolution.
 *
 * `inside(dir)` answers the other direction — whether a protected location
 * lies somewhere beneath `dir` — which is what an operation that recurses
 * (delete this folder, search this folder) has to know about its target.
 */
export function restrictedMatcher(restrictedPaths: string[]) {
  const roots = builtinRestricted(restrictedPaths).map((r) => ({ real: realRoot(r.path), rule: r.rule }));
  return {
    is(p: string): boolean {
      const c = canonicalise(p);
      return !c.ok || roots.some((r) => isInside(c.path, r.real));
    },
    inside(canonicalDir: string): string | null {
      return roots.find((r) => isInside(r.real, canonicalDir) && fold(r.real) !== fold(canonicalDir))?.real ?? null;
    },
  };
}

/* ─── URL DESTINATIONS ─────────────────────────────────────────────── */

export type UrlVerdict =
  | { kind: 'ok'; normalised: string; host: string }
  | { kind: 'blocked'; reason: string; rule: string };

function privateHost(host: string): boolean {
  /* "localhost." and "127.0.0.1." are the same hosts as without the dot. */
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (net.isIP(h)) return isBlockedAddress(h);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  if (h.startsWith('::ffff:')) return privateHost(h.slice(7));
  /* Decimal, octal and hex spellings of an address (2130706433, 0x7f.1) are
     ways round a dotted-quad check, so anything numeric that is not a plain
     dotted quad is treated as an attempt and refused. */
  if (/^(0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return /^[0-9x.]+$/i.test(h);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const loopbackHost = (host: string): boolean => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (net.isIP(h) && isBlockedAddress(h) && (/^127\./.test(h) || /^::(ffff:)?(7f|1$)/.test(h))) return true;
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0' || /^127\./.test(h) || h === '::ffff:127.0.0.1';
};

/**
 * Judges a web destination.
 *
 * `serverFetch` is true when this process will fetch the URL itself (the
 * research tool): then anything on the local network is refused outright,
 * because the response is handed to a model and "read http://192.168.1.1/"
 * is a way to read the user's router. A browser the user can watch may visit
 * a local dev server — but never Sakhi's own API port, where a request from
 * this machine is treated as the owner and would answer with their files.
 */
export function judgeUrl(raw: string, opts: { serverFetch: boolean; ownPorts: number[] }): UrlVerdict {
  let u: URL;
  try { u = new URL(String(raw).trim()); } catch {
    return { kind: 'blocked', reason: 'That is not a valid web address.', rule: 'url.invalid' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { kind: 'blocked', reason: `Only http and https addresses can be opened, not ${u.protocol}`, rule: 'url.scheme' };
  }
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const ownAddresses = new Set(
    Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i!.address.toLowerCase())
  );
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if ((loopbackHost(host) || ownAddresses.has(host)) && opts.ownPorts.includes(port)) {
    return { kind: 'blocked', reason: 'Sakhi\'s own control API cannot be opened by a tool.', rule: 'url.own-api' };
  }
  if (opts.serverFetch && privateHost(host)) {
    return { kind: 'blocked', reason: 'Addresses on this computer or the local network cannot be fetched.', rule: 'url.private-network' };
  }
  return { kind: 'ok', normalised: u.toString(), host };
}
