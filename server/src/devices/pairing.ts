import crypto from 'node:crypto';
import { db } from '../db/client.js';
import { WORKSPACE_ID, lanAddresses, networkFacts } from '../workspace/identity.js';
import { createDevice } from './registry.js';
import { DEFAULT_GRANTS, type ScopeGrants } from './permissions.js';
import { audit } from '../workspace/audit.js';

/**
 * Sakhi Connect — pairing a phone to this desktop.
 *
 * The shape of the flow, and why:
 *
 *   1. Desktop opens a session. It gets an id and six digits, valid three minutes.
 *   2. Phone claims the code (by scanning the QR, which is just a URL
 *      carrying the code, or by typing it). Claiming proves possession of
 *      the code but grants nothing.
 *   3. BOTH sides confirm, each naming the other device.
 *   4. Only then is a token minted, and it is handed to the phone exactly
 *      once, on collection, and erased from the row.
 *
 * The QR carries no credential. Someone who photographs the screen over the
 * user's shoulder gets a code that is useless without the user pressing
 * Connect on the desktop, and useless entirely after three minutes.
 */

const TTL_MS = 300_000;

export type PairingState =
  | 'pending' | 'claimed' | 'confirmed' | 'completed' | 'expired' | 'cancelled';

export interface PairingView {
  id: string;
  code: string;
  state: PairingState;
  expiresAt: string;
  secondsRemaining: number;
  /** What the phone said it is, once it has claimed the code. */
  claim: { name: string; kind: string; platform: string } | null;
  hostConfirmed: boolean;
  clientConfirmed: boolean;
  /** What the QR encodes: where the secure listener is, the code, and the desktop's public key. */
  url: string | null;
  addresses: string[];
  /** The desktop key's fingerprint, shown on screen for a phone that typed the address instead of scanning. */
  fingerprint?: string;
  port?: number;
  /**
   * Whether a phone can reach this computer at all right now: `lan` when it is
   * on a wifi or wired network, `vpn-only` when the only address it has
   * belongs to a VPN tunnel, `none` when it has no network. `vpn` names a
   * connected VPN, which commonly stops other devices reaching this one.
   */
  network: { reach: 'lan' | 'vpn-only' | 'none'; vpn: string | null };
}

/**
 * Six digits from the CSPRNG.
 *
 * `randomInt` rather than `Math.random`, and a uniqueness check against live
 * sessions — a collision would hand one phone another's pairing session.
 */
async function freshCode(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const clash = await db.raw.pairingSession.findUnique({ where: { code } });
    if (!clash) return code;
    if (clash.expiresAt.getTime() < Date.now()) {
      await db.raw.pairingSession.delete({ where: { id: clash.id } }).catch(() => {});
      return code;
    }
  }
  throw new Error('Could not allocate a pairing code. Try again.');
}

/** The port the phone's browser should hit — the UI, not the API. */
let uiPort = 5173;
export function setPairingUiPort(p: number) {
  if (Number.isFinite(p) && p > 0) uiPort = p;
}

/** Supplied once the secure listener is up: its port and the desktop's key. */
let secure: { port: number; key: string; fingerprint: string } | null = null;
export function setPairingIdentity(v: typeof secure) { secure = v; }

function pairingUrl(code: string): string | null {
  const net = networkFacts();
  /* Only with a real network address first in the list. A QR that leads with
     a VPN adapter's address sends the phone's camera to a page that cannot
     load; no QR, and the reason on screen, is the honest answer until this
     computer is on a network the phone can join. */
  if (!net.lan.length || !secure) return null;
  const ips = [...net.lan, ...net.tunnel];
  /* Not a web link on purpose: it is read by the Sakhi app's own scanner, and
     a phone camera has nothing to open. The key is what lets the app know —
     before it sends the code or anything else — that it is talking to the
     computer whose screen it just looked at. */
  return `sakhi://pair?h=${ips.slice(0, 3).join(',')}&p=${secure.port}&c=${code}&k=${secure.key}`;
}
void uiPort;

