import crypto from 'node:crypto';
import { db } from '../db/client.js';
import { WORKSPACE_ID, lanAddresses } from '../workspace/identity.js';
import { createDevice } from './registry.js';
import { DEFAULT_GRANTS, type ScopeGrants } from './permissions.js';
import { audit } from '../workspace/audit.js';

/**
 * Sakhi Connect — pairing a phone to this desktop.
 *
 * The shape of the flow, and why:
 *
 *   1. Desktop opens a session. It gets an id and six digits, valid 60s.
 *   2. Phone claims the code (by scanning the QR, which is just a URL
 *      carrying the code, or by typing it). Claiming proves possession of
 *      the code but grants nothing.
 *   3. BOTH sides confirm, each naming the other device.
 *   4. Only then is a token minted, and it is handed to the phone exactly
 *      once, on collection, and erased from the row.
 *
 * The QR carries no credential. Someone who photographs the screen over the
 * user's shoulder gets a code that is useless without the user pressing
 * Connect on the desktop, and useless entirely after a minute.
 */

/** Deliberately short. A pairing code is a thing you use now, not later. */
const TTL_MS = 60_000;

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
  /** The URL encoded into the QR. */
  url: string | null;
  addresses: string[];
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

function pairingUrl(code: string): string | null {
  const ip = lanAddresses()[0];
  if (!ip) return null;
  /* `m=1` is what makes the phone open the mobile client rather than the
     desktop dashboard; `pair` pre-fills the code so the user does not retype
     what they just scanned. */
  return `http://${ip}:${uiPort}/?m=1&pair=${code}`;
}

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
 * session lives a minute, only the loopback-gated host route writes here, and
 * a server restart mid-pairing loses the session's usefulness anyway. This is
 * the one way a scope that is off by default (`remote`, `files`) is switched
 * on without a second visit to Manage — still from the desktop, still by a
 * person pressing a control that names what it grants.
 */
const hostGrants = new Map<string, Partial<ScopeGrants>>();

/** Either side saying yes. The token is minted when the second one does. */
export async function confirm(
  sessionId: string,
  side: 'host' | 'client',
  grants?: Partial<ScopeGrants>
): Promise<PairingView> {
  const row = await db.raw.pairingSession.findUnique({ where: { id: sessionId } });
  if (!row) throw new PairingError('That pairing session no longer exists.', 'unknown');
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

  await db.raw.pairingSession.update({
    where: { id: row.id },
    data: { issuedToken: null, state: 'completed' },
  });
  return { token: row.issuedToken, deviceId: row.deviceId };
}

/** Drops sessions that are long dead, so the code space stays free. */
export async function sweep(): Promise<void> {
  await db.raw.pairingSession
    .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 5 * 60_000) } } })
    .catch(() => {});
}