function view(row: {
  id: string; code: string; state: string; expiresAt: Date;
  claimName: string | null; claimKind: string | null; claimPlatform: string | null;
  hostConfirmed: boolean; clientConfirmed: boolean;
}): PairingView {
  const remaining = Math.max(0, Math.round((row.expiresAt.getTime() - Date.now()) / 1000));
  const state = (remaining === 0 && row.state !== 'completed' ? 'expired' : row.state) as PairingState;
  return {
    id: row.id,
    code: row.code,
    state,
    expiresAt: row.expiresAt.toISOString(),
    secondsRemaining: remaining,
    claim: row.claimName
      ? { name: row.claimName, kind: row.claimKind ?? 'mobile', platform: row.claimPlatform ?? 'unknown' }
      : null,
    hostConfirmed: row.hostConfirmed,
    clientConfirmed: row.clientConfirmed,
    url: pairingUrl(row.code),
    addresses: lanAddresses(),
    fingerprint: secure?.fingerprint,
    port: secure?.port,
    network: (() => {
      const n = networkFacts();
      return { reach: n.lan.length ? 'lan' as const : n.tunnel.length ? 'vpn-only' as const : 'none' as const, vpn: n.vpn };
    })(),
  };
}

/** Desktop: open a pairing window. */
export async function openSession(): Promise<PairingView> {
  await sweep();
  const code = await freshCode();
  const row = await db.raw.pairingSession.create({
    data: {
      workspaceId: WORKSPACE_ID,
      code,
      expiresAt: new Date(Date.now() + TTL_MS),
    },
  });
  return view(row);
}

export async function readSession(id: string): Promise<PairingView | null> {
  const row = await db.raw.pairingSession.findUnique({ where: { id } });
  return row ? view(row) : null;
}

export async function cancelSession(id: string): Promise<void> {
  await db.raw.pairingSession
    .update({ where: { id }, data: { state: 'cancelled' } })
    .catch(() => {});
}

export class PairingError extends Error {
  constructor(message: string, readonly code: 'expired' | 'unknown' | 'taken' | 'state') {
    super(message);
    this.name = 'PairingError';
  }
}

/**
 * Phone: claim a code.
 *
 * Returns the session so the phone can show "Desktop found — Windows Desktop"
 * and wait. It does NOT return a token; there is nothing here worth stealing.
 */
export async function claimCode(
  code: string,
  claim: { name: string; kind: string; platform: string }
): Promise<PairingView> {
  const clean = code.replace(/\D/g, '');
  const row = await db.raw.pairingSession.findUnique({ where: { code: clean } });
  if (!row) throw new PairingError('That code was not recognised.', 'unknown');
  if (row.expiresAt.getTime() < Date.now()) throw new PairingError('That code has expired.', 'expired');
  if (row.state === 'completed') throw new PairingError('That code has already been used.', 'taken');
  if (row.state === 'cancelled') throw new PairingError('Pairing was cancelled on the desktop.', 'state');
  /* A second phone must not be able to take over a session the first one is
     already waiting on — the desktop is showing the first phone's name in its
     confirmation prompt, and swapping the device behind that prompt would make
     the user approve one device and connect another. */
  if (row.claimName && row.claimName !== claim.name && row.state !== 'pending') {
    throw new PairingError('Another device is already using that code.', 'taken');
  }

  const updated = await db.raw.pairingSession.update({
    where: { id: row.id },
    data: {
      state: 'claimed',
      claimName: claim.name,
      claimKind: claim.kind,
      claimPlatform: claim.platform,
    },
  });
  return view(updated);
}

/**
 * Grants the desktop chose while confirming, held until the phone confirms
 * too and the device row exists to carry them. In memory on purpose: a
 * session lives minutes, only the loopback-gated host route writes here, and
 * a server restart mid-pairing loses the session's usefulness anyway. This is
 * the one way a scope that is off by default (`remote`, `files`) is switched
 * on without a second visit to Manage — still from the desktop, still by a
 * person pressing a control that names what it grants.
 */
const hostGrants = new Map<string, Partial<ScopeGrants>>();
const confirmations = new Map<string, Promise<unknown>>();

/** Either side saying yes. The token is minted when the second one does. */
export async function confirm(
  sessionId: string,
  side: 'host' | 'client',
  grants?: Partial<ScopeGrants>
): Promise<PairingView> {
  // Host and phone often press Connect together. Serialize their updates so
  // neither overwrites the other's confirmation or mints a second device.
  const previous = confirmations.get(sessionId) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(() => confirmOnce(sessionId, side, grants));
  confirmations.set(sessionId, pending);
  try { return await pending; }
  finally { if (confirmations.get(sessionId) === pending) confirmations.delete(sessionId); }
}

async function confirmOnce(sessionId: string, side: 'host' | 'client', grants?: Partial<ScopeGrants>): Promise<PairingView> {
  const row = await db.raw.pairingSession.findUnique({ where: { id: sessionId } });
  if (!row) throw new PairingError('That pairing session no longer exists.', 'unknown');
  if (row.deviceId) return view(row);
  if (row.expiresAt.getTime() < Date.now()) throw new PairingError('That pairing session expired.', 'expired');
  if (row.state === 'cancelled') throw new PairingError('Pairing was cancelled.', 'state');
  if (!row.claimName) throw new PairingError('No device has entered the code yet.', 'state');

  const hostConfirmed = side === 'host' ? true : row.hostConfirmed;
  const clientConfirmed = side === 'client' ? true : row.clientConfirmed;
  if (side === 'host' && grants) hostGrants.set(row.id, grants);

  if (!hostConfirmed || !clientConfirmed) {
    const updated = await db.raw.pairingSession.update({
      where: { id: row.id },
      data: { hostConfirmed, clientConfirmed },
    });
    return view(updated);
  }

  /* Both sides are in. Mint once — if this session already minted, reuse the
     device rather than creating a duplicate on a double-click. */
  if (row.deviceId && row.issuedToken) {
    return view(await db.raw.pairingSession.update({
      where: { id: row.id },
      data: { hostConfirmed, clientConfirmed, state: 'confirmed' },
    }));
  }

  const { device, token } = await createDevice({
    name: row.claimName,
    kind: row.claimKind ?? 'mobile',
    platform: row.claimPlatform ?? 'unknown',
    grants: { ...DEFAULT_GRANTS, ...(hostGrants.get(row.id) ?? {}) },
  });
  hostGrants.delete(row.id);

  const updated = await db.raw.pairingSession.update({
    where: { id: row.id },
    data: {
      hostConfirmed, clientConfirmed,
      state: 'confirmed',
      deviceId: device.id,
      issuedToken: token,
      /* Extended so a phone that is a few seconds behind can still collect.
         The window is for collection only — the code itself is spent. */
      expiresAt: new Date(Date.now() + 120_000),
    },
  });

  await audit({
    deviceId: device.id,
    deviceName: device.name,
    kind: 'pairing',
    summary: `${device.name} was connected to this workspace`,
    detail: `${device.kind} · ${device.platform}`,
  });

  return view(updated);
}

/**
 * Phone: collect the token.
 *
 * Single use. The token is erased from the row as it is handed over, so the
 * only copy that exists afterwards is on the device that asked for it and the
 * hash in the device table.
 */
export async function collect(sessionId: string): Promise<{ token: string; deviceId: string } | null> {
  const row = await db.raw.pairingSession.findUnique({ where: { id: sessionId } });
  if (!row || !row.issuedToken || !row.deviceId) return null;
  if (row.expiresAt.getTime() < Date.now()) return null;

  const claimed = await db.raw.pairingSession.updateMany({
    where: { id: row.id, issuedToken: row.issuedToken, state: 'confirmed' },
    data: { issuedToken: null, state: 'completed' },
  });
  if (claimed.count !== 1) return null;
  return { token: row.issuedToken, deviceId: row.deviceId };
}

/** Drops sessions that are long dead, so the code space stays free. */
export async function sweep(): Promise<void> {
  await db.raw.pairingSession
    .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 5 * 60_000) } } })
    .catch(() => {});
}
